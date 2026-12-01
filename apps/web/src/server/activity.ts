// The activity log: who changed what, and when. Agreed with the owner:
//  - Changes are recorded (create, edit, delete, publish, restore, roles...), plus sign-ins,
//    sign-outs, failed sign-ins and downloads of personal data. Reads are not.
//  - An entry names the fields that changed, never their values, so the log holds no personal
//    data or secrets (a failed sign-in does not even keep the email that was typed: people type
//    passwords into the email box).
//  - Everyone reads their own entries; admins and audit read everyone's and download them as CSV.
//  - Entries are kept ACTIVITY_LOG_DAYS days (default 365), then purged.
//
// Entries are written by the server actions after the change succeeded (`recordActivity`). A failure
// to write one is logged and never undoes or fails the change. Inside `withTransaction` the insert
// joins the open transaction, so code that needs the change and its entry to commit together can
// call it there.
import { asRole, csvCell, type Role } from '@pet-adopt/plugin-sdk'
import { randomBytes } from 'node:crypto'

import { and, desc, eq, gte, inArray, like, lt, max, or, sql, type SQL } from 'drizzle-orm'
import { isEqual } from 'es-toolkit'
import { headers } from 'next/headers'

import { getDatabase, type Db, type Schema } from '@/db/client'
import { isActivityArea, viaText, type ActivityArea } from '@/lib/activity'
import { isDemo } from '@/lib/demo'

import { getPageById } from './pages'
import { agentVia, currentAgentCall } from './agents/principal'
import { logError, UserError } from './result'
import { clientAddress } from './throttle'


export type Actor = { id: string; name: string; role: Role }

export type ActivityInput = {
  /** Who did it: the signed-in person, or null when nobody is (a failed sign-in). */
  actor: Actor | null
  action: string
  area: ActivityArea
  /** One sentence, past tense: `Updated pet "Bella"`. */
  summary: string
  subject?: { id: string | number; label?: string | null } | null
  /** Names of the fields that changed (no values). Empty or missing: not listed. */
  fields?: string[] | null
  /** The client's address; read from the request when left out. */
  client?: string | null
}

export type ActivityEntry = {
  id: number
  at: Date
  actorId: string | null
  actorName: string | null
  actorRole: string | null
  action: string
  area: string
  summary: string
  subjectId: string | null
  subjectLabel: string | null
  fields: string[] | null
  client: string | null
  /** `agent:<key id>` when an AI assistant made the change for `actorId`, else null. */
  via: string | null
  /** The name its key had then (typed by the person; cleared when the account is deleted). */
  viaLabel: string | null
}

const MAX_TEXT = 300
const CONTROL = /[\u0000-\u001f\u007f]/g
const clip = (value: string | null | undefined, length = MAX_TEXT) => (value == null ? null : value.replace(CONTROL, ' ').slice(0, length))

/** Days entries are kept: ACTIVITY_LOG_DAYS, default 365, at least 1. */
export function activityRetentionDays(): number {
  const days = Math.floor(Number(process.env.ACTIVITY_LOG_DAYS))
  return Number.isFinite(days) && days >= 1 ? days : 365
}

async function requestClient(): Promise<string | null> {
  // The public demo hands its admin (and so this log, with its CSV) to every visitor: no addresses.
  if (isDemo()) return null
  try {
    return clientAddress(await headers())
  } catch {
    // Outside a request (a script, a test): no address.
    return null
  }
}

/** Adds an entry. Never throws: the change it describes already happened. */
export async function recordActivity(entry: ActivityInput): Promise<void> {
  try {
    const { db, t } = await getDatabase()
    // A change made through an AI assistant's key says so, whoever's rights it used.
    const call = currentAgentCall()
    const fields = entry.fields?.length ? [...new Set(entry.fields)].slice(0, 100).map((field) => clip(field, 100) as string) : null
    await db.insert(t.activityLog).values({
      actorId: entry.actor?.id ?? null,
      actorName: clip(entry.actor?.name),
      actorRole: entry.actor?.role ?? null,
      action: clip(entry.action, 100) as string,
      area: entry.area,
      summary: clip(entry.summary, 500) as string,
      subjectId: entry.subject ? clip(String(entry.subject.id), 100) : null,
      subjectLabel: clip(entry.subject?.label),
      fields,
      client: entry.client !== undefined ? entry.client : await requestClient(),
      via: agentVia(call),
      viaLabel: call ? clip(call.key.name, 60) : null,
    })
  } catch (error) {
    logError(error, `could not record activity (${entry.action})`)
  }
}

/**
 * Top-level keys whose values differ between two versions of a record, minus `ignore` (and
 * `createdAt` / `updatedAt`, which are always left out). Compared
 * deeply, so lists and nested settings count as one field each. A key missing on one side counts.
 */
