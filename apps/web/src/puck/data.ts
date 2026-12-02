import type { Data } from '@puckeditor/core'

import pluginBlocks from '../../pet-adopt.blocks'

export const EMPTY_DATA: Data = { content: [], root: { props: {} }, zones: {} }

/** Props that are filled in at render time and must never be saved into the page JSON. */
const TRANSIENT_PROPS = ['pets', 'spotlight', 'profiles', 'catalog', 'headingLevel', 'similar', 'empty', 'pluginData']

/** A saved layout is a few kilobytes. Anything near this size is a mistake or an attack. */
const MAX_BYTES = 1_000_000
// How deep the JSON may go. A block inside a column, holding a list option whose rows hold rich text
// with lists inside lists, is deeper than 30 levels; nothing honest comes near 60.
const MAX_DEPTH = 60

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type Block = Data['content'][number]
type Props = Record<string, unknown>

// ---- Blocks inside blocks ------------------------------------------------------------------------
// A block can hold other blocks (the Columns block: each column is a "slot", an array of blocks kept
// in the block's own options). So everything that looks at "every block of the page" has to look
// inside too. A nested block is recognised by its shape, `{ type: string, props: object }` sitting
// in an array: the rows of a list option and the parts of a rich-text document also sit in arrays,
// but neither has `props`, so they are never mistaken for blocks.

const isNestedBlock = (value: unknown): value is Block => isObject(value) && typeof value.type === 'string' && isObject(value.props)

/**
 * `value` (one option of a block, or something inside it) with every block found in it replaced by
 * `each(block)`. Rows of list options and grouped options are looked into, since a slot may sit
 * there. Returns the SAME value when it holds no block, so layouts without slots come out as before.
 */
function mapNestedBlocks(value: unknown, each: (block: Block) => Block, depth = 0): unknown {
  if (depth > MAX_DEPTH) return value
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map((item) => {
      const next = isNestedBlock(item) ? each(item) : mapNestedBlocks(item, each, depth + 1)
      if (next !== item) changed = true
      return next
    })
    return changed ? out : value
  }
  if (isObject(value)) {
    // A block that is not in an array is not in a slot: an option that merely looks like one.
    let changed = false
    const out: Props = {}
    for (const [key, item] of Object.entries(value)) {
      const next = mapNestedBlocks(item, each, depth + 1)
      if (next !== item) changed = true
      out[key] = next
    }
    return changed ? out : value
  }
  return value
}

function stripBlock(item: Block): Block {
  const props = { ...(item.props as Props) }
  for (const key of TRANSIENT_PROPS) delete props[key]
  // Blocks inside this one (in its slots, at any depth) carry render-only props of their own.
  for (const [key, value] of Object.entries(props)) props[key] = mapNestedBlocks(value, stripBlock)
  return { ...item, props } as Block
}

/** Plugin blocks that draw nothing on the site without data from their loader. */
const NEEDS_DATA = new Set(pluginBlocks.filter((block) => block.needsData).map((block) => block.name))
/** Plugin blocks that draw a heading whenever they have data, even with a blank heading option (the Form block). */
const HEADING_FROM_DATA = new Set(pluginBlocks.filter((block) => block.headingFromData).map((block) => block.name))

/** The Heading block (src/puck/primitives.tsx) set to "Sub-heading". */
const isSubHeading = (item: Block) => item.type === 'Heading' && (item.props as Props).rank === 'sub'

/** Whether a block will show a main heading (after its live data has been resolved). */
function showsHeading(item: Block): boolean {
  const props = item.props as Record<string, unknown>
  if (item.type === 'PetSpotlight') return Boolean(props.spotlight)
  // Pet page template: the Pet summary block's heading is the pet's name, always there.
  if (item.type === 'PetSummary') return true
  // A pet block that has nothing to show for this pet (resolveData sets `empty`) draws no heading.
  if (props.empty === true) return false
  // The Heading block as a sub-heading sits under the heading before it: never the page's heading.
  if (isSubHeading(item)) return false
  const hasData = props.pluginData !== null && props.pluginData !== undefined
  // A plugin block whose heading falls back to its data (the Form block: the form's name) shows one
  // whenever the data is there.
  if (HEADING_FROM_DATA.has(item.type) && hasData) return true
  // A plugin block that draws nothing without its data has no heading until the data is there.
  if (NEEDS_DATA.has(item.type) && !hasData) return false
  return typeof props.heading === 'string' && props.heading.trim() !== ''
}

