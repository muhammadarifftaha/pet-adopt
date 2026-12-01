// What happens to a request at /api/mcp before the MCP package sees it, in this order, each step
// cheaper than the next: the method, the Origin and Host (a page in someone's browser must not be able
// to drive the endpoint), the body's type and size, the key (a bearer token only: cookies are never
// read), the key's rate, and the one method this endpoint refuses outright. Only a request that passes
// all of it reaches the MCP package, which is loaded then and not before.
//
// Imported by the route only while AI assistant access is on (route.ts), so with it off none of this,
// and no MCP code, is loaded.
import { SITE_URL } from '@/lib/seo'

import { describeError, logError } from '../result'
import { clientAddress, consumeAttempt, peekAttempts } from '../throttle'
import { CALLS_PER_MINUTE, FAILED_KEYS_PER_ADDRESS, MAX_BODY_BYTES } from './limits'
import { verifyAgentKey } from './keys'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } })

const siteUrl = () => new URL(SITE_URL)

/**
 * The body as text, read through a running byte count: as soon as it passes `max` the read is stopped
 * and null comes back, so a body with no (or a false) Content-Length cannot be buffered whole first.
 */
async function readBounded(request: Request, max: number): Promise<string | null> {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The one method this endpoint refuses by name: it would open a stream, and nothing here streams. */
const REFUSED_METHODS = new Set(['subscriptions/listen'])

function refusedMethod(request: Request, text: string): boolean {
  if (REFUSED_METHODS.has((request.headers.get('mcp-method') ?? '').trim())) return true
  try {
    const parsed: unknown = JSON.parse(text)
    return (Array.isArray(parsed) ? parsed : [parsed]).some((message) => typeof message === 'object' && message !== null && REFUSED_METHODS.has(String((message as { method?: unknown }).method)))
  } catch {
    // Not JSON: the MCP package answers that with its own error.
    return false
  }
}

export async function serveMcp(request: Request): Promise<Response> {
  try {
    // No sessions, no streams, no CORS: a call is one POST.
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' }, { allow: 'POST' })

    const site = siteUrl()
    const origin = request.headers.get('origin')
    if (origin !== null && origin !== site.origin) return json(403, { error: 'Forbidden.' })
    const host = request.headers.get('host')
    if (host !== null && host !== site.host) return json(403, { error: 'Forbidden.' })

    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return json(415, { error: 'Send application/json.' })
    const length = Number(request.headers.get('content-length'))
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) return json(413, { error: 'Too large.' })

    // A bearer key only. Without one (or with a wrong one) every answer is the same 401.
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
    const client = clientAddress(request.headers)
    // Failed keys are counted per client address (skipped when the proxy gives none: there is no shared "unknown" bucket).
    const failures = client ? `agent-auth:${client}` : null
    if (failures && (await peekAttempts(failures, FAILED_KEYS_PER_ADDRESS.windowMs)) >= FAILED_KEYS_PER_ADDRESS.max) return json(429, { error: 'Too many attempts.' }, { 'retry-after': '600' })
    const verified = token ? await verifyAgentKey(token) : null
    if (!verified) {
      if (failures) await consumeAttempt(failures, FAILED_KEYS_PER_ADDRESS).catch(() => undefined)
      return json(401, { error: 'Unauthorized.' }, { 'www-authenticate': 'Bearer realm="pet-adopt"' })
    }

    // The key's rate, before the body is read or parsed.
    try {
      await consumeAttempt(`agent:${verified.user.id}:${verified.key.id}:min`, CALLS_PER_MINUTE)
    } catch {
      return json(429, { error: 'Too many calls. Slow down.' }, { 'retry-after': '60' })
    }

    const text = await readBounded(request, MAX_BODY_BYTES)
    if (text === null) return json(413, { error: 'Too large.' })
    if (refusedMethod(request, text)) return json(400, { jsonrpc: '2.0', error: { code: -32601, message: 'Method not found.' }, id: null })

    // The body was read here (once, bounded); the MCP package gets it again as a fresh request.
    const forwardedHeaders = new Headers(request.headers)
    forwardedHeaders.delete('content-length')
    const forwarded = new Request(request.url, { method: 'POST', headers: forwardedHeaders, body: text })
    const { serveWithKey } = await import('./mcp')
    const response = await serveWithKey(forwarded, verified)
    const headers = new Headers(response.headers)
    headers.set('cache-control', 'no-store')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  } catch (error) {
    // Never the error object (a failed query carries its values), never a stack.
    logError(new Error(describeError(error)), 'an AI assistant request failed')
    return json(500, { error: 'Something went wrong.' })
  }
}
