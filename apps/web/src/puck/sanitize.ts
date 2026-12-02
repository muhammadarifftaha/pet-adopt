import type { Config, Data } from '@puckeditor/core'

import { validateRichText } from '@/lib/rich-text'

import { BLOCK_RICH_TEXT_MAX_CHARS, legacyText } from './rich-text-value'

// Makes a saved layout safe to draw. A layout is JSON that a browser sent, so a block's options can
// hold anything: an object where the block expects text (React refuses to draw it, and the whole
// page fails), or a made-up value for a choice (which the blocks put into class names). This checks
// every block against the fields its config declares and REMOVES what does not fit, so the block
// falls back to its usual look. Nothing is reordered, and blocks at the top of the page that the
// config does not know are left as they are (the renderer skips them).
//
// Blocks inside another block's slot (the columns of a Columns block) are stricter: one the page's
// own block set does not offer is removed. Slots are new, so no older page relies on keeping one,
// and the page builder cannot work with it: Puck walks into slots on every change to the block that
// holds them and stops with "Could not find component config" on a type it does not know. The one
// thing added is what Puck adds itself when it opens a page: an empty list for every slot a block
// declares but lacks, so the stored layout and the builder's copy of it are the same.
//
// Pure, and used twice: when a layout is saved (src/server/pages.ts) and again when it is drawn
// (BuilderContent), so a layout stored before this check existed cannot break a page either.

/** The longest text a plugin block's `choice` option may save (MAX_CHOICE_LENGTH in plugin-blocks.tsx). */
const MAX_CHOICE_TEXT = 200

type Json = Record<string, unknown>
type Field = {
  type?: string
  options?: ReadonlyArray<{ value: unknown }>
  /** A custom field whose value is one plain id (a plugin block's `choice` option): never an object. */
  plainValue?: boolean
  /** A custom field that holds rich text (src/puck/rich-text-field.tsx): a plain string, or a rich-text document. */
  richText?: boolean
  /** For rich text: the visible characters a document may hold. */
  maxChars?: number
  label?: string
  arrayFields?: Record<string, Field>
  objectFields?: Record<string, Field>
}
type Block = { type: string; props: Json }
type Component = { label?: string; fields?: Record<string, Field> }
/**
 * What a walk checks against: `config` for every block's options, and `slotConfig`, the blocks that
 * may sit inside a slot (the page's own set; the same config unless the caller says otherwise).
 */
type Sets = { config: Config; slotConfig: Config }

const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isBlock = (value: unknown): value is Block => isObject(value) && typeof value.type === 'string' && isObject(value.props)
const isText = (value: unknown) => typeof value === 'string' || typeof value === 'number'
/** A missing value is always fine: every block option is optional. */
const missing = (value: unknown) => value === undefined || value === null

/** Inside a picker's value (an image is `{ id, url, alt }`), these are drawn as text or addresses. */
const TEXT_KEYS = new Set(['url', 'src', 'href', 'alt', 'name', 'label', 'title', 'thumbnailUrl'])

/** A picker's value: a plain value, or one flat object of plain values with its text keys as text. */
function cleanPicked(value: unknown): unknown {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (!isObject(value)) return undefined
  const out: Json = {}
  for (const [key, entry] of Object.entries(value)) {
    if (TEXT_KEYS.has(key) ? typeof entry === 'string' : entry === null || ['string', 'number', 'boolean'].includes(typeof entry)) out[key] = entry
  }
  return out
}

/**
 * The block's config, looked up as the config's OWN key: a type such as "constructor" or "toString"
 * would otherwise find what every object inherits and pass for a block.
 */
function componentOf(config: Config, type: string): Component | undefined {
  const components = config.components as Record<string, Component | undefined>
  return Object.prototype.hasOwnProperty.call(components, type) ? components[type] : undefined
}

const richTextLimit = (field: Field) => (typeof field.maxChars === 'number' && field.maxChars > 0 ? field.maxChars : BLOCK_RICH_TEXT_MAX_CHARS)

/**
 * A rich-text option (src/puck/rich-text-value.ts). The plain text it used to be is kept as it is,
 * so a page nobody edited keeps its exact text: a string of any length (the 1 MB cap on a layout
 * bounds it), and a number as its digits (these were text fields that kept numbers, and the blocks
 * drew them). A document is REBUILT from the allowed parts (paragraphs, lists, bold, italic,
 * underline, checked links), so nothing else can ride along; one that is not a valid document is
 * removed, as is any other kind of value.
 */
