// The form builder's data rules. Server-only: everything opens the plugin's own tables through
// `openFormsDatabase()` and reaches the app only through `host()` from the SDK. The screens call
// these through ./actions.ts; check:backend calls them directly.
import { createHash } from 'node:crypto'

import { accessPermission, can, csvCell, foldText, host, isUserError, UserError, ValidationError, type EmailTemplateUse, type Role } from '@pet-adopt/plugin-sdk'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'

import {
  answerToText,
  cleanLine,
  cleanText,
  DEFAULT_SUBMIT_LABEL,
  EMAIL_PATTERN,
  mailboxKey,
  DEFAULT_SUCCESS_MESSAGE,
  FORM_LIMITS,
  validateAnswers,
  validateFormFields,
  validateFormSettings,
  type FormAnswer,
  type FormField,
  type FormSettings,
  type FormSource,
  type PublicField,
  type SourceChoice,
} from './fields'
import { CONFIRMATION_KEY, NOTIFICATION_KEY } from './email-templates'
import { publicCaptcha, requireCaptcha } from './captcha'
import type { PublicCaptcha } from './captcha-providers'
import { FORM_BUILDER, openFormsDatabase } from './storage'

export const MAX_FORMS = 100
/** Past this a form stops accepting responses, so a flood cannot fill the disk. */
export const MAX_RESPONSES_PER_FORM = 10_000
/** Per visitor address, across all forms. */
export const SUBMIT_CLIENT_RULE = { max: 10, windowMs: 10 * 60 * 1000 }
/** Per form, from everyone: caps a flood spread over many addresses. */
export const SUBMIT_FORM_RULE = { max: 200, windowMs: 60 * 60 * 1000 }

export type FormRecord = {
  id: number
  name: string
  description: string | null
  fields: FormField[]
  settings: FormSettings
  isOpen: boolean
  /** Hidden from visitors until a person publishes it (a person makes it ready, then opens it). */
  draft: boolean
  createdAt: Date
  updatedAt: Date
}

export type FormSummary = Pick<FormRecord, 'id' | 'name' | 'isOpen' | 'draft' | 'updatedAt'> & {
  fieldCount: number
  responses: number
  unread: number
  lastResponseAt: Date | null
}

/** What the public site needs to draw a form. Nothing private (no notify address). */
export type PublicForm = Pick<FormRecord, 'id' | 'name' | 'description' | 'isOpen'> & {
  fields: PublicField[]
  submitLabel: string
  /** Draw the hidden spam trap (honeypot) box. */
  spamTrap: boolean
  /** The spam check's widget, or null while forms are not protected. */
  captcha: PublicCaptcha | null
}

/** The current choices for every list the form's `source` questions use, each fetched once. */
async function choicesFor(fields: readonly FormField[]): Promise<Partial<Record<FormSource, SourceChoice[]>>> {
  const sources = [...new Set(fields.flatMap((field) => (field.type === 'source' && field.source ? [field.source] : [])))]
  const lists = await Promise.all(sources.map((source) => host().choices(source)))
  return Object.fromEntries(sources.map((source, i) => [source, lists[i]]))
}

export type FormResponse = { id: number; answers: FormAnswer[]; readAt: Date | null; createdAt: Date }

const MAX_ID = 2_147_483_647
/** An id from a client is untrusted: a whole number in range, or "not found". */
export function toFormId(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_ID) throw new UserError('Not found.')
  return n
}

function toIds(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > 500) throw new UserError('Pick up to 500 responses.')
  return [...new Set(value.map(toFormId))]
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** SQLite gives numbers (ms), PostgreSQL a Date or a string, for an aggregate over a timestamp. */
function toDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(typeof value === 'number' ? value : String(value))
  return Number.isNaN(date.getTime()) ? null : date
}

type FormRow = { id: number; name: string; description: string | null; fields: unknown; settings: unknown; isOpen: boolean; draft: boolean; createdAt: Date; updatedAt: Date }

function toForm(row: FormRow): FormRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    fields: (Array.isArray(row.fields) ? row.fields : []) as FormField[],
    settings: (isRecord(row.settings) ? row.settings : {}) as FormSettings,
    isOpen: row.isOpen,
    draft: row.draft,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

// --- Forms -----------------------------------------------------------------------------------

