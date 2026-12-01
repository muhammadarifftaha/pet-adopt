// Keys that let an AI assistant act for a person. Stored by Better Auth's api-key plugin (table
// `apikeys`, only the hash of the key), each belonging to one account and going with it.
//
// A key never signs anyone in: the plugin's session feature (`enableSessionForAPIKeys`) stays off, and
// the plugin's own HTTP endpoints are closed by the auth route's allowlist. Everything here is called
// from server code: the actions in actions/agents.ts, and the MCP route once it exists.
//
// Who may hold a key: admins, editors and developers (not the view-only audit role). What a key may do
// is decided on every call (principal.ts and session.ts), so a key never outlives its person's rights.
import { asRole } from '@pet-adopt/plugin-sdk'
import { and, asc, eq } from 'drizzle-orm'

import { getDatabase, type Schema } from '@/db/client'

import { getAuth } from '../auth'
import { asRecord, Fields, UserError, ValidationError } from '../result'
import { clearAttempts, guardPasswordChange } from '../throttle'
import type { SessionUser } from '../types'
import { assertAgentAccess } from './access'
import { canHoldKeys } from './revoke'

export const MAX_KEYS_PER_PERSON = 10
export const KEY_NAME_MAX = 60
export const KEY_DAYS_DEFAULT = 90
export const KEY_DAYS_MAX = 365
/** What every key starts with, so a leaked one is recognisable (and findable by secret scanners). */
export const KEY_PREFIX = 'pa_'

const DAY_SECONDS = 24 * 60 * 60

/** A key as the person sees it: never the key itself, only enough to tell it from the others. */
export type AgentKeyInfo = {
  id: string
  name: string
  /** The first characters of the key, for telling keys apart. */
  start: string | null
  /** The tools this key may use (served names). */
  tools: string[]
  createdAt: Date
  expiresAt: Date | null
  lastUsedAt: Date | null
  expired: boolean
}

type KeyRow = {
  id: string
  name: string | null
  start: string | null
  permissions: string | null
  createdAt: Date
  expiresAt: Date | null
  lastRequest: Date | null
}

/** The tool list stored in `permissions` (a JSON text), whatever an older or edited row holds. */
export function toolsOf(permissions: string | null | undefined): string[] {
  if (!permissions) return []
  try {
    const parsed = JSON.parse(permissions) as { tools?: unknown }
    return Array.isArray(parsed.tools) ? parsed.tools.filter((tool): tool is string => typeof tool === 'string') : []
  } catch {
    return []
  }
}

function toInfo(row: KeyRow, now = new Date()): AgentKeyInfo {
  return {
    id: row.id,
    name: row.name ?? 'Unnamed key',
    start: row.start,
    tools: toolsOf(row.permissions),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastRequest,
    expired: row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime(),
  }
}

const keyColumns = (t: Schema) => ({
  id: t.apikeys.id,
  name: t.apikeys.name,
  start: t.apikeys.start,
  permissions: t.apikeys.permissions,
  createdAt: t.apikeys.createdAt,
  expiresAt: t.apikeys.expiresAt,
  lastRequest: t.apikeys.lastRequest,
})

/** A person's keys, oldest first. */
export async function listAgentKeys(userId: string): Promise<AgentKeyInfo[]> {
  const { db, t } = await getDatabase()
  const rows = await db.select(keyColumns(t)).from(t.apikeys).where(eq(t.apikeys.referenceId, userId)).orderBy(asc(t.apikeys.createdAt), asc(t.apikeys.id))
  return rows.map((row) => toInfo(row))
}

/**
 * Makes a key for `user`, who must type their password (a stolen session must not be enough to hand
 * an assistant the account). `raw` is `{ name, expiresInDays?, password }`. Returns the key itself,
 * shown once: only its hash is kept.
 */
