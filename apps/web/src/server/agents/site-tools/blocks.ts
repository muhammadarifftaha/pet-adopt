// The catalogue of page blocks, for an AI assistant that writes a layout: every block's name, which
// block sets offer it, its options (type, choices, limits) and its default options. Generated from the
// same configs the page builder uses, so it can never drift from what a page accepts.
//
// Rich text is explained too: a plain string, or the small document the builder's field writes.
// Pickers are explained, never run: an image is `{ id, url, alt }` (from site_get_media), a pet is a pet
// id (from site_list_pets). A plugin block's `choice` option says to choose it in the page builder.
import { z } from 'zod'

import { pickerKindOf } from '@/puck/picker-kind'
import { BLOCK_RICH_TEXT_MAX_CHARS } from '@/puck/rich-text-value'

import { defineTool } from '../tool'

type FieldDescription = {
  type: string
  label?: string
  /** For a choice: the values to send. */
  options?: Array<{ value: string | number | boolean | null; label: string }>
  /** For a number: its limits. For rich text, `max` is the visible characters allowed. */
  min?: number
  max?: number
  step?: number
  /** For a list or a group: the options of each item. */
  items?: Record<string, FieldDescription>
  /** How to fill it, for the ones that need explaining. */
  note?: string
}
export type BlockDescription = {
  name: string
  label: string
  /** `page` is every ordinary page, `pet-page` the Pet page template. */
  sets: Array<'page' | 'pet-page'>
  category: string | null
  fields: Record<string, FieldDescription>
  defaultProps: Record<string, unknown>
}

type PuckField = {
  type?: string
  label?: string
  options?: ReadonlyArray<{ value: unknown; label?: unknown }>
  min?: number
  max?: number
  step?: number
  plainValue?: boolean
  /** A rich-text option (src/puck/rich-text-field.tsx), and the visible characters it may hold. */
  richText?: boolean
  maxChars?: number
  arrayFields?: Record<string, PuckField>
  objectFields?: Record<string, PuckField>
}
type PuckComponent = { label?: string; fields?: Record<string, PuckField>; defaultProps?: Record<string, unknown> }

const scalar = (value: unknown): value is string | number | boolean | null => value === null || ['string', 'number', 'boolean'].includes(typeof value)

/** One field, described. Every field type the page builder uses has a case; an unknown one says so. */
export function describeField(field: PuckField): FieldDescription {
  const label = typeof field.label === 'string' ? field.label : undefined
  const base = label ? { label } : {}
  switch (field.type) {
    case 'text':
    case 'textarea':
      return { type: field.type, ...base }
    case 'number':
      return { type: 'number', ...base, ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}), ...(field.step !== undefined ? { step: field.step } : {}) }
    case 'select':
    case 'radio':
      return {
        type: field.type,
        ...base,
        options: (field.options ?? []).filter((option) => scalar(option.value)).map((option) => ({ value: option.value as string | number | boolean | null, label: typeof option.label === 'string' ? option.label : String(option.value) })),
      }
    case 'array':
      return { type: 'list', ...base, items: describeFields(field.arrayFields ?? {}), note: 'A list: send an array of objects with these options.' }
    case 'object':
      return { type: 'group', ...base, items: describeFields(field.objectFields ?? {}) }
    case 'slot':
      return { type: 'slot', ...base, note: 'Holds other blocks: an array of { type, props } objects.' }
    case 'custom':
    case 'external': {
      if (field.richText) {
        const max = typeof field.maxChars === 'number' && field.maxChars > 0 ? field.maxChars : BLOCK_RICH_TEXT_MAX_CHARS
        return {
          type: 'richText',
          ...base,
          max,
          note:
            'Text with simple formatting. Send either a plain string (a blank line between paragraphs), or a document: ' +
            '{ "type": "doc", "content": [ … ] } whose content is paragraphs ({ "type": "paragraph", "content": [{ "type": "text", "text": "…", "marks": [ … ] }] }) and lists ' +
            '({ "type": "bulletList" | "orderedList", "content": [{ "type": "listItem", "content": [ a paragraph first, then paragraphs or lists ] }] }). ' +
            'Marks: { "type": "bold" }, { "type": "italic" }, { "type": "underline" }, { "type": "link", "attrs": { "href": "/a-page-on-this-site or https://…" } }. ' +
            `At most ${max} visible characters. A document with anything else in it is refused, and nothing is saved.`,
        }
      }
      const picker = pickerKindOf(field)
      if (picker === 'media') return { type: 'image', ...base, note: 'An image from the media library: { "id": 12, "url": "/media/…", "alt": "…" }. Get it from site_get_media or site_list_media.' }
      if (picker === 'pet') return { type: 'pet', ...base, note: 'A pet id (a number). Get it from site_list_pets. A draft pet stays hidden on the site until a person publishes it.' }
      if (field.plainValue) return { type: 'choice', ...base, note: 'One of this plugin\'s own items (an id). Choose it in the page builder; assistants cannot list them yet.' }
      return { type: 'unsupported', ...base, note: 'Set in the page builder only.' }
    }
    default:
      return { type: 'unsupported', ...base, note: 'Set in the page builder only.' }
  }
}