export async function listForms(): Promise<FormSummary[]> {
  const { db, t } = await openFormsDatabase()
  const r = t.responses
  // One join with GROUP BY, not correlated subqueries: in a single-table select Drizzle writes
  // columns unqualified, so `forms.id` inside a subquery on responses would mean responses.id.
  const rows = await db
    .select({
      id: t.forms.id,
      name: t.forms.name,
      isOpen: t.forms.isOpen,
      draft: t.forms.draft,
      fields: t.forms.fields,
      updatedAt: t.forms.updatedAt,
      responses: sql<number>`count(${r.id})`,
      unread: sql<number>`coalesce(sum(case when ${r.id} is not null and ${r.readAt} is null then 1 else 0 end), 0)`,
      lastResponseAt: sql<unknown>`max(${r.createdAt})`,
    })
    .from(t.forms)
    .leftJoin(r, eq(r.formId, t.forms.id))
    .groupBy(t.forms.id)
  // At most MAX_FORMS: sorted here, folded, so case and accents order the same on every database.
  rows.sort((a, b) => foldText(a.name).localeCompare(foldText(b.name)) || a.id - b.id)
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    isOpen: row.isOpen,
    draft: row.draft,
    updatedAt: row.updatedAt,
    fieldCount: Array.isArray(row.fields) ? row.fields.length : 0,
    responses: Number(row.responses),
    unread: Number(row.unread),
    lastResponseAt: toDate(row.lastResponseAt),
  }))
}

export async function getForm(id: number): Promise<FormRecord | null> {
  const { db, t } = await openFormsDatabase()
  const [row] = await db.select().from(t.forms).where(eq(t.forms.id, id)).limit(1)
  return row ? toForm(row) : null
}

/** For the public site: null when the form does not exist or is still a draft. A closed form is returned (it shows a note). */
export async function getPublicForm(id: number): Promise<PublicForm | null> {
  const form = await getForm(id)
  if (!form || form.draft) return null
  const [choices, captcha] = await Promise.all([choicesFor(form.fields), publicCaptcha()])
  return {
    id: form.id,
    name: form.name,
    description: form.description,
    fields: form.fields.map((field) => (field.type === 'source' && field.source ? { ...field, choices: choices[field.source] ?? [] } : field)),
    isOpen: form.isOpen,
    submitLabel: form.settings.submitLabel ?? DEFAULT_SUBMIT_LABEL,
    spamTrap: form.settings.spamTrap !== false,
    captcha,
  }
}

/** What the page builder's Form block shows (its loader's result): the form and the live privacy policy. */
export type FormBlockData = {
  form: PublicForm
  /** The site's privacy policy while it is live, linked under the form's button; null otherwise. */
  privacy: { title: string; href: string } | null
}

/**
 * The Form block's loader (public: it runs for every visitor, with nobody signed in). Reads
 * `formId` from the block's saved options (checked by the site against the block's fields, so a
 * plain id, but read defensively anyway): a whole number, or its digits as text (pages saved before
 * the block moved into the plugin hold a number). The form it names may have been deleted since. Never throws: null for no form, a
 * deleted one, the plugin's tables not set up yet, or a failure (logged without the error object).
 */
export async function loadFormBlock(props: Record<string, unknown>): Promise<FormBlockData | null> {
  const raw = isRecord(props) ? props.formId : undefined
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,10}$/.test(raw.trim()) ? Number(raw) : NaN
  if (!Number.isSafeInteger(id) || id < 1 || id > MAX_ID) return null
  try {
    const form = await getPublicForm(id)
    if (!form) return null
    // The privacy line is extra: if it cannot be read, the form is still shown, without it.
    let privacy: FormBlockData['privacy'] = null
    try {
      const { policy } = await host().privacyPolicy()
      privacy = policy ? { title: policy.title, href: policy.href } : null
    } catch (error) {
      if (process.env.NEXT_PHASE !== 'phase-production-build') host().logError(error, 'form-builder: reading the privacy policy for a form')
    }
    return { form, privacy }
  } catch (error) {
    // A UserError here is "the plugin's tables are not set up": the admin screens say so already.
    // While the site is being built there is often no database: nothing worth logging.
    if (!isUserError(error) && process.env.NEXT_PHASE !== 'phase-production-build') host().logError(error, 'form-builder: loading a form for a page')
    return null
  }
}

type FormInput = { name?: string; description?: string | null; fields?: FormField[]; settings?: FormSettings; isOpen?: boolean }