export function changedFields<T extends object>(before: T | null | undefined, after: T | null | undefined, ignore: readonly string[] = []): string[] {
  if (!before || !after) return []
  const skip = new Set(['createdAt', 'updatedAt', ...ignore])
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...keys].filter((key) => !skip.has(key) && !isEqual((before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key]))
}

/** `“Bella”`, in curly quotes; a blank name reads as “untitled”. */
export const quoted = (name: string | null | undefined) => `“${(name ?? '').trim() || 'untitled'}”`

// --- Reading -------------------------------------------------------------------------------

export type ActivityFilters = {
  area?: string | null
  /** Someone's user id (only for those who see everyone's entries). */
  actor?: string | null
  /** ISO timestamps: from (inclusive) and to (exclusive). */
  from?: string | null
  to?: string | null
  page?: number
  /** Entries per page (1 to 50, default 50). */
  limit?: number
}

export type ActivityPage = { entries: ActivityEntry[]; total: number; page: number; pages: number; limit: number }

/** Whose entries a reader sees: everyone's (`all`), or their own. */
export type ActivityViewer = { id: string; all: boolean }

const PAGE_SIZE = 50
/** A CSV download holds at most this many entries (the newest). */
export const EXPORT_LIMIT = 50_000

function parseInstant(value: unknown, name: string): Date | null {
  if (value == null || value === '') return null
  const date = typeof value === 'string' && value.length <= 40 ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) throw new UserError(`The ${name} date is not valid.`)
  return date
}

/** Sign-ins on someone's account that did not get through: the account holder sees these too. */
const FAILED_SIGN_INS = ['auth.sign-in-failed', 'auth.two-factor-failed', 'auth.sign-in-archived']

/** Own scope: what they did, plus failed sign-ins on their account (FAILED_SIGN_INS). */
async function whereFor(viewer: ActivityViewer, filters: ActivityFilters): Promise<SQL | undefined> {
  const { t } = await getDatabase()
  const conditions: Array<SQL | undefined> = []
  if (!viewer.all) {
    conditions.push(or(eq(t.activityLog.actorId, viewer.id), and(inArray(t.activityLog.action, FAILED_SIGN_INS), eq(t.activityLog.subjectId, viewer.id))))
  } else if (typeof filters.actor === 'string' && filters.actor) {
    conditions.push(eq(t.activityLog.actorId, filters.actor.slice(0, 64)))
  }
  if (typeof filters.area === 'string' && filters.area) {
    if (!isActivityArea(filters.area)) throw new UserError('Unknown area.')
    conditions.push(eq(t.activityLog.area, filters.area))
  }
  const from = parseInstant(filters.from, 'start')
  const to = parseInstant(filters.to, 'end')
  if (from) conditions.push(gte(t.activityLog.at, from))
  if (to) conditions.push(lt(t.activityLog.at, to))
  return conditions.length ? and(...conditions) : undefined
}

/** Newest first, 50 a page. */
export async function listActivity(viewer: ActivityViewer, filters: ActivityFilters = {}): Promise<ActivityPage> {
  await purgeOldActivitySometimes()
  const { db, t } = await getDatabase()
  const where = await whereFor(viewer, filters)
  const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(t.activityLog).where(where)
  const count = Number(total)
  const size = Math.min(Math.max(Math.floor(Number(filters.limit) || PAGE_SIZE), 1), PAGE_SIZE)
  const pages = Math.max(Math.ceil(count / size), 1)
  const page = Math.min(Math.max(Math.floor(Number(filters.page) || 1), 1), pages)
  const entries = await db
    .select()
    .from(t.activityLog)
    .where(where)
    .orderBy(desc(t.activityLog.at), desc(t.activityLog.id))
    .limit(size)
    .offset((page - 1) * size)
  return { entries: entries as ActivityEntry[], total: count, page, pages, limit: size }
}