function cleanRichText(value: unknown, field: Field): unknown {
  const plain = legacyText(value)
  if (plain !== null) return plain
  if (!isObject(value)) return undefined
  const result = validateRichText(value, { maxChars: richTextLimit(field) })
  return result.ok ? result.doc : undefined
}

function cleanValue(value: unknown, field: Field, sets: Sets): unknown {
  if (missing(value)) return value
  switch (field.type) {
    case 'text':
    case 'textarea':
      return isText(value) ? value : undefined
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    case 'select':
    case 'radio':
      // Only a value the field offers. Without a list of options there is nothing to check against.
      return !field.options || field.options.some((option) => option.value === value) ? (isObject(value) || Array.isArray(value) ? undefined : value) : undefined
    case 'array':
      if (!Array.isArray(value)) return undefined
      return value.filter(isObject).map((item) => cleanProps(item, field.arrayFields ?? {}, sets))
    case 'object':
      return isObject(value) ? cleanProps(value, field.objectFields ?? {}, sets) : undefined
    case 'slot':
      // Only blocks of the page's own set (see the notes at the top).
      return Array.isArray(value)
        ? value
            .filter(isBlock)
            .filter((block) => componentOf(sets.slotConfig, block.type) !== undefined)
            .map((block) => cleanBlock(block, sets))
        : undefined
    case 'custom':
    case 'external':
      if (field.richText) return cleanRichText(value, field)
      if (field.plainValue) return (typeof value === 'string' && value.length <= MAX_CHOICE_TEXT) || (typeof value === 'number' && Number.isFinite(value)) ? value : undefined
      return cleanPicked(value)
    default:
      return value
  }
}

function cleanProps(props: Json, fields: Record<string, Field>, sets: Sets): Json {
  const out: Json = {}
  for (const [key, value] of Object.entries(props)) {
    const field = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined
    // A prop no field declares (the block's id, an option the editor no longer shows) is kept only
    // as a plain value: nothing a block could try to draw as an element.
    const cleaned = field ? cleanValue(value, field, sets) : missing(value) || ['string', 'number', 'boolean'].includes(typeof value) ? value : undefined
    if (cleaned !== undefined) out[key] = cleaned
  }
  return out
}

function cleanBlock(block: Block, sets: Sets): Block {
  const component = componentOf(sets.config, block.type)
  if (!component) return block
  const fields = component.fields ?? {}
  const props = cleanProps(block.props, fields, sets)
  // Every slot the block declares is a list, as Puck makes it when it opens the page (its
  // defaultSlots). A layout written elsewhere (an AI assistant's Columns with two of its four
  // columns) would otherwise differ from the builder's copy, which reads as an unsaved edit.
  for (const [key, field] of Object.entries(fields)) if (field.type === 'slot' && !Array.isArray(props[key])) props[key] = []
  return { ...block, props }
}

/**
 * The layout with every block's options checked against `config` (see the notes above).
 * `options.slotBlocks` is the set a slot may hold when it is narrower than `config`: a save checks
 * options against every block the builders know, but a column of an ordinary page must not keep a
 * Pet page block (nor the reverse), which that page's builder could not open.
 */
export function sanitizeLayout<T extends Data>(data: T, config: Config, options: { slotBlocks?: Config } = {}): T {
  const sets: Sets = { config, slotConfig: options.slotBlocks ?? config }
  const blocks = (list: unknown) => (Array.isArray(list) ? list.map((item) => (isBlock(item) ? cleanBlock(item, sets) : item)) : list)
  const zones = isObject(data.zones) ? Object.fromEntries(Object.entries(data.zones).map(([zone, list]) => [zone, blocks(list)])) : data.zones
  return { ...data, content: blocks(data.content), ...(data.zones === undefined ? {} : { zones }) } as T
}

/**
 * The layout as the page builder holds it once opened: Puck (its defaultSlots) gives every block an
 * empty list for each slot its config declares and the block has no value for, wherever the block
 * sits. Nothing else is touched. The builder compares its own copy with the stored layout to tell
 * whether there is anything to save; a layout stored without all its slots (written before a save
 * filled them in) must not read as an edit the moment the page opens.
 */
export function withEmptySlots<T extends Data>(data: T, config: Config): T {
  const fill = (item: unknown, depth: number): unknown => {
    if (depth > 40 || !isBlock(item)) return item
    const fields: Record<string, Field> = componentOf(config, item.type)?.fields ?? {}
    const props: Json = { ...item.props }
    for (const [key, field] of Object.entries(fields)) {
      if (field.type !== 'slot') continue
      if (props[key] === undefined) props[key] = []
      else if (Array.isArray(props[key])) props[key] = (props[key] as unknown[]).map((inner) => fill(inner, depth + 1))
    }
    return { ...item, props }
  }
  const blocks = (list: unknown) => (Array.isArray(list) ? list.map((item) => fill(item, 0)) : list)
  const zones = isObject(data.zones) ? Object.fromEntries(Object.entries(data.zones).map(([zone, list]) => [zone, blocks(list)])) : data.zones
  return { ...data, content: blocks(data.content), ...(data.zones === undefined ? {} : { zones }) } as T
}