/** Reads the keys that are present; a missing key means "leave it alone". Throws every problem at once. */
function parseFormInput(raw: unknown, creating: boolean): FormInput {
  const input = isRecord(raw) ? raw : {}
  const errors: Record<string, string> = {}
  const out: FormInput = {}

  if (input.name !== undefined || creating) {
    const name = cleanLine(input.name)
    if (!name) errors.name = 'Give the form a name.'
    else if (name.length > FORM_LIMITS.name) errors.name = `Use at most ${FORM_LIMITS.name} characters.`
    else out.name = name
  }
  if (input.description !== undefined) {
    const description = cleanText(input.description)
    if (description.length > FORM_LIMITS.description) errors.description = `Use at most ${FORM_LIMITS.description} characters.`
    else out.description = description || null
  }
  if (input.fields !== undefined) {
    const result = validateFormFields(input.fields)
    if (result.ok) out.fields = result.fields
    else Object.assign(errors, result.errors)
  }
  if (input.settings !== undefined) {
    const result = validateFormSettings(input.settings)
    if (result.ok) out.settings = result.settings
    else Object.assign(errors, result.errors)
  }
  // A confirmation goes to the address given in one of the form's Email questions.
  const confirmationField = out.settings?.confirmationFieldId
  if (confirmationField && out.fields && !out.fields.some((field) => field.id === confirmationField && field.type === 'email')) {
    errors['settings.confirmationFieldId'] = 'Pick one of the form’s Email questions.'
  }
  if (input.isOpen !== undefined) {
    if (typeof input.isOpen !== 'boolean') errors.isOpen = 'Must be true or false.'
    else out.isOpen = input.isOpen
  }
  if (Object.keys(errors).length) throw new ValidationError(errors)
  return out
}

/** The database handle assertNameFree takes (a transaction is passed in its place). */
type NameCheckDb = Parameters<typeof assertNameFree>[0]

/**
 * `{ name, description?, fields?, settings?, isOpen? }`. Names are unique, whatever their case.
 * `opts.draft` starts the form hidden from visitors; it comes only from the caller, never from `raw`.
 */
