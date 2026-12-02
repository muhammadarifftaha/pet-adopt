// Pages: look, and make or change DRAFTS. Saving a draft never changes the live page, and settings of a
// live page wait for a person's Publish like the layout does. Nothing here publishes, takes a page
// offline, archives, restores or deletes.
import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { slugify } from '@/lib/slugify'
import { isSystemPageSlug, PET_PAGE_SLUG, stripTransient } from '@/puck/data'

import { changedFields, pageSettings, recordPageActivity } from '../../activity'
import { getPageById, listPages, savePageDetails, saveDraft, unknownBlocks } from '../../pages'
import { UserError, ValidationError } from '../../result'
import type { Page } from '../../types'
import { defineTool } from '../tool'
import { idSchema } from './schemas'

const GROUP = 'Pages'
/** A layout may be as large as the page builder allows (1 MB). */
const LAYOUT_BYTES = 1_100_000

const blockSet = (slug: string) => (slug === PET_PAGE_SLUG ? ('pet-page' as const) : ('page' as const))

const details = {
  title: z.string().min(1).max(120),
  slug: z.string().min(1).max(100).describe('The address after the site name: lowercase letters, numbers and dashes. Leave it out to make it from the title.'),
  seoDescription: z.string().max(160).describe('The text search engines show.'),
  seoImageId: idSchema.describe('The id of an image already in the media library (site_list_media).'),
}

const block = z.strictObject({ type: z.string().min(1).max(60), props: z.record(z.string(), z.unknown()) })
const layoutSchema = z.strictObject({
  content: z.array(block),
  root: z.strictObject({ props: z.record(z.string(), z.unknown()).optional() }).optional(),
  zones: z.record(z.string(), z.array(block)).optional(),
})

type LayoutBlock = z.output<typeof block>
const isNestedBlock = (value: unknown): value is LayoutBlock =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as LayoutBlock).type === 'string' && typeof (value as LayoutBlock).props === 'object' && (value as LayoutBlock).props !== null && !Array.isArray((value as LayoutBlock).props)

/**
 * The page builder needs every block to carry an `id` in its options; fill the ones that were left
 * out. That goes for blocks inside blocks as well (the columns of a Columns block): a block is
 * `{ type, props }` in an array, which the rows of a list option and rich-text documents never are.
 */
function withBlockIds(layout: z.output<typeof layoutSchema>): z.output<typeof layoutSchema> {
  const inside = (value: unknown, depth: number): unknown => {
    if (depth > 60) return value
    if (Array.isArray(value)) return value.map((item) => (isNestedBlock(item) ? fill(item, depth + 1) : inside(item, depth + 1)))
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inside(item, depth + 1)]))
    return value
  }
  const fill = (item: LayoutBlock, depth = 0): LayoutBlock => {
    const props = Object.fromEntries(Object.entries(item.props).map(([key, value]) => [key, inside(value, depth + 1)]))
    return { ...item, props: { ...props, id: typeof item.props.id === 'string' && item.props.id ? item.props.id : `${item.type}-${randomUUID()}` } }
  }
  return {
    ...layout,
    content: layout.content.map((item) => fill(item)),
    ...(layout.zones ? { zones: Object.fromEntries(Object.entries(layout.zones).map(([zone, list]) => [zone, list.map((item) => fill(item))])) } : {}),
  }
}

const settingsOf = (page: Page) => {
  const current = page.draftDetails ?? { title: page.title, slug: page.slug, seo: page.seo }
  return { title: current.title, slug: current.slug, seoDescription: current.seo.description, seoImageId: current.seo.image?.id ?? null }
}

export const listPagesTool = defineTool({
  name: 'site_list_pages',
  title: 'List pages',
  group: GROUP,
  area: 'pages',
  kind: 'read',
  description: 'Lists the site\'s pages, newest change first: address, whether it is live, archived, has changes waiting to be published, and which block set its layout uses.',
  input: z.strictObject({}),
  output: z.object({
    pages: z.array(z.object({ id: idSchema, title: z.string(), slug: z.string(), live: z.boolean(), archived: z.boolean(), unpublishedChanges: z.boolean(), systemPage: z.boolean(), blockSet: z.enum(['page', 'pet-page']) })),
  }),
  async run() {
    const pages = await listPages()
    return {
      pages: pages.map((page) => ({
        id: page.id,
        title: page.draftDetails?.title ?? page.title,
        slug: page.slug,
        live: page.status === 'published' && !page.archivedAt,
        archived: Boolean(page.archivedAt),
        unpublishedChanges: page.hasUnpublishedChanges,
        systemPage: isSystemPageSlug(page.slug),
        blockSet: blockSet(page.slug),
      })),
    }
  },
})

