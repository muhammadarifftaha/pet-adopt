// The pure half of plugin blocks (`definePluginBlock` in @pet-adopt/plugin-sdk, listed in
// apps/web/pet-adopt.blocks.ts): the checks of a site's block list and of each block's saved options.
// Used by the page builder's blocks (src/puck/plugin-blocks.tsx, which re-exports these names) and by
// the server's loader call (src/puck/plugin-block-data.ts), so it runs in the browser and on the
// server alike: no React, no server-only imports.
import type { AnyPluginBlock, PluginBlockField } from '@pet-adopt/plugin-sdk'

export type Json = Record<string, unknown>

/** A block's type in saved pages: letters and digits, starting with a capital (at most 60, see isPuckData). */
export const PLUGIN_BLOCK_NAME = /^[A-Z][A-Za-z0-9]{0,59}$/

/** The render-only prop that holds what a block's loader returned (in TRANSIENT_PROPS). */
export const PLUGIN_DATA_PROP = 'pluginData'

/** Names the page builder or plugin-blocks.tsx uses on every block, so an option cannot have them. */
const RESERVED_OPTIONS = new Set(['id', 'puck', 'editMode', 'padding', 'spacing', 'headingLevel', 'data', 'editing', PLUGIN_DATA_PROP])

const FIELD_TYPES = new Set(['text', 'textarea', 'number', 'select', 'radio', 'choice'])

/** The longest text a `choice` option may save (the SDK documents it). */
export const MAX_CHOICE_LENGTH = 200

/** What a `choice` option may hold: an id as text or a number. Anything else (an object) is refused. */
export const isChoiceValue = (value: unknown): value is string | number =>
  (typeof value === 'string' && value.length <= MAX_CHOICE_LENGTH) || (typeof value === 'number' && Number.isFinite(value))
const isPlain = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value)
export const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** What is wrong with a site's list of plugin blocks, as sentences; empty when it is fine. */
export function pluginBlockProblems(blocks: readonly AnyPluginBlock[], builtIn: readonly string[]): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  if (!Array.isArray(blocks)) return ['pet-adopt.blocks.ts must export a list of blocks (defineBlocks([...])).']
  for (const block of blocks) {
    const name = typeof block?.name === 'string' ? block.name : ''
    const who = `Plugin block "${name}"`
    if (!PLUGIN_BLOCK_NAME.test(name)) {
      problems.push(`A plugin block's name must be letters and digits starting with a capital, such as "AcmeGallery" (got ${JSON.stringify(block?.name)}).`)
      continue
    }
    if (builtIn.includes(name)) problems.push(`${who} has the name of a built-in block. Names must be unique.`)
    if (seen.has(name)) problems.push(`${who} is listed twice. Names must be unique.`)
    seen.add(name)
    if (typeof block.label !== 'string' || !block.label.trim()) problems.push(`${who} needs a label.`)
    if (typeof block.plugin !== 'string' || !block.plugin) problems.push(`${who} must name its plugin.`)
    if (typeof block.render !== 'function') problems.push(`${who} needs a render function.`)
    if (block.css !== undefined && typeof block.css !== 'string') problems.push(`${who}: css must be text.`)
    if (!isObject(block.fields)) problems.push(`${who} needs a fields object (it may be empty).`)
    if (!isObject(block.defaultProps)) problems.push(`${who} needs defaultProps (it may be empty).`)
    if (!isObject(block.fields) || !isObject(block.defaultProps)) continue
    for (const key of new Set([...Object.keys(block.fields), ...Object.keys(block.defaultProps)])) {
      if (RESERVED_OPTIONS.has(key)) problems.push(`${who}: an option cannot be named "${key}".`)
    }
    for (const flag of ['needsData', 'headingFromData', 'petPage'] as const) {
      if (block[flag] !== undefined && typeof block[flag] !== 'boolean') problems.push(`${who}: ${flag} must be true or false.`)
    }
    if (block.dataOptions !== undefined) {
      const known = new Set([...Object.keys(block.fields), ...Object.keys(block.defaultProps)])
      if (!Array.isArray(block.dataOptions) || !(block.dataOptions as unknown[]).every((key) => typeof key === 'string' && known.has(key))) {
        problems.push(`${who}: dataOptions must be a list of the block's own option names.`)
      }
    }
    for (const [key, value] of Object.entries(block.defaultProps)) {
      if (!isPlain(value)) problems.push(`${who}: the default of "${key}" must be text, a number, true, false or null.`)
    }
    for (const [key, field] of Object.entries(block.fields as Record<string, PluginBlockField | undefined>)) {
      if (!field) continue
      if (!FIELD_TYPES.has(field.type)) problems.push(`${who}: option "${key}" has an unknown type "${String(field.type)}".`)
      else if (typeof field.label !== 'string' || !field.label.trim()) problems.push(`${who}: option "${key}" needs a label.`)
      else if ((field.type === 'select' || field.type === 'radio') && !(Array.isArray(field.options) && field.options.length > 0 && field.options.every((o) => typeof o?.label === 'string' && isPlain(o.value) && o.value !== null))) {
        problems.push(`${who}: option "${key}" needs a list of choices ({ label, value }).`)
      } else if (field.type === 'choice' && typeof field.load !== 'function') {
        problems.push(`${who}: option "${key}" needs a load function (a server action that lists the choices).`)
      } else if (field.type === 'choice' && field.empty !== undefined && typeof field.empty !== 'string') {
        problems.push(`${who}: option "${key}": empty must be text.`)
      }
    }
  }
  return problems
}

/**
 * A block's own options out of what a page (or a browser) holds for it, each one checked: a missing
 * value or one of the wrong kind becomes the default, a number is kept inside its limits, a select
 * or radio value must be one the option offers, and a `choice` value must be an id (text up to 200
 * characters, or a number); whether that record still exists is the loader's business. Nothing else
 * is passed on, so a block's `render` and its loader only ever see options of the kinds the block declared.
 */
export function pluginBlockOptions(block: AnyPluginBlock, props: Json): Json {
  const fields = block.fields as Record<string, PluginBlockField | undefined>
  const defaults = block.defaultProps as Json
  const out: Json = {}
  for (const key of new Set([...Object.keys(defaults), ...Object.keys(fields)])) {
    const field = fields[key]
    const fallback = defaults[key]
    const value = Object.prototype.hasOwnProperty.call(props, key) ? props[key] : undefined
    let checked: unknown
    if (!field) {
      // An option the sidebar does not show: kept only when it is the same kind as its default.
      checked = isPlain(value) && value !== null && typeof value === typeof fallback ? value : undefined
    } else if (field.type === 'text' || field.type === 'textarea') {
      checked = typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined
    } else if (field.type === 'number') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        checked = Math.min(Math.max(value, field.min ?? -Infinity), field.max ?? Infinity)
      }
    } else if (field.type === 'select' || field.type === 'radio') {
      checked = field.options.some((option) => option.value === value) ? value : undefined
    } else if (field.type === 'choice') {
      // An id from the plugin's own list. Whether it still exists is the loader's business.
      checked = isChoiceValue(value) ? value : undefined
    }
    out[key] = checked === undefined ? fallback : checked
  }
  return out
}
