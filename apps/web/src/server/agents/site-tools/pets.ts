// Pets: look, and make or change drafts. A pet an assistant makes is a draft (hidden from visitors
// everywhere) until a person publishes it, and a pet that is already live is read only to assistants.
//
// Left out of what an assistant may write, because they decide who sees a pet or where adopters go:
// status, adoption date, featured, link-only, urgent and the contact number. The contact number is not
// returned either: it is a person's number.
import { z } from 'zod'

import { AGE_GROUPS, AGE_UNITS, GOOD_WITH, SEXES, SIZES, SPECIES_MAX_LENGTH, STATUSES, TEMPERAMENTS } from '@/lib/options'
import { richTextToPlain } from '@/lib/rich-text'

import { changedFields, quoted, recordActivity } from '../../activity'
import { getPetById, queryPets, savePet } from '../../pets'
import { UserError } from '../../result'
import type { Pet } from '../../types'
import { defineTool } from '../tool'
import { daySchema, idSchema, instant, oneOf, pageNumber, pageSize } from './schemas'

/** What an assistant may set. Everything is optional on a change; a new pet needs a name and photos. */
const settable = {
  species: z.string().min(1).max(SPECIES_MAX_LENGTH).describe('For example "dog", "cat" or "guinea pig". Any text is accepted.'),
  breed: z.string().max(80),
  sex: oneOf(SEXES),
  size: oneOf(SIZES),
  ageGroup: oneOf(AGE_GROUPS).describe('Only used when no birth date or age is given.'),
  birthDate: daySchema.describe('The exact birth date. Give this or ageValue with ageUnit, not both.'),
  ageValue: z.number().int().min(1).max(200).describe('An estimate such as 8 with ageUnit "months". Needs ageUnit.'),
  ageUnit: oneOf(AGE_UNITS),
  color: z.string().max(60),
  city: z.string().max(60),
  state: z.string().max(60),
  country: z.string().length(2).describe('Two-letter country code, for example "MY".'),
  vaccinated: z.boolean(),
  neutered: z.boolean(),
  microchipped: z.boolean(),
  houseTrained: z.boolean(),
  specialNeeds: z.boolean(),
  temperament: z.array(oneOf(TEMPERAMENTS)).max(TEMPERAMENTS.length),
  goodWith: z.array(oneOf(GOOD_WITH)).max(GOOD_WITH.length),
  healthNotes: z.string().max(2000).describe('Plain text; blank lines separate paragraphs.'),
  personalityNotes: z.string().max(2000).describe('Plain text; blank lines separate paragraphs.'),
  description: z.string().max(5000).describe('Plain text; blank lines separate paragraphs.'),
  videoUrl: z.string().max(300).describe('An https link, for example a YouTube video.'),
  adoptionFee: z.number().min(0).max(1_000_000_000),
  rescuedAt: daySchema,
  seoTitle: z.string().max(70),
  seoDescription: z.string().max(160),
  seoImageId: idSchema.describe('The id of an image already in the media library (site_list_media).'),
  photoIds: z.array(idSchema).min(1).max(10).describe('Ids of images already in the media library (site_list_media), the first is the cover. Assistants cannot upload.'),
}

const petOutput = z.object({
  id: idSchema,
  name: z.string(),
  slug: z.string(),
  status: z.string(),
  species: z.string(),
  draft: z.boolean(),
  unlisted: z.boolean(),
  featured: z.boolean(),
  urgent: z.boolean(),
  sex: z.string().nullable(),
  size: z.string().nullable(),
  breed: z.string().nullable(),
  ageGroup: z.string().nullable(),
  ageDescription: z.string().nullable(),
  birthDate: z.string().nullable(),
  color: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  country: z.string().nullable(),
  location: z.string().nullable(),
  vaccinated: z.boolean(),
  neutered: z.boolean(),
  microchipped: z.boolean(),
  houseTrained: z.boolean(),
  specialNeeds: z.boolean(),
  temperament: z.array(z.string()),
  goodWith: z.array(z.string()),
  healthNotes: z.string().nullable(),
  personalityNotes: z.string().nullable(),
  description: z.string().nullable(),
  videoUrl: z.string().nullable(),
  adoptionFee: z.number().nullable(),
  rescuedAt: z.string().nullable(),
  seoTitle: z.string().nullable(),
  seoDescription: z.string().nullable(),
  seoImageId: idSchema.nullable(),
  photos: z.array(z.object({ id: idSchema, url: z.string(), alt: z.string() })),
  updatedAt: z.string().nullable(),
})

const plain = (doc: Pet['description']) => (doc ? richTextToPlain(doc) : null)

/** A pet as an assistant sees it: every field the form edits, except the contact number. */
function toOutput(pet: Pet): z.input<typeof petOutput> {
  return {
    id: pet.id,
    name: pet.name,
    slug: pet.slug,
    status: pet.status,
    species: pet.species,
    draft: pet.draft,
    unlisted: pet.unlisted,
    featured: pet.featured,
    urgent: pet.urgent,
    sex: pet.sex,
    size: pet.size,
    breed: pet.breed,
    ageGroup: pet.ageGroup,
    ageDescription: pet.ageDescription,
    birthDate: pet.birthDate,
    color: pet.color,
    city: pet.city,
    state: pet.state,
    country: pet.country,
    location: pet.location,
    vaccinated: pet.vaccinated,
    neutered: pet.neutered,
    microchipped: pet.microchipped,
    houseTrained: pet.houseTrained,
    specialNeeds: pet.specialNeeds,
    temperament: pet.temperament,
    goodWith: pet.goodWith,
    healthNotes: plain(pet.healthNotes),
    personalityNotes: plain(pet.personalityNotes),
    description: plain(pet.description),
    videoUrl: pet.videoUrl,
    adoptionFee: pet.adoptionFee,
    rescuedAt: pet.rescuedAt,
    seoTitle: pet.seo.title,
    seoDescription: pet.seo.description,
    seoImageId: pet.seo.image?.id ?? null,
    photos: pet.photos.map((photo) => ({ id: photo.id, url: photo.url, alt: photo.alt })),
    updatedAt: instant(pet.updatedAt),
  }
}