export async function createForm(raw: unknown, opts: { draft?: boolean } = {}): Promise<{ id: number }> {
  const input = parseFormInput(raw, true)
  const { t, withTransaction } = await openFormsDatabase()
  return withTransaction(
    async (tx) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)` }).from(t.forms)
      if (Number(n) >= MAX_FORMS) throw new UserError(`You can keep up to ${MAX_FORMS} forms. Delete one first.`)
      await assertNameFree(tx as NameCheckDb, t, input.name!)
      const now = new Date()
      const [row] = await tx
        .insert(t.forms)
        .values({
          name: input.name!,
          description: input.description ?? null,
          fields: input.fields ?? [],
          settings: input.settings ?? {},
          isOpen: input.isOpen ?? true,
          draft: opts.draft === true,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: t.forms.id })
      return { id: row.id }
    },
    { lock: 'form-builder:forms' },
  )
}

/**
 * Responses are personal data, and the address in "Email new responses to" receives every one of
 * them. Building a form needs only the plugin-content permission (developers have it and must never
 * see personal data), so choosing that address needs the right to see responses as well. Clearing
 * the address, or sending the settings back unchanged, is always allowed. `input` is the untrusted
 * form input; `before` the stored form (null for a new one).
 */
export function assertMayRouteResponses(role: Role, input: unknown, before: Pick<FormRecord, 'settings'> | null): void {
  const settings = input && typeof input === 'object' ? (input as { settings?: unknown }).settings : undefined
  const typed = settings && typeof settings === 'object' ? (settings as { notifyEmail?: unknown }).notifyEmail : undefined
  const wanted = typeof typed === 'string' ? typed.trim().toLowerCase() : ''
  if (!wanted || wanted === (before?.settings.notifyEmail ?? '').trim().toLowerCase()) return
  if (can(role, accessPermission('personalData', 'edit'))) return
  throw new ValidationError({ 'settings.notifyEmail': 'Only people who may see responses (admins and editors) can choose where they are emailed.' })
}

/** Any of `{ name, description, fields, settings, isOpen }`. `fields` and `settings` replace what is stored. */
export async function updateForm(id: number, raw: unknown): Promise<FormRecord> {
  const input = parseFormInput(raw, false)
  const { t, withTransaction } = await openFormsDatabase()
  return withTransaction(
    async (tx) => {
      if (input.name) await assertNameFree(tx as NameCheckDb, t, input.name, id)
      const [row] = await tx
        .update(t.forms)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(t.forms.id, id))
        .returning()
      if (!row) throw new UserError('That form no longer exists.')
      return toForm(row)
    },
    { lock: 'form-builder:forms' },
  )
}

/** Deletes the form and every response to it. */
/** Makes a draft form visible to visitors (it stays closed or open as it was set). A person does this. */
export async function publishForm(id: number): Promise<FormRecord> {
  const { db, t } = await openFormsDatabase()
  const published = await db
    .update(t.forms)
    .set({ draft: false, updatedAt: new Date() })
    .where(and(eq(t.forms.id, id), eq(t.forms.draft, true)))
    .returning({ id: t.forms.id })
  const form = await getForm(id)
  if (!form) throw new UserError('Form not found.')
  if (!published.length) throw new UserError('This form is already published.')
  return form
}

export async function deleteForm(id: number): Promise<void> {
  const { db, t } = await openFormsDatabase()
  const [row] = await db.delete(t.forms).where(eq(t.forms.id, id)).returning({ id: t.forms.id })
  if (!row) throw new UserError('That form no longer exists.')
}

type Opened = Awaited<ReturnType<typeof openFormsDatabase>>
async function assertNameFree(db: Opened['db'], t: Opened['t'], name: string, exceptId?: number) {
  // At most MAX_FORMS rows: compared here, folded (case and accents), the same on every database.
  const rows = await db.select({ id: t.forms.id, name: t.forms.name }).from(t.forms)
  if (rows.some((row) => row.id !== exceptId && foldText(row.name) === foldText(name))) throw new ValidationError({ name: 'Another form already has this name.' })
}

// --- Responses -------------------------------------------------------------------------------

export type SubmitResult = { message: string }

/**
 * A visitor sends a form. An oversized answer is refused before anything else runs; then the answers
 * are checked (so a typo costs nothing), the visitor's limit is counted, the spam trap and the
 * captcha run, and only a send that passed both counts toward the form's shared limit (so bots
 * cannot use it up and close the form for everyone). A filled honeypot gets the same answer but
 * nothing is stored. Returns what to show, plus the stored response for the notification (null
 * when nothing was stored).
 */
export async function submitResponse(
  formId: number,
  raw: unknown,
  opts: { client: string | null; honeypot?: unknown; captchaToken?: unknown },
): Promise<SubmitResult & { stored: { form: FormRecord; answers: FormAnswer[] } | null }> {
  const form = await getForm(formId)
  // A draft takes no answers: to a visitor it does not exist yet.
  if (!form || form.draft) throw new UserError('This form is no longer available.')
  if (!form.isOpen) throw new UserError('This form is not accepting responses right now.')

  if (oversizedAnswers(form.fields, raw)) throw new UserError('Some answers are far too long. Shorten them and send the form again.')

  const { phone } = host()
  const result = validateAnswers(form.fields, raw, {
    choices: await choicesFor(form.fields),
    phone: (text) => {
      const problem = phone.validate(text)
      return problem === true ? { ok: true, value: phone.toE164(text) ?? text } : { ok: false, error: problem }
    },
  })
  if (!result.ok) throw new ValidationError(result.errors)

  // Per address first: it bounds the work (and captcha checks) one address can cause.
  if (opts.client) await host().consumeAttempt(`form-builder:ip:${opts.client}`, SUBMIT_CLIENT_RULE)

  const message = form.settings.successMessage ?? DEFAULT_SUCCESS_MESSAGE
  // The spam trap (on unless the form switched it off): a filled hidden box gets the usual answer, and nothing is stored.
  const trapped = form.settings.spamTrap !== false && (typeof opts.honeypot === 'string' ? opts.honeypot.trim() : opts.honeypot)
  if (trapped) return { message, stored: null }
  // The public demo: every visitor shares the admin, so an answer would be readable by all of them.
  // Checked answers get the usual thank-you, and nothing is stored or emailed.
  if (host().isDemo()) return { message, stored: null }
  // Spam protection (src/captcha.ts): only while it is on and its keys were checked.
  await requireCaptcha(opts.captchaToken, opts.client)
  // The form's shared limit counts only sends that got past the trap and the captcha.
  await host().consumeAttempt(`form-builder:form:${form.id}`, SUBMIT_FORM_RULE)

  const { t, withTransaction } = await openFormsDatabase()
  // Counted and inserted under one lock, so parallel sends cannot pass the cap together.
  await withTransaction(
    async (tx) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)` }).from(t.responses).where(eq(t.responses.formId, form.id))
      if (Number(n) >= MAX_RESPONSES_PER_FORM) throw new UserError('This form is not accepting responses right now.')
      await tx.insert(t.responses).values({ formId: form.id, answers: result.answers, createdAt: new Date() })
    },
    { lock: `form-builder:responses:${form.id}` },
  )
  return { message, stored: { form, answers: result.answers } }
}

