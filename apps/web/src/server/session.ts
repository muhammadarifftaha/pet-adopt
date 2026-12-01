// Who is signed in. Every server action starts with requirePermission(...), or requireUser() for a
// person's own account. What each role may do is the table in the plugin SDK (`can`).
import { asRole, can, ROLE_INFO, type Permission } from '@pet-adopt/plugin-sdk'
import { eq } from 'drizzle-orm'
import { cookies, headers } from 'next/headers'
import { connection } from 'next/server'
import { cache } from 'react'

import { getDatabase } from '@/db/client'
import { DEMO_ACCOUNT, DEMO_COOKIE, isDemo } from '@/lib/demo'

import { currentAgentCall } from './agents/principal'
import { getAuth } from './auth'
import { UserError } from './result'
import { needsTwoFactorSetup } from './two-factor'
import type { SessionUser } from './types'

/**
 * The signed-in person, or null. Looked up once per request. During an AI assistant's call it is
 * the key's person (src/server/agents/principal.ts), and the cookie session is never read.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  return currentAgentCall()?.user ?? cookieSessionUser()
}

const cookieSessionUser = cache(async (): Promise<SessionUser | null> => {
  // Read the request FIRST, before the database or the clock. A prerender (`next build`, and the
  // prefetches Next makes while the site runs) stops at these two lines, so nothing below runs
  // without a visitor: no database at build time (a missing SQLite file would fail it with
  // SQLITE_CANTOPEN), and the clock reads that follow (session expiry, getAuth's recheck) count as
  // request time. headers() alone is not enough under Cache Components: Next still reports a clock
  // read after it. connection() resolves at once in server actions and route handlers.
  const requestHeaders = await headers()
  await connection()
  // The public demo (src/lib/demo.ts) has no Better Auth sessions at all: a visitor who pressed
  // "Open the admin" carries the demo cookie and is the shared demo account of whichever server
  // instance answers (each has its own copy, so the cookie cannot name an account id). No cookie
  // means signed out. Off the demo the cookie means nothing and is never read.
  if (isDemo()) return (await cookies()).get(DEMO_COOKIE)?.value === DEMO_COOKIE_VALUE ? demoAccount() : null
  const auth = await getAuth()
  const session = await auth.api.getSession({ headers: requestHeaders })
  if (!session?.user) return null
  const signInMethod = (session.session as { signInMethod?: string | null }).signInMethod || 'password'
  const { id, email, name, role, twoFactorEnabled, archivedAt, image, emailVerified } = session.user as {
    id: string
    emailVerified?: boolean | null
    image?: string | null
    email: string
    name: string
    role?: string | null
    twoFactorEnabled?: boolean | null
    archivedAt?: Date | string | null
  }
  // Archiving deletes the account's sessions; this also covers one made at that same moment.
  if (archivedAt) return null
  return { id, email, name, role: asRole(role), twoFactorEnabled: Boolean(twoFactorEnabled), signInMethod, image: image ?? null, emailVerified: emailVerified !== false }
})

// --- The public demo (src/lib/demo.ts) -------------------------------------------------------
// One shared account that every visitor opens with one click (enterDemoAction in actions/demo.ts).
// The cookie carries nothing worth forging (anyone gets it with that click), so it is not sealed;
// what keeps it harmless is that it is only honoured while the demo is switched on, and the demo
// refuses to start over a real database or bucket (demoProblem).

/** How a demo visitor "signed in" (SessionUser.signInMethod): neither a password nor a provider. */
export const DEMO_SIGN_IN_METHOD = 'demo'
const DEMO_COOKIE_VALUE = '1'
/** A day, then the visitor presses the button again. */
const DEMO_COOKIE_SECONDS = 24 * 60 * 60

function demoCookieOptions(maxAge: number) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/', maxAge }
}

/**
 * The demo's shared account in this instance's copy, as a signed-in person, or null: when the demo
 * is off (so this can never open a real site, whoever calls it), or the account is missing or
 * archived. Role, picture and the rest come from the row, like any account.
 */