const GROUP = 'Pets'

export const listPets = defineTool({
  name: 'site_list_pets',
  title: 'List pets',
  group: GROUP,
  area: 'pets',
  kind: 'read',
  description: 'Lists the site\'s pets, drafts and link-only pets included, newest first, with a search and filters. Use site_get_pet for everything about one.',
  input: z.strictObject({
    search: z.string().max(100).optional().describe('Matches the name, breed and place.'),
    status: oneOf(STATUSES).optional(),
    species: z.string().max(SPECIES_MAX_LENGTH).optional(),
    page: pageNumber.optional(),
    limit: pageSize.optional().describe('Pets per page, up to 50 (default 20).'),
  }),
  output: z.object({
    pets: z.array(
      z.object({ id: idSchema, name: z.string(), slug: z.string(), status: z.string(), species: z.string(), draft: z.boolean(), unlisted: z.boolean(), updatedAt: z.string().nullable() }),
    ),
    total: z.number().int(),
    page: z.number().int(),
    pages: z.number().int(),
  }),
  async run(input) {
    const list = await queryPets({ ...input, limit: input.limit ?? 20, includeUnlisted: true, includeDrafts: true })
    return {
      pets: list.docs.map((pet) => ({ id: pet.id, name: pet.name, slug: pet.slug, status: pet.status, species: pet.species, draft: pet.draft, unlisted: pet.unlisted, updatedAt: instant(pet.updatedAt) })),
      total: list.totalDocs,
      page: list.page,
      pages: list.totalPages,
    }
  },
})

export const getPet = defineTool({
  name: 'site_get_pet',
  title: 'Get a pet',
  group: GROUP,
  area: 'pets',
  kind: 'read',
  description: 'Returns every field of one pet that the pet form edits, except the contact number. Text fields come back as plain text.',
  input: z.strictObject({ id: idSchema }),
  output: petOutput,
  async run(input) {
    const pet = await getPetById(input.id)
    if (!pet) throw new UserError('Pet not found.')
    return toOutput(pet)
  },
})

export const createPetDraft = defineTool({
  name: 'site_create_pet_draft',
  title: 'Create a draft pet',
  group: GROUP,
  area: 'pets',
  kind: 'draft',
  description:
    'Creates a new pet as a DRAFT: hidden from visitors until a person publishes it. It needs a name and at least one photo already in the media library. ' +
    'It cannot set the status, the adoption date, featured, link-only, urgent or the contact number: a person does that when publishing.',
  input: z.strictObject({ name: z.string().min(1).max(60), ...settable, photoIds: settable.photoIds }).partial({
    species: true, breed: true, sex: true, size: true, ageGroup: true, birthDate: true, ageValue: true, ageUnit: true, color: true, city: true, state: true, country: true,
    vaccinated: true, neutered: true, microchipped: true, houseTrained: true, specialNeeds: true, temperament: true, goodWith: true, healthNotes: true, personalityNotes: true,
    description: true, videoUrl: true, adoptionFee: true, rescuedAt: true, seoTitle: true, seoDescription: true, seoImageId: true,
  }),
  output: z.object({ id: idSchema, slug: z.string(), draft: z.boolean() }),
  async run(input, ctx) {
    const saved = await savePet(null, input, { draft: true })
    const after = await getPetById(saved.id)
    await recordActivity({
      actor: ctx.user,
      action: 'pet.create',
      area: 'pets',
      summary: `Added the pet ${quoted(after?.name)}`,
      subject: { id: saved.id, label: after?.name },
      fields: changedFields(null, after),
    })
    return { id: saved.id, slug: saved.slug, draft: true }
  },
})

export const updatePetDraft = defineTool({
  name: 'site_update_pet_draft',
  title: 'Change a draft pet',
  group: GROUP,
  area: 'pets',
  kind: 'draft',
  description:
    'Changes the fields you send on a pet that is still a DRAFT; the other fields stay as they are. A pet that is live (or became live while you worked) is refused: only a person changes a live pet.',
  input: z.strictObject({ id: idSchema, name: z.string().min(1).max(60).optional(), ...Object.fromEntries(Object.entries(settable).map(([key, schema]) => [key, schema.optional()])) } as {
    id: typeof idSchema
    name: z.ZodOptional<z.ZodString>
  } & { [K in keyof typeof settable]: z.ZodOptional<(typeof settable)[K]> }),
  output: z.object({ id: idSchema, slug: z.string(), draft: z.boolean() }),
  async run(input, ctx) {
    const { id, ...changes } = input
    const before = await getPetById(id)
    if (!before) throw new UserError('Pet not found.')
    if (!before.draft) throw new UserError('This pet is live. Only draft pets can be changed this way.')
    // The database decides again: a pet published between the read above and the write is refused there.
    const saved = await savePet(id, changes, { onlyDraft: true })
    const after = await getPetById(id)
    await recordActivity({
      actor: ctx.user,
      action: 'pet.update',
      area: 'pets',
      summary: `Updated the pet ${quoted(after?.name)}`,
      subject: { id, label: after?.name },
      fields: changedFields(before, after),
    })
    return { id, slug: saved.slug, draft: true }
  },
})
