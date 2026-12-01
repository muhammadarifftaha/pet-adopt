// The media library, read only: assistants pick images that are already there. Uploading stays with
// people (an upload is a file from outside, and `media:edit` is outside the ceiling).
import { z } from 'zod'

import { getMedia, listMedia } from '../../media'
import { UserError } from '../../result'
import type { MediaItem } from '../../types'
import { defineTool } from '../tool'
import { idSchema, pageNumber, pageSize } from './schemas'

const GROUP = 'Media'

const mediaOutput = z.object({
  id: idSchema,
  name: z.string().nullable(),
  alt: z.string(),
  url: z.string(),
  thumbnailUrl: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
})

const toOutput = (item: MediaItem): z.input<typeof mediaOutput> => ({
  id: item.id,
  name: item.name,
  alt: item.alt,
  url: item.url,
  thumbnailUrl: item.thumbnailUrl,
  width: item.width,
  height: item.height,
})

export const listMediaTool = defineTool({
  name: 'site_list_media',
  title: 'List images',
  group: GROUP,
  area: 'media',
  kind: 'read',
  description: 'Lists the images in the media library, newest first, with a search over names and alt text. Use an image\'s id in a pet\'s photoIds or in a page layout.',
  input: z.strictObject({ search: z.string().max(100).optional(), page: pageNumber.optional(), limit: pageSize.optional().describe('Images per page, up to 50 (default 24).') }),
  output: z.object({ images: z.array(mediaOutput), total: z.number().int(), page: z.number().int(), pages: z.number().int() }),
  async run(input) {
    const list = await listMedia({ search: input.search, page: input.page, limit: input.limit })
    return { images: list.docs.map(toOutput), total: list.totalDocs, page: list.page, pages: list.totalPages }
  },
})

export const getMediaTool = defineTool({
  name: 'site_get_media',
  title: 'Get an image',
  group: GROUP,
  area: 'media',
  kind: 'read',
  description: 'Returns one image from the media library: its name, alt text, address and size.',
  input: z.strictObject({ id: idSchema }),
  output: mediaOutput,
  async run(input) {
    const item = await getMedia(input.id)
    if (!item) throw new UserError('Image not found.')
    return toOutput(item)
  },
})