/** The Columns block (src/puck/primitives.tsx): its slots, in the order they are drawn. */
const COLUMNS_BLOCK = 'Columns'
const COLUMN_SLOTS = ['column1', 'column2', 'column3', 'column4']
/** How many of its columns a Columns block draws: 2, 3 or 4; anything else reads as 2. */
const columnCount = (props: Props) => (props.count === 3 || props.count === 4 ? props.count : 2)

/**
 * Gives every block a `headingLevel` for the live page: the first block that shows a heading gets 1
 * (the page's only <h1>), every other block 2 (its heading is an <h2>, its item headings <h3>). Size
 * comes from CSS classes, not tags, so this changes structure, never looks.
 * Blocks are taken in the order a visitor meets them: a block first, then the blocks inside it
 * (column 1 before column 2), then the next block. So a heading inside a column can be the page's
 * heading, and there is still only one. Columns a Columns block does not draw (beyond its count) are
 * skipped: a heading nobody sees must not take the <h1>.
 * A Heading block set to "Sub-heading" never takes the <h1>; its `headingLevel` is one below the
 * last main heading before it, so the outline never skips a level: 2 (an <h2>) under the page's
 * <h1>, or when no heading came before and the page's hidden <h1> stands above it; 3 (an <h3>)
 * under an <h2>. Like every block's, it is the level of the block's own heading, so 1 still means
 * "the page's only <h1>" and nothing else.
 * `hasH1` is false when no block has a heading, so the page can add a hidden <h1> with its title.
 */
export function assignHeadingLevels(data: Data): { data: Data; hasH1: boolean } {
  let hasH1 = false
  let lastMain: 1 | 2 = 1
  const level = (item: Block): Block => {
    const own = !hasH1 && showsHeading(item) ? 1 : 2
    if (own === 1) hasH1 = true
    // Set before the blocks inside are walked: a sub-heading in a column follows the heading of the
    // block that holds it, or one earlier in its column.
    if (showsHeading(item)) lastMain = own
    const props: Props = { ...(item.props as Props) }
    // Columns are walked in their drawn order; any other block's options in name order, so the
    // answer does not depend on the order a database happens to keep an object's keys in.
    const hidden = item.type === COLUMNS_BLOCK ? COLUMN_SLOTS.slice(columnCount(props)) : []
    const keys = item.type === COLUMNS_BLOCK ? COLUMN_SLOTS : Object.keys(props).sort()
    for (const key of keys) {
      // Render-only data (a block's pets, a plugin's loaded data) is not part of the layout.
      if (!(key in props) || hidden.includes(key) || TRANSIENT_PROPS.includes(key)) continue
      props[key] = mapNestedBlocks(props[key], level)
    }
    props.headingLevel = isSubHeading(item) ? lastMain + 1 : own
    return { ...item, props } as Block
  }
  const content = (data.content ?? []).map(level)
  return { data: { ...data, content } as Data, hasH1 }
}

/** The layout without the render-only props, on every block: the content, the zones, and blocks inside blocks. */
export function stripTransient(data: Data): Data {
  const zones = isObject(data.zones)
    ? Object.fromEntries(
        Object.entries(data.zones).map(([name, items]) => [name, Array.isArray(items) ? (items as Block[]).map(stripBlock) : items]),
      )
    : data.zones
  return { ...data, content: (data.content ?? []).map(stripBlock), ...(zones !== undefined ? { zones } : {}) } as Data
}

/** Control characters except tab and line breaks. PostgreSQL refuses a NUL inside JSON text. */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

/** The same value with control characters removed from every string and every key. */
export function stripControlChars<T>(value: T): T {
  if (typeof value === 'string') return value.replace(CONTROL_CHARS, '') as T
  if (Array.isArray(value)) return value.map(stripControlChars) as T
  if (isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.replace(CONTROL_CHARS, ''), stripControlChars(item)])) as T
  }
  return value
}

function withinDepth(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false
  if (Array.isArray(value)) return value.every((item) => withinDepth(item, depth + 1))
  if (isObject(value)) return Object.values(value).every((item) => withinDepth(item, depth + 1))
  return true
}