function describeFields(fields: Record<string, PuckField>): Record<string, FieldDescription> {
  return Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, describeField(field)]))
}

/** The default options as plain JSON (anything a function or an element is left out). */
function plainDefaults(defaults: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(defaults ?? {})) as Record<string, unknown>
  } catch {
    return {}
  }
}

/** Every block of a config as a description, noting which set it belongs to. */
function describeConfig(config: { components: Record<string, unknown>; categories?: Record<string, { components?: string[]; title?: string }> }, set: 'page' | 'pet-page'): Map<string, BlockDescription> {
  const categoryOf = new Map<string, string>()
  for (const [key, category] of Object.entries(config.categories ?? {})) for (const name of category.components ?? []) categoryOf.set(name, category.title ?? key)
  const out = new Map<string, BlockDescription>()
  for (const [name, raw] of Object.entries(config.components)) {
    const component = raw as PuckComponent
    out.set(name, { name, label: component.label ?? name, sets: [set], category: categoryOf.get(name) ?? null, fields: describeFields(component.fields ?? {}), defaultProps: plainDefaults(component.defaultProps) })
  }
  return out
}

/** Both block sets, one entry per block (a block in both sets lists both). */
export async function describeBlocks(): Promise<BlockDescription[]> {
  const [pages, pet] = await Promise.all([import('@/puck/config'), import('@/puck/pet-page-config')])
  const merged = describeConfig(pages.config as never, 'page')
  for (const [name, block] of describeConfig(pet.petPageConfig as never, 'pet-page')) {
    const existing = merged.get(name)
    if (existing) existing.sets.push('pet-page')
    else merged.set(name, block)
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export const listBlocks = defineTool({
  name: 'site_list_blocks',
  title: 'List page blocks',
  group: 'Pages',
  area: 'pages',
  kind: 'read',
  description:
    'Lists every block a page layout can hold: its name, label, which block sets offer it (page or pet-page), its options with their types and allowed values, and its default options. ' +
    'A layout is { content: [{ type, props }], root?, zones? } and the type must be one of these names.',
  maxOutputBytes: 512 * 1024,
  input: z.strictObject({}),
  output: z.object({
    blocks: z.array(
      z.object({
        name: z.string(),
        label: z.string(),
        sets: z.array(z.enum(['page', 'pet-page'])),
        category: z.string().nullable(),
        fields: z.record(z.string(), z.unknown()),
        defaultProps: z.record(z.string(), z.unknown()),
      }),
    ),
  }),
  async run() {
    return { blocks: await describeBlocks() }
  },
})