/** Everyone who has an entry, under the newest name each had (accounts deleted since included). */
export async function listActivityActors(): Promise<Array<{ id: string; name: string }>> {
  const { db, t } = await getDatabase()
  const rows = await db
    .select({ id: t.activityLog.actorId, name: t.activityLog.actorName, last: max(t.activityLog.at) })
    .from(t.activityLog)
    .where(sql`${t.activityLog.actorId} is not null`)
    .groupBy(t.activityLog.actorId, t.activityLog.actorName)
  const newest = new Map<string, { name: string; last: number }>()
  for (const row of rows) {
    const last = row.last ? new Date(row.last).getTime() : 0
    const seen = newest.get(row.id as string)
    if (!seen || last > seen.last) newest.set(row.id as string, { name: row.name ?? 'Unknown', last })
  }
  return [...newest].map(([id, { name }]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
}

/** The filtered entries as CSV (newest first, at most EXPORT_LIMIT). */
export async function exportActivityCsv(
  viewer: ActivityViewer,
  filters: ActivityFilters = {},
): Promise<{ filename: string; csv: string; rows: number; truncated: boolean }> {
  const { db, t } = await getDatabase()
  const rows = (await db
    .select()
    .from(t.activityLog)
    .where(await whereFor(viewer, filters))
    .orderBy(desc(t.activityLog.at), desc(t.activityLog.id))
    .limit(EXPORT_LIMIT + 1)) as ActivityEntry[]
  const truncated = rows.length > EXPORT_LIMIT
  const kept = truncated ? rows.slice(0, EXPORT_LIMIT) : rows
  const header = ['When (UTC)', 'Who', 'Role', 'User id', 'Made through', 'Area', 'Action', 'What happened', 'Item id', 'Item', 'Fields changed', 'Client address']
  const lines = kept.map((row) => [
    row.at.toISOString(),
    row.actorName ?? '',
    row.actorRole ?? '',
    row.actorId ?? '',
    viaText(row.via, row.viaLabel)?.replace(/^via an /, 'An ') ?? '',
    row.area,
    row.action,
    row.summary,
    row.subjectId ?? '',
    row.subjectLabel ?? '',
    (row.fields ?? []).join('; '),
    row.client ?? '',
  ])
  // BOM so spreadsheets read UTF-8; CRLF line ends as RFC 4180 has them.
  const csv = '\uFEFF' + [header, ...lines].map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n'
  return { filename: `activity-log-${new Date().toISOString().slice(0, 10)}.csv`, csv, rows: kept.length, truncated }
}

// --- Retention -----------------------------------------------------------------------------

/** Deletes entries older than the retention period. Returns how many. */
export async function purgeOldActivity(now = new Date()): Promise<number> {
  const { db, t } = await getDatabase()
  const cutoff = new Date(now.getTime() - activityRetentionDays() * 24 * 60 * 60 * 1000)
  const removed = await db.delete(t.activityLog).where(lt(t.activityLog.at, cutoff)).returning({ id: t.activityLog.id })
  return removed.length
}

const PURGE_EVERY_MS = 60 * 60 * 1000
const purgeState = ((globalThis as { __petAdoptActivityPurge?: { last: number } }).__petAdoptActivityPurge ??= { last: 0 })

/** At most once an hour per server process (also at start, in instrumentation). Never throws. */
export async function purgeOldActivitySometimes(): Promise<void> {
  if (Date.now() - purgeState.last < PURGE_EVERY_MS) return
  purgeState.last = Date.now()
  await purgeOldActivity().catch((error) => logError(error, 'could not purge old activity'))
  // Accounts whose owners asked to delete them, after their 30 days (users.ts).
  await import('./users').then((users) => users.purgeDueDeletionsSometimes()).catch((error) => logError(error, 'could not delete accounts that are due'))
}

// --- Helpers for the actions ---------------------------------------------------------------

/** A page's settings as the settings form shows them (pending ones on a live page). */
type PageLike = {
  title: string
  slug: string
  seo: { description: string | null; image: { id: number } | null }
  draftDetails: { title: string; slug: string; seo: { description: string | null; image: { id: number } | null } } | null
}

export function pageSettings(page: PageLike | null | undefined) {
  if (!page) return null
  const details = page.draftDetails ?? page
  return { title: details.title, address: details.slug, 'search description': details.seo.description, 'share image': details.seo.image?.id ?? null }
}

/** Records something done to a page, named by its title as it is now. */
export async function recordPageActivity(
  actor: Actor,
  pageId: number,
  action: string,
  summary: (title: string) => string,
  extra: { fields?: string[]; title?: string | null } = {},
): Promise<void> {
  let title = extra.title
  if (title == null) {
    const page = await getPageById(pageId).catch(() => null)
    title = page ? (page.draftDetails?.title ?? page.title) : null
  }
  await recordActivity({ actor, action, area: 'pages', summary: summary(quoted(title)), subject: { id: pageId, label: title }, fields: extra.fields })
}

/**
 * Whether this person already has an entry of this kind about this subject in the last `withinMs`.
 * The page builder's autosave uses it to log a draft at most every 15 minutes, not every few
 * seconds. A failed read counts as "no", so the entry is written rather than lost.
 */
export async function recordedRecently(actorId: string, action: string, subjectId: number | string, withinMs: number): Promise<boolean> {
  try {
    const { db, t } = await getDatabase()
    const since = new Date(Date.now() - withinMs)
    const [row] = await db
      .select({ id: t.activityLog.id })
      .from(t.activityLog)
      .where(and(eq(t.activityLog.actorId, actorId), eq(t.activityLog.action, action), eq(t.activityLog.subjectId, String(subjectId)), gte(t.activityLog.at, since)))
      .limit(1)
    return Boolean(row)
  } catch (error) {
    logError(error, 'could not check recent activity')
    return false
  }
}

/** A failed sign-in. The typed email is never stored; it only finds the account it was meant for. */
/**
 * An entry for something a sign-in provider did in its callback route (sign-in, connecting it),
 * with the account as the actor. `summary` gets the provider's name.
 */
export async function recordProviderActivity(userId: string, action: string, providerSlug: string, summary: (provider: string) => string): Promise<void> {
  try {
    const { db, t } = await getDatabase()
    const [user] = await db.select({ id: t.users.id, name: t.users.name, role: t.users.role }).from(t.users).where(eq(t.users.id, userId)).limit(1)
    if (!user) return
    const [provider] = await db.select({ name: t.authProviders.name }).from(t.authProviders).where(eq(t.authProviders.slug, providerSlug)).limit(1)
    await recordActivity({
      actor: { id: user.id, name: user.name, role: asRole(user.role) },
      action,
      area: action.startsWith('auth.') ? 'sign-in' : 'account',
      summary: summary(provider?.name ?? providerSlug),
    })
  } catch (error) {
    logError(error, `could not record ${action}`)
  }
}

/** A sign-in with the right password to an archived account (refused). */
export async function recordArchivedSignIn(email: string): Promise<void> {
  try {
    const { db, t } = await getDatabase()
    const [account] = await db.select({ id: t.users.id, name: t.users.name }).from(t.users).where(eq(t.users.email, email.trim().toLowerCase().slice(0, 200))).limit(1)
    if (!account) return
    await recordActivity({
      actor: null,
      action: 'auth.sign-in-archived',
      area: 'sign-in',
      summary: `Refused a sign-in to the archived account ${quoted(account.name)} (the password was right)`,
      subject: { id: account.id, label: account.name },
    })
  } catch (error) {
    logError(error, 'could not record a sign-in to an archived account')
  }
}

export async function recordFailedSignIn(email: string, client?: string | null): Promise<void> {
  try {
    const { db, t } = await getDatabase()
    const [account] = await db
      .select({ id: t.users.id, name: t.users.name })
      .from(t.users)
      .where(eq(t.users.email, email.trim().toLowerCase().slice(0, 200)))
      .limit(1)
    await recordActivity({
      actor: null,
      action: 'auth.sign-in-failed',
      area: 'sign-in',
      summary: account ? `Failed sign-in to the account ${quoted(account.name)} (wrong password)` : 'Failed sign-in with an email that has no account',
      subject: account ? { id: account.id, label: account.name } : null,
      client,
    })
  } catch (error) {
    logError(error, 'could not record a failed sign-in')
  }
}

/**
 * Anonymises a deleted account's entries (agreed with the owner): what was done and when stays (action,
 * area, time, role, field names); who did it does not. On every entry the person made or that is
 * about them, their id becomes a new random id that links to nothing (so their entries still group
 * together), their name becomes "Deleted user <tag>" (also inside summaries, under every name the
 * entries recorded), and the client address is cleared. Runs inside the deletion's transaction.
 */
export async function anonymiseActivity(tx: Db, t: Schema, userId: string, currentName: string): Promise<{ id: string; label: string }> {
  const label = `Deleted user ${randomBytes(2).toString('hex')}`
  const ghostId = `deleted-${randomBytes(12).toString('hex')}`
  const theirs = or(eq(t.activityLog.actorId, userId), eq(t.activityLog.subjectId, userId))
  // Entries keep the name as it was, so a renamed person appears under older names too.
  const recorded = await tx
    .selectDistinct({ actor: t.activityLog.actorName, subject: t.activityLog.subjectLabel, actorId: t.activityLog.actorId })
    .from(t.activityLog)
    .where(theirs)
  const names = new Set<string>([currentName])
  for (const row of recorded) {
    if (row.actorId === userId && row.actor) names.add(row.actor)
    if (row.actorId !== userId && row.subject) names.add(row.subject)
  }
  for (const name of names) {
    if (!name) continue
    await tx
      .update(t.activityLog)
      .set({ summary: sql`replace(${t.activityLog.summary}, ${quoted(name)}, ${quoted(label)})` })
      .where(theirs)
  }
  // Key names are text the person typed: they go with the person, though the entries stay.
  await tx.update(t.activityLog).set({ actorId: ghostId, actorName: label, client: null, viaLabel: null }).where(eq(t.activityLog.actorId, userId))
  await tx.update(t.activityLog).set({ subjectId: ghostId, subjectLabel: label, client: null }).where(eq(t.activityLog.subjectId, userId))
  // A key's name is on the entries about the key (their subject), written by this person.
  await tx.update(t.activityLog).set({ subjectLabel: null }).where(and(eq(t.activityLog.actorId, ghostId), like(t.activityLog.action, 'agents.key.%')))
  return { id: ghostId, label }
}