// ---- Rich text that would be lost -----------------------------------------------------------------
// The check above is lenient on purpose: it also runs when a page is drawn, where a bad value must
// simply not show. A SAVE must not be lenient about rich text, though: removing a document that is
// too long, or that holds a link the site does not allow, would throw a person's writing away
// without a word. So the save asks this first and refuses with the reasons (src/server/pages.ts).

/** The validator speaks of "the notes" (it was written for a pet's notes); a block's option is "the text". */
const aboutText = (message: string) =>
  message
    .replace(/The notes are not a valid document/g, 'The text is not a valid document')
    .replace(/The notes are too complex/g, 'The text is too complex')
    .replace(/The notes contain /g, 'The text contains ')
    .replace(/The notes /g, 'The text ')
    .replace(/the notes/g, 'the text')

/**
 * Why this rich-text option would be removed, or null when it is fine. Plain text, the older form
 * (a string of any length, or a number), is never a problem: it is kept as it is.
 */
function richTextProblem(value: unknown, field: Field): string | null {
  if (missing(value) || legacyText(value) !== null) return null
  // Any other plain value (a boolean) was never drawn as text: removing it loses nothing a person wrote.
  if (typeof value !== 'object') return null
  const result = validateRichText(value, { maxChars: richTextLimit(field) })
  return result.ok ? null : aboutText(result.error)
}

function propsProblems(props: Json, fields: Record<string, Field>, sets: Sets, where: string, out: string[], depth: number): void {
  if (depth > 40) return
  for (const [key, value] of Object.entries(props)) {
    const field = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined
    if (!field || missing(value)) continue
    const label = typeof field.label === 'string' && field.label ? field.label : key
    if (field.type === 'array' && Array.isArray(value)) {
      value.forEach((item, i) => {
        if (isObject(item)) propsProblems(item, field.arrayFields ?? {}, sets, `${where}, ${label} ${i + 1}`, out, depth + 1)
      })
    } else if (field.type === 'object' && isObject(value)) {
      propsProblems(value, field.objectFields ?? {}, sets, `${where}, ${label}`, out, depth + 1)
    } else if (field.type === 'slot' && Array.isArray(value)) {
      // A block the slot may not hold is removed whole (cleanValue), so its text is not judged here.
      for (const block of value) if (isBlock(block) && componentOf(sets.slotConfig, block.type)) blockProblems(block, sets, out, depth + 1)
    } else if ((field.type === 'custom' || field.type === 'external') && field.richText) {
      const problem = richTextProblem(value, field)
      if (problem) out.push(`${where}, "${label}": ${problem}`)
    }
  }
}

function blockProblems(block: Block, sets: Sets, out: string[], depth: number): void {
  const component = componentOf(sets.config, block.type)
  if (!component) return
  const name = typeof component.label === 'string' && component.label ? component.label : block.type
  propsProblems(block.props, component.fields ?? {}, sets, `The ${name} block`, out, depth)
}

/**
 * One sentence for every rich-text option in the layout that holds a document the site would not
 * keep (too long, a link that is not allowed, formatting outside the allowed set, not a document at
 * all), wherever its block sits: the content, the zones, a slot inside another block, and inside
 * list and group options. Plain text, the older form of these options, is never a problem.
 * `options.slotBlocks` as for sanitizeLayout. Empty when the layout can be saved as it is.
 */
export function richTextProblems(data: Data, config: Config, options: { slotBlocks?: Config } = {}): string[] {
  const out: string[] = []
  const sets: Sets = { config, slotConfig: options.slotBlocks ?? config }
  const blocks = (list: unknown) => {
    if (Array.isArray(list)) for (const item of list) if (isBlock(item)) blockProblems(item, sets, out, 0)
  }
  blocks(data.content)
  if (isObject(data.zones)) for (const list of Object.values(data.zones)) blocks(list)
  return out
}

/**
 * One word for a class name ("section-<this>"): letters, digits and dashes only, so a stored value
 * can never add classes of its own. Anything else becomes `fallback`.
 */
export function classToken(value: unknown, fallback = 'default'): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value) ? value : fallback
}