/**
 * A cheap size check before the answers are read: no answer much longer than the longest one
 * allowed, and no list longer than a question can have options. Only the form's own questions are
 * looked at (other keys are ignored anyway). Answers that pass can still fail `validateAnswers`.
 */
function oversizedAnswers(fields: readonly FormField[], raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const input = raw as Record<string, unknown>
  const longest = FORM_LIMITS.textarea * 4
  return fields.some((field) => {
    const value = Object.hasOwn(input, field.id) ? input[field.id] : undefined
    if (typeof value === 'string') return value.length > longest
    if (Array.isArray(value)) return value.length > FORM_LIMITS.options || value.some((item) => typeof item === 'string' && item.length > longest)
    return false
  })
}

/** Emails a new response to the form's notify address, through its template, when the site can send email. Never throws. */
export async function notifyNewResponse(form: FormRecord, answers: FormAnswer[]): Promise<void> {
  const to = form.settings.notifyEmail
  if (!to) return
  try {
    await host().sendTemplatedEmail({
      purpose: 'team-notification',
      templateId: form.settings.notifyTemplateId ?? null,
      fallback: `${FORM_BUILDER}:${NOTIFICATION_KEY}`,
      to,
      values: { title: form.name },
      // The form's answers, as the email's Details block.
      details: answers.map((answer) => ({ label: answer.label, value: answerToText(answer) })),
    })
  } catch (error) {
    host().logError(error, `form-builder: could not email a response to form ${form.id}`)
  }
}

/** Which email templates the forms use (Email > Templates shows it as "Used by"). */
export async function emailTemplateUsage(): Promise<EmailTemplateUse[]> {
  const { db, t } = await openFormsDatabase()
  const rows = await db.select({ id: t.forms.id, name: t.forms.name, settings: t.forms.settings }).from(t.forms).orderBy(asc(t.forms.name))
  const uses: EmailTemplateUse[] = []
  for (const row of rows) {
    const settings = (row.settings ?? {}) as FormSettings
    const href = `/admin/plugins/${FORM_BUILDER}/forms/${row.id}`
    // A form that picked no template uses this plugin's default one.
    const pick = (templateId: number | undefined, key: string) => (templateId ? { templateId } : { seedKey: `${FORM_BUILDER}:${key}` })
    if (settings.notifyEmail) uses.push({ ...pick(settings.notifyTemplateId, NOTIFICATION_KEY), label: `Form “${row.name}” (notification)`, href })
    if (settings.confirmationFieldId) uses.push({ ...pick(settings.confirmationTemplateId, CONFIRMATION_KEY), label: `Form “${row.name}” (confirmation)`, href })
  }
  return uses
}

// Confirmations go to an address a visitor typed, so they are limited: 3 an hour to one address, 10
// an hour from one visitor. Past that the response is still stored; only the email is skipped.
export const CONFIRM_ADDRESS_RULE = { max: 3, windowMs: 60 * 60 * 1000 }
export const CONFIRM_CLIENT_RULE = { max: 10, windowMs: 60 * 60 * 1000 }

/**
 * Emails the visitor a confirmation when the form asks for one (`confirmationFieldId`), to the
 * address they gave in that Email question. It never contains their answers. Returns whether one
 * was sent. Never throws.
 */
export async function confirmToVisitor(form: FormRecord, answers: FormAnswer[], client: string | null): Promise<boolean> {
  const fieldId = form.settings.confirmationFieldId
  const field = fieldId ? form.fields.find((item) => item.id === fieldId && item.type === 'email') : undefined
  const to = field ? answers.find((answer) => answer.id === field.id)?.value : undefined
  // The answer was checked when it was sent; checked again here because this is where it becomes a
  // recipient: one mailbox, never a list.
  if (typeof to !== 'string' || !to || to.length > 254 || !EMAIL_PATTERN.test(to)) return false
  try {
    // Keyed by a hash, so the counters table never holds visitors' addresses.
    const hash = createHash('sha256').update(mailboxKey(to)).digest('hex').slice(0, 32)
    await host().consumeAttempt(`form-builder:confirm:${hash}`, CONFIRM_ADDRESS_RULE)
    if (client) await host().consumeAttempt(`form-builder:confirm-ip:${client}`, CONFIRM_CLIENT_RULE)
  } catch (error) {
    if (isUserError(error)) return false
    host().logError(error, `form-builder: could not check the confirmation limits for form ${form.id}`)
    return false
  }
  try {
    return await host().sendTemplatedEmail({ purpose: 'visitor-message', templateId: form.settings.confirmationTemplateId ?? null, fallback: `${FORM_BUILDER}:${CONFIRMATION_KEY}`, to, values: { title: form.name } })
  } catch (error) {
    host().logError(error, `form-builder: could not email a confirmation for form ${form.id}`)
    return false
  }
}