export async function demoAccount(): Promise<SessionUser | null> {
  if (!isDemo()) return null
  const { db, t } = await getDatabase()
  const [row] = await db
    .select({
      id: t.users.id,
      email: t.users.email,
      name: t.users.name,
      role: t.users.role,
      twoFactorEnabled: t.users.twoFactorEnabled,
      archivedAt: t.users.archivedAt,
      image: t.users.image,
      emailVerified: t.users.emailVerified,
    })
    .from(t.users)
    .where(eq(t.users.email, DEMO_ACCOUNT.email))
    .limit(1)
  if (!row || row.archivedAt) return null
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: asRole(row.role),
    twoFactorEnabled: Boolean(row.twoFactorEnabled),
    signInMethod: DEMO_SIGN_IN_METHOD,
    image: row.image ?? null,
    emailVerified: row.emailVerified !== false,
  }
}

/** Whether this request already carries the demo cookie (only meaningful while the demo is on). */
export async function hasDemoCookie(): Promise<boolean> {
  return isDemo() && (await cookies()).get(DEMO_COOKIE)?.value === DEMO_COOKIE_VALUE
}

/** Gives this browser the demo cookie: signed in as the demo account on every instance. Demo only. */
export async function setDemoCookie(): Promise<void> {
  if (!isDemo()) throw new UserError('This site is not the demo.')
  ;(await cookies()).set(DEMO_COOKIE, DEMO_COOKIE_VALUE, demoCookieOptions(DEMO_COOKIE_SECONDS))
}

/** Removes the demo cookie (signing out of the demo). Same attributes, so the browser replaces it. */
export async function clearDemoCookie(): Promise<void> {
  ;(await cookies()).set(DEMO_COOKIE, '', demoCookieOptions(0))
}

/**
 * Anyone signed in, whatever their role. Only for a person's own account (name, password,
 * two-factor), so it works before someone who must set up two-factor has done so.
 */
export async function requireUser(): Promise<SessionUser> {
  const user = await signedInUser()
  // A person's own account (password, two-factor, email, deletion) is never something an AI assistant does.
  if (currentAgentCall()) throw new UserError(NOT_FOR_AGENTS)
  return user
}

const NOT_FOR_AGENTS = 'This is not available to AI assistants.'

/** Whoever the request is from (the person, or the key's person during an assistant's call), or a UserError. */
async function signedInUser(): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) throw new UserError('You need to be signed in.')
  return user
}

/**
 * The signed-in person, if their role has `permission`; a UserError that says why otherwise.
 *
 * @param opts.unconfirmed Lets an account whose email is not confirmed through: only for fixing how
 * the site sends email (saving the SMTP settings, a test email). Otherwise a wrong SMTP setting
 * would lock everyone out: the rule is on, and the confirmation email cannot arrive.
 */
export async function requirePermission(permission: Permission, opts: { unconfirmed?: boolean } = {}): Promise<SessionUser> {
  const user = await signedInUser()
  const call = currentAgentCall()
  // An assistant gets only what its call allows, whatever the person's role could do.
  if (call && !call.permissions.has(permission)) throw new UserError(NOT_FOR_AGENTS)
  // Their role must use two-factor and they have not set it up: nothing else until they do.
  if (await needsTwoFactorSetup(user)) throw new UserError('Set up two-factor sign-in first (your role requires it).')
  if (can(user.role, permission)) {
    // Every account confirms its email before it changes anything (viewing is fine).
    // Loaded lazily: email-change reaches the plugin registry, whose host imports this file.
    const changes = permission.endsWith(':edit') || permission.endsWith(':export')
    if (changes && !(opts.unconfirmed && !call) && (await (await import('./email-change')).needsEmailConfirmation(user))) {
      throw new UserError('Confirm your email first: use “Send confirmation link” at the top of the admin.')
    }
    return user
  }
  const role = ROLE_INFO[user.role].label
  if (permission === 'personalData:export' || permission === 'activity:export') throw new UserError(`Your role (${role}) cannot download this.`)
  const [area] = permission.split(':') as [string]
  // Say "view only" when they can see it but not do this, so the message matches the screen.
  const viewOnly = permission !== `${area}:view` && can(user.role, `${area}:view` as Permission)
  throw new UserError(viewOnly ? `Your role (${role}) can view this but not change it.` : `Your role (${role}) does not have access to this.`)
}