export const getPageTool = defineTool({
  name: 'site_get_page',
  title: 'Get a page',
  group: GROUP,
  area: 'pages',
  kind: 'read',
  description:
    'Returns one page\'s DRAFT layout and settings, and the version to pass back to site_save_page_draft (a save is refused when the page changed since). ' +
    'The layout is null for a page that has none yet. Use site_list_blocks to see which blocks exist.',
  maxOutputBytes: LAYOUT_BYTES,
  input: z.strictObject({ id: idSchema }),
  output: z.object({
    id: idSchema,
    title: z.string(),
    slug: z.string(),
    seoDescription: z.string().nullable(),
    seoImageId: idSchema.nullable(),
    live: z.boolean(),
    archived: z.boolean(),
    blockSet: z.enum(['page', 'pet-page']),
    version: z.number().int(),
    layout: z.record(z.string(), z.unknown()).nullable(),
  }),
  async run(input) {
    const page = await getPageById(input.id)
    if (!page) throw new UserError('Page not found.')
    return {
      id: page.id,
      ...settingsOf(page),
      live: page.status === 'published' && !page.archivedAt,
      archived: Boolean(page.archivedAt),
      blockSet: blockSet(page.slug),
      version: page.updatedAt.getTime(),
      layout: page.puckDraft ? (stripTransient(page.puckDraft as never) as Record<string, unknown>) : null,
    }
  },
})

export const createPageTool = defineTool({
  name: 'site_create_page',
  title: 'Create a page',
  group: GROUP,
  area: 'pages',
  kind: 'draft',
  description: 'Creates a new page that is NOT live (a person publishes it), with a title and optionally an address and search details. Add its layout with site_save_page_draft.',
  input: z.strictObject({ title: details.title, slug: details.slug.optional(), seoDescription: details.seoDescription.optional(), seoImageId: details.seoImageId.optional() }),
  output: z.object({ id: idSchema, slug: z.string(), version: z.number().int() }),
  async run(input, ctx) {
    // The page form makes the address from the title in the browser; the data layer wants one, so it is made here.
    const slug = input.slug ?? (slugify(input.title) || `page-${Date.now().toString(36)}`)
    const saved = await savePageDetails(null, { ...input, slug }, { by: ctx.user.id })
    await recordPageActivity(ctx.user, saved.id, 'page.create', (title) => `Created the page ${title}`)
    const page = await getPageById(saved.id)
    return { id: saved.id, slug: saved.slug, version: page?.updatedAt.getTime() ?? 0 }
  },
})

export const savePageDraftTool = defineTool({
  name: 'site_save_page_draft',
  title: 'Save a page draft',
  group: GROUP,
  area: 'pages',
  kind: 'draft',
  maxInputBytes: LAYOUT_BYTES,
  description:
    'Saves the layout of a page as its DRAFT; the live page does not change until a person publishes. Pass the version from site_get_page: a page that changed since is refused, so you never overwrite someone\'s work. ' +
    'Only blocks from site_list_blocks are accepted (the Pet page template has its own set); block options are checked and anything invalid is removed, except rich text: a rich-text document that is not allowed (see site_list_blocks) refuses the whole save. Blocks may sit inside the slot options of a block. A block without an id in its options gets one.',
  input: z.strictObject({ id: idSchema, baseVersion: z.number().int().min(0).describe('The version returned by site_get_page or by your last save of this page.'), layout: layoutSchema }),
  output: z.object({ version: z.number().int() }),
  async run(input, ctx) {
    const unknown = await unknownBlocks(input.id, input.layout)
    if (unknown.length) throw new ValidationError({ layout: `These blocks do not exist for this page: ${unknown.join(', ')}. Use site_list_blocks.` })
    const saved = await saveDraft(input.id, withBlockIds(input.layout), input.baseVersion, ctx.user.id)
    // Every save is logged (a person's autosave is limited to one entry in fifteen minutes; an assistant's saves are few).
    await recordPageActivity(ctx.user, input.id, 'page.draft', (title) => `Saved a draft of the page ${title}`)
    return { version: saved.version }
  },
})

export const savePageSettingsTool = defineTool({
  name: 'site_save_page_settings',
  title: 'Change a page\'s settings',
  group: GROUP,
  area: 'pages',
  kind: 'draft',
  description: 'Changes the title, address and search details you send. On a live page they wait for a person\'s Publish, like the layout; on any other page they apply at once.',
  input: z.strictObject({ id: idSchema, title: details.title.optional(), slug: details.slug.optional(), seoDescription: details.seoDescription.nullable().optional(), seoImageId: details.seoImageId.nullable().optional() }),
  output: z.object({ id: idSchema, slug: z.string(), waitingForPublish: z.boolean() }),
  async run(input, ctx) {
    const { id, ...changes } = input
    const before = await getPageById(id)
    if (!before) throw new UserError('Page not found.')
    const saved = await savePageDetails(id, changes, { by: ctx.user.id })
    const after = await getPageById(id)
    const waiting = Boolean(after?.draftDetails)
    await recordPageActivity(ctx.user, id, 'page.settings', (title) => `Changed the settings of the page ${title}${waiting ? ' (draft, not live yet)' : ''}`, {
      fields: changedFields(pageSettings(before), pageSettings(after)),
    })
    return { id, slug: saved.slug, waitingForPublish: waiting }
  },
})
