'use server'

import type { Data } from '@puckeditor/core'

import { isPetStatus, normalizeSpecies } from '#core/lib/options'
import {
  getPetPagePreview,
  getPetSpotlight,
  queryCatalog,
  similarPets,
  queryPetCards,
  queryPetProfiles,
  type CatalogData,
  type PetCardData,
  type PetFilters,
  type PetPageData,
  type PetSpotlightData,
} from '#core/lib/queries'
import { recordedRecently, recordPageActivity } from '#core/server/activity'
import { publishPage, saveDraft } from '#core/server/pages'
import { assertId, run, toFailure, type ActionResult } from '#core/server/result'
import { requirePermission } from '#core/server/session'

// `version` is the page's `updatedAt` in milliseconds. The builder sends the last one it received
// and gets the new one back, so a save from a stale tab is refused instead of overwriting.
type Result = { ok: true; message: string; version: number } | { ok: false; message: string }

/** Autosaves write at most one activity entry per person and page in this time. */
const AUTOSAVE_LOG_MS = 15 * 60_000

async function persist(id: number, data: Data, publish: boolean, baseVersion?: number, autosave = false): Promise<Result> {
  try {
    const user = await requirePermission('pages:edit')
    const pageId = assertId(id)
    const base = typeof baseVersion === 'number' && Number.isFinite(baseVersion) ? baseVersion : undefined
    const { version } = publish ? await publishPage(pageId, data, base, user.id) : await saveDraft(pageId, data, base, user.id)
    if (publish) await recordPageActivity(user, pageId, 'page.publish', (title) => `Published the page ${title}`)
    // An autosave is logged like a draft, but at most every 15 minutes (it runs every few seconds of editing).
    else if (!autosave || !(await recordedRecently(user.id, 'page.draft', pageId, AUTOSAVE_LOG_MS)))
      await recordPageActivity(user, pageId, 'page.draft', (title) => `Saved a draft of the page ${title}`)
    return { ok: true, message: publish ? 'Published. The live page is updated.' : autosave ? 'Saved automatically.' : 'Draft saved.', version }
  } catch (error) {
    return { ok: false, message: toFailure(error).error }
  }
}

/**
 * Settles to whether a permission check passed. The builder's preview reads below need `pages:view`
 * like the builder itself, and give an empty preview instead of throwing inside Puck's resolvers.
 */
const passes = (check: Promise<unknown>) => check.then(() => true, () => false)

const EMPTY_CATALOG: CatalogData = {
  pets: [],
  page: 1,
  totalPages: 1,
  hasPrevPage: false,
  hasNextPage: false,
  filters: { species: '', sex: '', ageGroup: '', size: '', status: '', location: '' },
  speciesOptions: [],
}

/** The page builder's Save draft. Saving a draft never changes the live page. */
export async function saveDraftAction(id: number, data: Data, baseVersion?: number): Promise<Result> {
  return persist(id, data, false, baseVersion)
}

/** The page builder's autosave: a draft save, logged at most every 15 minutes per person and page. */
export async function autosaveDraftAction(id: number, data: Data, baseVersion?: number): Promise<Result> {
  return persist(id, data, false, baseVersion, true)
}

/** The page builder's Publish: saves `data` and makes it the live page. */
export async function publishAction(id: number, data: Data, baseVersion?: number): Promise<Result> {
  return persist(id, data, true, baseVersion)
}

/** One pet for the editor's Pet spotlight preview. Public data (hidden pets come back as null). */
export async function fetchPetSpotlightAction(id: number): Promise<PetSpotlightData | null> {
  if (!(await passes(requirePermission('pages:view')))) return null
  const petId = Number(id)
  if (!Number.isSafeInteger(petId) || petId < 1) return null
  return getPetSpotlight(petId)
}

/** The first page of the catalogue, for the editor's Pet catalogue preview (no filters). */
export async function fetchCatalogAction(): Promise<CatalogData> {
  if (!(await passes(requirePermission('pages:view')))) return EMPTY_CATALOG
  return queryCatalog({})
}

/** Full profiles for the editor's pet grid preview (profile layout). Same clamping as below. */
export async function fetchPetProfilesAction(filters: PetFilters): Promise<PetSpotlightData[]> {
  if (!(await passes(requirePermission('pages:view')))) return []
  const f = filters ?? {}
  return queryPetProfiles({
    species: normalizeSpecies(f.species) || undefined,
    status: isPetStatus(f.status) ? f.status : undefined,
    featuredOnly: Boolean(f.featuredOnly),
    limit: Math.min(Math.max(Number(f.limit) || 6, 1), 12),
  })
}

/** Live pets for the editor's pet grid preview. Public data, but inputs are clamped. */
export async function fetchPetsAction(filters: PetFilters): Promise<PetCardData[]> {
  if (!(await passes(requirePermission('pages:view')))) return []
  // A client can send anything, including nothing.
  const f = filters ?? {}
  return queryPetCards({
    species: normalizeSpecies(f.species) || undefined,
    status: isPetStatus(f.status) ? f.status : undefined,
    featuredOnly: Boolean(f.featuredOnly),
    limit: Math.min(Math.max(Number(f.limit) || 8, 1), 24),
  })
}

/**
 * The "Preview with" pet of the Pet page template. Any pet, hidden ones included (an adopted pet's
 * page is worth previewing), so it needs `pages:view` like the builder itself. Returns a result
 * instead of throwing (an ended session, for one), so the builder keeps the current pet and says why.
 */
export async function fetchPetPagePreviewAction(id: number): Promise<ActionResult<PetPageData | null>> {
  return run(async () => {
    await requirePermission('pages:view')
    const petId = Number(id)
    if (!Number.isSafeInteger(petId) || petId < 1) return null
    return getPetPagePreview(petId)
  })
}

/** "More pets like this" in the editor. Public data (available, listed pets); inputs are checked. */
export async function fetchSimilarPetsAction(pet: { id: number; species: string; state: string | null }, limit: number): Promise<PetCardData[]> {
  if (!(await passes(requirePermission('pages:view')))) return []
  const id = Number(pet?.id)
  if (!Number.isSafeInteger(id) || id < 1) return []
  const species = typeof pet.species === 'string' ? pet.species.slice(0, 100) : ''
  const state = typeof pet.state === 'string' ? pet.state.slice(0, 200) : null
  return similarPets({ id, species, state }, Math.min(Math.max(Number(limit) || 3, 1), 12))
}
