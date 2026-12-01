// A pet's timeline: look, and add or change DRAFT updates. A draft update is hidden from the pet's page
// until a person publishes it. Never returns who wrote an update: team members' names are not for
// assistants.
import { z } from 'zod'

import { TIMELINE_MAX_PHOTOS, TIMELINE_TEXT_MAX_CHARS, TIMELINE_TITLE_MAX, TIME_PATTERN } from '@/lib/pet-timeline'
import { richTextToPlain } from '@/lib/rich-text'

import { quoted, recordActivity } from '../../activity'
import { addTimelineEntry, getTimelineEntry, listTimeline, timelinePet, updateTimelineEntry } from '../../pet-timeline'
import { UserError } from '../../result'
import { defineTool } from '../tool'
import { daySchema, idSchema } from './schemas'

const GROUP = 'Pet timeline'

const entryOutput = z.object({
  id: idSchema,
  petId: idSchema,
  date: z.string(),
  time: z.string().nullable(),
  title: z.string(),
  text: z.string().nullable(),
  photoIds: z.array(idSchema),
  draft: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

const settable = {
  date: daySchema.describe('The day it happened.'),
  time: z.string().regex(TIME_PATTERN, 'Use a time like 09:30 (24-hour).').nullable().describe('Optional time of day in 24-hour form, or null for none.'),
  title: z.string().min(1).max(TIMELINE_TITLE_MAX),
  text: z.string().max(TIMELINE_TEXT_MAX_CHARS).describe('Plain text; blank lines separate paragraphs.'),
  photoIds: z.array(idSchema).max(TIMELINE_MAX_PHOTOS).describe('Ids of images already in the media library (site_list_media).'),
}

const toOutput = (entry: NonNullable<Awaited<ReturnType<typeof getTimelineEntry>>>): z.input<typeof entryOutput> => ({
  id: entry.id,
  petId: entry.petId,
  date: entry.date,
  time: entry.time,
  title: entry.title,
  text: entry.body ? richTextToPlain(entry.body) : null,
  photoIds: entry.photoIds,
  draft: entry.draft,
  createdAt: entry.createdAt,
  updatedAt: entry.updatedAt,
})

/** The data layer calls the text `body`; assistants see `text`, like the form. */
const forDataLayer = ({ text, ...rest }: { text?: string } & Record<string, unknown>) => ({ ...rest, ...(text !== undefined ? { body: text } : {}) })

export const listPetTimeline = defineTool({
  name: 'site_list_pet_timeline',
  title: 'List a pet\'s timeline',
  group: GROUP,
  area: 'pets',
  kind: 'read',
  description: 'Lists the dated updates of one pet, newest first, drafts included (marked draft). Does not say who wrote them.',
  input: z.strictObject({ petId: idSchema }),
  output: z.object({ entries: z.array(entryOutput) }),
  async run(input) {
    if (!(await timelinePet(input.petId))) throw new UserError('Pet not found.')
    return { entries: (await listTimeline(input.petId, { includeDrafts: true })).map(toOutput) }
  },
})

export const addPetTimelineDraft = defineTool({
  name: 'site_add_pet_timeline_draft',
  title: 'Add a draft timeline update',
  group: GROUP,
  area: 'pets',
  kind: 'draft',
  description: 'Adds a dated update to a pet\'s timeline as a DRAFT: hidden from the pet\'s page until a person publishes it. Works on any pet, live or draft.',
  input: z.strictObject({ petId: idSchema, date: settable.date, title: settable.title, time: settable.time.optional(), text: settable.text.optional(), photoIds: settable.photoIds.optional() }),
  output: z.object({ entry: entryOutput }),
  async run(input, ctx) {
    const { petId, ...fields } = input
    const entry = await addTimelineEntry(petId, forDataLayer(fields), ctx.user.id, { draft: true })
    const pet = await timelinePet(petId)
    await recordActivity({
      actor: ctx.user,
      action: 'pet.timeline-add',
      area: 'pets',
      summary: `Added a timeline entry to the pet ${quoted(pet?.name)}`,
      subject: { id: petId, label: pet?.name },
    })
    return { entry: toOutput(entry) }
  },
})

export const updatePetTimelineDraft = defineTool({
  name: 'site_update_pet_timeline_draft',
  title: 'Change a draft timeline update',
  group: GROUP,
  area: 'pets',
  kind: 'draft',
  description: 'Changes the fields you send on a timeline update that is still a DRAFT. An update a person has published is refused.',
  input: z.strictObject({
    id: idSchema,
    date: settable.date.optional(),
    time: settable.time.optional(),
    title: settable.title.optional(),
    text: settable.text.optional(),
    photoIds: settable.photoIds.optional(),
  }),
  output: z.object({ entry: entryOutput }),
  async run(input, ctx) {
    const { id, ...fields } = input
    const before = await getTimelineEntry(id)
    if (!before) throw new UserError('Timeline entry not found.')
    if (!before.draft) throw new UserError('This update is live. Only draft updates can be changed this way.')
    const entry = await updateTimelineEntry(id, forDataLayer(fields), { onlyDraft: true })
    const pet = await timelinePet(entry.petId)
    await recordActivity({
      actor: ctx.user,
      action: 'pet.timeline-update',
      area: 'pets',
      summary: `Updated a timeline entry of the pet ${quoted(pet?.name)}`,
      subject: { id: entry.petId, label: pet?.name },
    })
    return { entry: toOutput(entry) }
  },
})