export async function createAgentKey(user: SessionUser, raw: unknown): Promise<{ key: string; info: AgentKeyInfo }> {
  assertAgentAccess()
  if (!canHoldKeys(user.role)) throw new UserError('Your role cannot make keys for AI assistants.')

  const input = asRecord(raw)
  const f = new Fields(input, true)
  const name = f.requiredText('name', KEY_NAME_MAX, {})?.replace(/\s+/g, ' ')
  const days = f.number('expiresInDays', { min: 1, max: KEY_DAYS_MAX })
  if (days != null && !Number.isInteger(days)) f.fail_('expiresInDays', 'Use a whole number of days.')
  const password = typeof input.password === 'string' ? input.password : ''
  if (!password) f.fail_('password', 'Enter your current password.')
  f.done()

  const { db, t } = await getDatabase()
  // The password check is a guessing oracle for a stolen session: limited like a password change.
  const { keys } = await guardPasswordChange(user.id)
  const [credential] = await db
    .select({ hash: t.accounts.password })
    .from(t.accounts)
    .where(and(eq(t.accounts.userId, user.id), eq(t.accounts.providerId, 'credential')))
    .limit(1)
  const auth = await getAuth()
  const ctx = await auth.$context
  if (!credential?.hash || !(await ctx.password.verify({ hash: credential.hash, password }))) throw new ValidationError({ password: 'That is not your password.' })
  await clearAttempts(keys)

  const existing = await listAgentKeys(user.id)
  if (existing.length >= MAX_KEYS_PER_PERSON) throw new UserError(`You can have up to ${MAX_KEYS_PER_PERSON} keys. Delete one you no longer use first.`)
  if (existing.some((key) => key.name.toLowerCase() === (name as string).toLowerCase())) throw new ValidationError({ name: 'You already have a key with this name.' })

  const created = await auth.api.createApiKey({
    body: {
      name: name as string,
      userId: user.id,
      expiresIn: (days ?? KEY_DAYS_DEFAULT) * DAY_SECONDS,
      // No tool yet: what a key may use is added by its owner (the tools exist from the gateway on).
      permissions: { tools: [] },
      // The plugin's own counters stay off: the site limits calls itself.
      rateLimitEnabled: false,
    },
  })
  const [row] = await db.select(keyColumns(t)).from(t.apikeys).where(eq(t.apikeys.id, created.id)).limit(1)
  if (!row) throw new UserError('The key could not be made. Try again.')
  return { key: created.key, info: toInfo(row) }
}

/** Deletes one of the person's own keys. Returns its name for the log, or null when there was none. */
export async function revokeAgentKey(userId: string, keyId: string): Promise<{ name: string } | null> {
  const { db, t } = await getDatabase()
  const deleted = await db
    .delete(t.apikeys)
    .where(and(eq(t.apikeys.id, keyId), eq(t.apikeys.referenceId, userId)))
    .returning({ name: t.apikeys.name })
  return deleted[0] ? { name: deleted[0].name ?? 'Unnamed key' } : null
}

export type VerifiedKey = { user: SessionUser; key: { id: string; name: string; tools: string[] } }

/** Why a key is refused is never told to the caller: they all look alike from outside. */
export async function verifyAgentKey(bearer: string): Promise<VerifiedKey | null> {
  if (!bearer.startsWith(KEY_PREFIX) || bearer.length > 200) return null
  const auth = await getAuth()
  const result = await auth.api.verifyApiKey({ body: { key: bearer } }).catch(() => null)
  if (!result?.valid || !result.key) return null
  const keyId = result.key.id
  const { db, t } = await getDatabase()
  const [row] = await db
    .select({ ...keyColumns(t), referenceId: t.apikeys.referenceId, enabled: t.apikeys.enabled })
    .from(t.apikeys)
    .where(eq(t.apikeys.id, keyId))
    .limit(1)
  if (!row || row.enabled === false) return null
  const user = await loadAgentUser(row.referenceId)
  if (!user) return null

  // A key made before the latest password change does not count, even if deleting it failed then.
  const [credential] = await db
    .select({ updatedAt: t.accounts.updatedAt })
    .from(t.accounts)
    .where(and(eq(t.accounts.userId, row.referenceId), eq(t.accounts.providerId, 'credential')))
    .limit(1)
  if (credential && credential.updatedAt.getTime() > row.createdAt.getTime()) return null
  return { user, key: { id: row.id, name: row.name ?? 'Unnamed key', tools: toolsOf(row.permissions) } }
}

/**
 * The person behind a key, as `getSessionUser` would give them, or null when they no longer qualify:
 * archived, asking to be deleted, or in a role that may not hold keys. Checked on every call.
 */
export async function loadAgentUser(userId: string): Promise<SessionUser | null> {
  const { db, t } = await getDatabase()
  const [row] = await db
    .select({
      id: t.users.id,
      email: t.users.email,
      name: t.users.name,
      role: t.users.role,
      twoFactorEnabled: t.users.twoFactorEnabled,
      archivedAt: t.users.archivedAt,
      deleteAfter: t.users.deleteAfter,
      image: t.users.image,
      emailVerified: t.users.emailVerified,
    })
    .from(t.users)
    .where(eq(t.users.id, userId))
    .limit(1)
  if (!row || row.archivedAt || row.deleteAfter) return null
  const role = asRole(row.role)
  if (!canHoldKeys(role)) return null
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role,
    twoFactorEnabled: Boolean(row.twoFactorEnabled),
    signInMethod: 'agent',
    image: row.image ?? null,
    emailVerified: row.emailVerified !== false,
  }
}