export async function listResponses(
  formId: number,
  opts: { page?: unknown; limit?: unknown } = {},
): Promise<{ items: FormResponse[]; total: number; page: number; totalPages: number }> {
  const limit = Math.min(Math.max(Math.trunc(Number(opts.limit)) || 25, 1), 100)
  const requested = Math.min(Math.max(Math.trunc(Number(opts.page)) || 1, 1), 100_000)
  const { db, t } = await openFormsDatabase()
  const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(t.responses).where(eq(t.responses.formId, formId))
  const total = Number(n)
  const totalPages = Math.max(Math.ceil(total / limit), 1)
  const page = Math.min(requested, totalPages)
  const rows = await db
    .select()
    .from(t.responses)
    .where(eq(t.responses.formId, formId))
    .orderBy(desc(t.responses.createdAt), desc(t.responses.id))
    .limit(limit)
    .offset((page - 1) * limit)
  return {
    items: rows.map((row) => ({ id: row.id, answers: row.answers as FormAnswer[], readAt: row.readAt, createdAt: row.createdAt })),
    total,
    page,
    totalPages,
  }
}

/** Marks these responses (or, with no ids, all of the form's) as read. Returns how many changed. */
export async function markResponsesRead(formId: number, ids?: unknown): Promise<number> {
  const { db, t } = await openFormsDatabase()
  const which = ids === undefined ? undefined : toIds(ids)
  if (which && !which.length) return 0
  const rows = await db
    .update(t.responses)
    .set({ readAt: new Date() })
    .where(and(eq(t.responses.formId, formId), isNull(t.responses.readAt), which ? inArray(t.responses.id, which) : undefined))
    .returning({ id: t.responses.id })
  return rows.length
}

/** Deletes these responses of the form. Ids of other forms' responses are ignored. Returns how many went. */
export async function deleteResponses(formId: number, ids: unknown): Promise<number> {
  const which = toIds(ids)
  if (!which.length) return 0
  const { db, t } = await openFormsDatabase()
  const rows = await db
    .delete(t.responses)
    .where(and(eq(t.responses.formId, formId), inArray(t.responses.id, which)))
    .returning({ id: t.responses.id })
  return rows.length
}

/**
 * Every response as CSV: "Submitted", then one column per current field (in form order), then a
 * column for each field that was removed but still has answers (under its last label). Cells that a
 * spreadsheet would run as a formula are prefixed with an apostrophe.
 */
export async function exportResponsesCsv(formId: number): Promise<{ filename: string; csv: string }> {
  const form = await getForm(formId)
  if (!form) throw new UserError('That form no longer exists.')
  const { db, t } = await openFormsDatabase()
  const rows = await db
    .select({ answers: t.responses.answers, createdAt: t.responses.createdAt })
    .from(t.responses)
    .where(eq(t.responses.formId, formId))
    .orderBy(asc(t.responses.createdAt), asc(t.responses.id))

  const columns = new Map<string, string>(form.fields.map((field) => [field.id, field.label]))
  for (const row of rows) for (const answer of row.answers as FormAnswer[]) if (!columns.has(answer.id)) columns.set(answer.id, answer.label)

  const header = ['Submitted', ...columns.values()]
  const lines = rows.map((row) => {
    const byId = new Map((row.answers as FormAnswer[]).map((answer) => [answer.id, answerToText(answer)]))
    return [row.createdAt.toISOString(), ...[...columns.keys()].map((id) => byId.get(id) ?? '')]
  })
  // BOM so Excel reads UTF-8; CRLF line ends as RFC 4180 has them.
  const csv = '\uFEFF' + [header, ...lines].map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n'
  const base = form.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'form'
  return { filename: `${base}-responses-${new Date().toISOString().slice(0, 10)}.csv`, csv }
}