// A block needs a type and a props object: the renderer reads both of them for every block, so a
// missing or non-object `props` would crash the public page that shows it.
const isBlock = (item: unknown): boolean =>
  isObject(item) && typeof item.type === 'string' && item.type.length > 0 && item.type.length <= 60 && isObject(item.props)

export function isPuckData(value: unknown): value is Data {
  if (!isObject(value) || !Array.isArray(value.content) || !value.content.every(isBlock)) return false
  if (value.root !== undefined && !(isObject(value.root) && (value.root.props === undefined || isObject(value.root.props)))) return false
  if (value.zones !== undefined && !(isObject(value.zones) && Object.values(value.zones).every((zone) => Array.isArray(zone) && zone.every(isBlock)))) {
    return false
  }
  try {
    return withinDepth(value) && JSON.stringify(value).length <= MAX_BYTES
  } catch {
    return false
  }
}

/**
 * Pages the site always has, listed with the other pages but fixed in place: they keep their address
 * and id and cannot be archived or deleted (see ensureSystemPages in src/server/pages.ts).
 */
export const SYSTEM_PAGE_SLUGS = ['home', 'pets', 'pet-page'] as const

/**
 * The Pet page template (system page, id 3): one layout, built with the pet blocks
 * (src/puck/pet-page-config.tsx), that draws every pet's page at /pets/<slug>. It has no address
 * of its own: /pet-page is a 404.
 */
export const PET_PAGE_SLUG = 'pet-page'

/** Every pet's page until the owners publish their own template: what the page used to show. */
export const DEFAULT_PET_PAGE_DATA: Data = {
  root: { props: {} },
  zones: {},
  content: [
    { type: 'PetGallery', props: { id: 'pet-gallery', thumbnails: 'below' } },
    { type: 'PetSummary', props: { id: 'pet-summary', headingStyle: 'normal', photo: 'none', photoShape: 'rounded', showStatus: true, showFacts: true } },
    { type: 'PetDescription', props: { id: 'pet-description', showButton: true, buttonLabel: '' } },
    { type: 'PetHealth', props: { id: 'pet-health', heading: 'Health', showChecks: true, showNotes: true, layout: 'columns', rowGap: 'default' } },
    { type: 'PetPersonality', props: { id: 'pet-personality', heading: 'Personality', showTemperament: true, showGoodWith: true, showNotes: true, layout: 'columns', rowGap: 'default' } },
    { type: 'PetTimeline', props: { id: 'pet-timeline', heading: 'Timeline', align: 'left', order: 'newest', limit: 5, showPhotos: true, showTime: true } },
    { type: 'MorePets', props: { id: 'more-pets', heading: 'More pets like this', count: 3 } },
  ],
}
export const isSystemPageSlug = (slug: string) => (SYSTEM_PAGE_SLUGS as readonly string[]).includes(slug)

/** The Pets page (/pets) until the owners publish their own: just the catalogue. */
export const DEFAULT_PETS_DATA: Data = {
  root: { props: {} },
  zones: {},
  content: [
    {
      type: 'PetCatalog',
      props: { id: 'pet-catalog', heading: 'Adoptable pets', headingStyle: 'normal', intro: '', showFilters: true, background: 'none' },
    },
  ],
}

/** Shown on "/" until the owners publish a page with the slug "home". */
export const DEFAULT_HOME_DATA: Data = {
  root: { props: {} },
  zones: {},
  content: [
    {
      type: 'Hero',
      props: {
        id: 'default-hero',
        heading: 'Find your new best friend',
        subheading: 'Meet the pets looking for a loving home. Message us on WhatsApp to arrange a visit.',
        image: null,
        ctaLabel: 'Meet the pets',
        ctaHref: '/pets',
        showWhatsApp: true,
        align: 'center',
        height: 'md',
      },
    },
    {
      type: 'PetGrid',
      props: {
        id: 'default-grid',
        heading: 'Ready for adoption',
        species: '',
        status: 'available',
        featuredOnly: false,
        limit: 8,
        showViewAll: true,
        background: 'none',
      },
    },
    {
      type: 'CallToAction',
      props: {
        id: 'default-cta',
        heading: 'Have questions about adopting?',
        text: 'Send us a message and we will walk you through the process.',
        action: 'whatsapp',
        buttonLabel: 'Chat on WhatsApp',
        href: '',
        background: 'tint',
      },
    },
  ],
} as Data
