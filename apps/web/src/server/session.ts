// Who is signed in. Every server action starts with requirePermission(...), or requireUser() for a
// person's own account. What each role may do is the table in the plugin SDK (`can`).
import { asRole, can, ROLE_INFO, type Permission } from '@pet-adopt/plugin-sdk'
import { headers } from 'next/headers'
import { connection } from 'next/server'
import { cache } from 'react'

import { getAuth } from './auth'
import { UserError } from './result'
import { needsTwoFactorSetup } from './two-factor'
import type { SessionUser } from './types'

/** The signed-in person, or null. Looked up once per request. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  // Read the request FIRST, before the database or the clock. A prerender (`next build`, and the
  // prefetches Next makes while the site runs) stops at these two lines, so nothing below runs
  // without a visitor: no database at build time (a missing SQLite file would fail it with
  // SQLITE_CANTOPEN), and the clock reads that follow (session expiry, getAuth's recheck) count as
  // request time. headers() alone is not enough under Cache Components: Next still reports a clock
  // read after it. connection() resolves at once in server actions and route handlers.
  const requestHeaders = await headers()
  await connection()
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

/**
 * Anyone signed in, whatever their role. Only for a person's own account (name, password,
 * two-factor), so it works before someone who must set up two-factor has done so.
 */
export async function requireUser(): Promise<SessionUser> {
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
  const user = await requireUser()
  // Their role must use two-factor and they have not set it up: nothing else until they do.
  if (await needsTwoFactorSetup(user)) throw new UserError('Set up two-factor sign-in first (your role requires it).')
  if (can(user.role, permission)) {
    // Every account confirms its email before it changes anything (viewing is fine).
    // Loaded lazily: email-change reaches the plugin registry, whose host imports this file.
    const changes = permission.endsWith(':edit') || permission.endsWith(':export')
    if (changes && !opts.unconfirmed && (await (await import('./email-change')).needsEmailConfirmation(user))) {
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
