import { AsyncLocalStorage } from 'node:async_hooks'
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { isIP } from 'node:net'

import { Agent, buildConnector, fetch as undiciFetch } from 'undici'

import { isPrivateAddress } from './avatars'
import { isLoopbackHost } from './email'
import { PRIVATE_PROVIDERS_VARIABLE, privateProvidersAllowed } from './provider-endpoints'

// Sign-in providers are addresses an admin types in, and the server calls them: the discovery
// document, the token and user-info endpoints, the signing keys. Checking an address before the
// request is not enough, because whoever runs the provider can answer the check one way and the
// request another (a host name that changes its answer, a redirect, a second discovery document).
//
// So the rule is applied where it cannot be dodged: at the connection. Every request Better Auth
// makes runs inside `guarded()`, and inside it `fetch` goes through a connector that looks at the
// address it is about to connect to, after the name was resolved, for every hop of a redirect, and
// refuses one that is not on the public internet. The address checked is the address used.
//
// AUTH_PROVIDER_PRIVATE_ADDRESSES=1 switches it off (a provider on the owner's own network), and a
// provider on this machine is allowed outside production, as for http:// addresses.
//
// Better Auth 1.7 takes no `fetch` of its own: discovery, the token exchange, user info and the
// signing keys all call the global `fetch` when they run. So the guard sits in front of
// `globalThis.fetch`, which other code may replace too (Next.js patches it, and puts its own back
// after a reload in development; a polyfill or another library can install theirs). Every
// `guarded()` call therefore checks the guard is still in front, and puts it back in front of the
// replacement if not (which keeps serving every request made outside `guarded()`). When it cannot
// be put back (`globalThis.fetch` cannot be written), `guarded()` refuses to run anything.

type Fetch = typeof fetch
type Slot = {
  scope: AsyncLocalStorage<true>
  /** The function on `globalThis.fetch` that applies the guard, once installed. */
  wrapper?: Fetch
  /** Every wrapper made so far: one put back by whoever replaced it (a saved reference) is reused. */
  wrappers?: WeakSet<Fetch>
  /** Each said once per process: the guard was put back in front of a replacement; it could not be. */
  warnedReplaced?: boolean
  warnedLocked?: boolean
}
// One per process, whatever bundle loads this file: the scope must be the one `fetch` reads, and the
// wrapper the one every copy of this file checks for.
const slot = ((globalThis as { __petAdoptProviderGuard?: Slot }).__petAdoptProviderGuard ??= { scope: new AsyncLocalStorage<true>() })
const wrappers = (slot.wrappers ??= new WeakSet<Fetch>())

const refusal = (host: string) =>
  new Error(`a sign-in provider request to ${host} was refused: the address is inside a private network (set ${PRIVATE_PROVIDERS_VARIABLE}=1 to allow it)`)

const LOCKED =
  'Sign-in and session requests are refused: globalThis.fetch was replaced and cannot be written, so the check that keeps sign-in providers off private networks cannot be put back in front of it. Find what locks globalThis.fetch (a polyfill or an instrumentation library) and let it be assigned.'


type LookupCallback = (error: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void

/** dns.lookup, refusing a name when any of its addresses is not public. */
function checkedLookup(hostname: string, options: { all?: boolean } & Record<string, unknown>, callback: LookupCallback): void {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error)
    if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) return callback(refusal(hostname))
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  })
}

// The lookup must be given when the connector is BUILT: undici passes the build options to the
// socket and ignores a `lookup` handed over per connection.
const plain = buildConnector({ timeout: 10_000 })
const checked = buildConnector({ timeout: 10_000, lookup: checkedLookup } as Parameters<typeof buildConnector>[0])

const agent = new Agent({
  connect(options, callback) {
    const hostname = options.hostname.replace(/^\[|\]$/g, '')
    const open = privateProvidersAllowed() || (isLoopbackHost(hostname) && process.env.NODE_ENV !== 'production')
    if (open) return plain(options, callback)
    // An address written out needs no lookup, so it is checked here.
    if (isIP(hostname)) return isPrivateAddress(hostname) ? callback(refusal(hostname), null) : plain(options, callback)
    return checked(options, callback)
  },
})

/** A fetch that sends requests made inside `guarded()` through the checking agent, and the rest to `outside`. */
function wrap(outside: Fetch): Fetch {
  const viaAgent = undiciFetch as unknown as (input: unknown, init?: Record<string, unknown>) => Promise<Response>
  const wrapper = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!slot.scope.getStore()) return outside(input, init)
    if (input instanceof Request) {
      // Rebuilt as an address and options: the connector's fetch does not know this Request class.
      const body = input.body ? await input.arrayBuffer() : undefined
      return viaAgent(input.url, { method: input.method, headers: Object.fromEntries(input.headers), body, redirect: input.redirect, signal: input.signal, ...init, dispatcher: agent })
    }
    return viaAgent(String(input), { ...init, dispatcher: agent })
  }) as Fetch
  wrappers.add(wrapper)
  return wrapper
}

/** Next.js's own patched fetch (set when it patches, and again after a reload in development). */
const isNextPatch = (value: unknown) => typeof value === 'function' && (value as { __nextPatched?: unknown }).__nextPatched === true

/**
 * Puts the guard in front of `globalThis.fetch` unless it already is. A replacement installed since
 * (which may not call the guard) becomes what the new guard sends unguarded requests to. False when
 * `globalThis.fetch` cannot be written.
 */
function install(): boolean {
  const current = globalThis.fetch
  if (slot.wrapper && current === slot.wrapper) return true
  // An earlier wrapper put back (a saved reference restored) applies the guard itself: keep it.
  if (wrappers.has(current)) {
    slot.wrapper = current
    return true
  }
  const wrapper = wrap(current)
  try {
    globalThis.fetch = wrapper
  } catch {
    // Read-only (or a getter with no setter): checked below.
  }
  if (globalThis.fetch !== wrapper) return false
  const replaced = slot.wrapper !== undefined
  slot.wrapper = wrapper
  // Next.js replacing it is routine (its patch, and its own fetch put back after a reload in development).
  if (replaced && !slot.warnedReplaced && !isNextPatch(current)) {
    slot.warnedReplaced = true
    console.warn('globalThis.fetch was replaced after the sign-in provider guard was installed. The guard was put back in front of the replacement, which still serves every other request.')
  }
  return true
}

/**
 * Runs `fn` with every `fetch` it makes (however deep) held to public addresses. Throws, without
 * running `fn`, when the guard cannot be put in front of `globalThis.fetch`.
 */
export function guarded<T>(fn: () => T): T {
  if (!install()) {
    if (!slot.warnedLocked) {
      slot.warnedLocked = true
      console.error(LOCKED)
    }
    throw new Error(LOCKED)
  }
  return slot.scope.run(true, fn)
}

/** `target` with each of its functions run inside `guarded` (their own properties kept). */
export function guardedFunctions<T extends object>(target: T): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      const value = Reflect.get(object, key, receiver) as unknown
      if (typeof value !== 'function') return value
      const call = value as (...args: unknown[]) => unknown
      return Object.assign((...args: unknown[]) => guarded(() => call.apply(object, args)), value)
    },
  })
}
