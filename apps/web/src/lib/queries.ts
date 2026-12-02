// What the public pages read. Thin wrappers over src/server (the data layer) that keep the
// names the pages already use, add the "no database during `next build`" fallback, make sure a
// visitor can never ask for unlisted pets, and cache what they return.
//
// Caching (Cache Components): every read a public page can reach is a 'use cache' function, tagged
// with what it shows (src/lib/cache.ts TAGS) and kept a minute (publicLife). Every save expires the
// tags it touches at once (safeRevalidate in the data layer), so a page shows a change on the next
// request; the minute is the backstop for changes made where no tag can be expired (a script, another
// server instance, a restart) and for pets' ages, which move with the calendar.
//
// Rules that keep this working:
// - Cached arguments are primitives in a fixed order. Filter objects become one canonical key first
//   ({ a, b } and { b, a }, or a key set to undefined, would each be another entry).
// - What a cached function returns is plain data (Dates, objects, arrays): no class instances.
// - No permission check here: a cached body does not run on a hit. Actions and pages check first.
// - Errors are classified inside (`safely`): an error leaving a cached function loses its class and
//   message in production.
// - The data layer itself stays uncached: it also runs under tsx, in instrumentation.ts and in actions.
import type { Metadata } from 'next'
import { unstable_rethrow } from 'next/navigation'

import {
  AGE_GROUPS,
  GOOD_WITH,
  isPetStatus,
  labelFor,
  normalizeSpecies,
  PetStatus,
  SEXES,
  SIZES,
  SPECIES,
  STATUSES,
  TEMPERAMENTS,
  type Option,
} from '@/lib/options'
import type { TimelineEntry } from '@/lib/pet-timeline'
import { richTextToPlain, type RichTextDoc } from '@/lib/rich-text'
import { SLUG_PATTERN } from '@/lib/slugify'
import { getPublishedPage as loadPublishedPage } from '@/server/pages'
import { getPrivacyPolicy as loadPrivacyPolicy, type PrivacyPolicy } from '@/server/privacy'
import { listTimeline } from '@/server/pet-timeline'
import * as pets from '@/server/pets'
import { describeError } from '@/server/result'
import type { PetFilters } from '@/server/pets'
import { displayLocation } from '@/server/places'
import { DEFAULT_SETTINGS, getSettings as loadSettings } from '@/server/settings'
import { anyPublicPageSlug, anyPublicPetSlug, sitemapEntries } from '@/server/sitemap'

import { fallbackLife, publicLife, sitemapLife, tag, TAGS } from './cache'
import { siteCountryCode } from './places'
import type { MediaItem, Page, Pet, PetPage, PetSummary, SiteSetting } from '@/server/types'

export type { PetFilters }
export { DEFAULT_SETTINGS }

export const PAGE_SIZE = pets.DEFAULT_PAGE_SIZE

// During `next build` the database may not exist yet (CI, Docker image builds).
// Fall back to empty content there; at runtime real errors still surface.
const isBuildPhase = () => process.env.NEXT_PHASE === 'phase-production-build'

/**
 * "There is no database to read from yet": unreachable server, missing file, missing table or
 * database. Anything else (a bug in a query, a wrong column) is a real failure and must not be
 * hidden behind an empty site.
 */
function isDatabaseMissing(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const { code, message, cause } = current as { code?: unknown; message?: unknown; cause?: unknown }
    if (typeof code === 'string' && ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'SQLITE_CANTOPEN', '42P01', '3D000'].includes(code)) return true
    // A missing file or data/ folder (a fresh clone: the app creates them on start, the build must
    // not) is SQLITE_CANTOPEN from client.ts; libSQL reports others as a plain Error with no code.
    if (typeof message === 'string' && /no such table|unable to open (database|connection to local database)|timeout exceeded when trying to connect/i.test(message)) return true
    current = cause
  }
  return false
}

/**
 * Runs a read and sets the lifetime of the cache entry it fills: `life` for real data, a
 * one-second refresh for the build's empty fallback (the page is rebuilt on the first request after
 * the server starts, instead of keeping the fallback for a minute). It must run INSIDE the cached
 * function: an error thrown out of one fails the build even when the caller catches it.
 * `life: null` is for the uncached reads (generateStaticParams), which set no lifetime.
 */
async function safely<T>(fn: () => Promise<T>, fallback: T, life: (() => void) | null = publicLife): Promise<T> {
  try {
    const value = await fn()
    life?.()
    return value
  } catch (error) {
    // Next's own signals (a prerender being cut short, say) go on untouched.
    unstable_rethrow(error)
    if (isBuildPhase() && isDatabaseMissing(error)) {
      // Say so: a build that silently bakes in an empty site is hard to diagnose.
      console.warn(`Building without a usable database, using empty content: ${describeError(error)}`)
      if (life) fallbackLife()
      return fallback
    }
    // A real failure. Rethrown as its one-line description: Next logs an error that leaves a cached
    // function as it is (even when the caller catches it), and a failed query's full message
    // carries its bound values. It would lose its class on the way out anyway.
    throw new Error(describeError(error))
  }
}

/**
 * Whether an address from a visitor's URL could be a pet's or a page's. Checked before the cached
 * reads, so an address that can never exist (any length, any characters) answers "not found" without
 * filling the cache: every distinct argument would otherwise be its own entry for a minute.
 */
function isSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && slug.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(slug)
}

/** Longer than any address the admin makes (they come from names), short enough to bound the cache key. */
const MAX_SLUG_LENGTH = 200

/**
 * The public pet filters as one cache argument: every key in a fixed order, no undefined, never the
 * admin-only ones. Visitors never get unlisted pets or the admin search, whatever a caller passes.
 */
function filterKey(f: PetFilters): string {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const whole = (value: unknown) => {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN
    return Number.isFinite(n) ? n : null
  }
  const key: FilterKey = [
    text(f.species),
    text(f.status),
    text(f.sex),
    text(f.ageGroup),
    text(f.size),
    text(f.location),
    text(f.city),
    text(f.state),
    Boolean(f.featuredOnly),
    whole(f.page),
    whole(f.limit),
  ]
  return JSON.stringify(key)
}

type FilterKey = [
  species: string,
  status: string,
  sex: string,
  ageGroup: string,
  size: string,
  location: string,
  city: string,
  state: string,
  featuredOnly: boolean,
  page: number | null,
  limit: number | null,
]

/** The filters back from filterKey, as the data layer reads them (blank is the same as missing there). */
function filtersOf(key: string): PetFilters {
  const [species, status, sex, ageGroup, size, location, city, state, featuredOnly, page, limit] = JSON.parse(key) as FilterKey
  const given = (value: string) => value || undefined
  return {
    species: given(species),
    status: given(status) as PetStatus | undefined,
    sex: given(sex),
    ageGroup: given(ageGroup),
    size: given(size),
    location: given(location),
    city: given(city),
    state: given(state),
    featuredOnly: featuredOnly || undefined,
    page: page ?? undefined,
    limit: limit ?? undefined,
  }
}

/** The site settings (layouts, page metadata, the blocks' site details). Cached; one read serves every caller. */
export async function getSettings(): Promise<SiteSetting> {
  'use cache'
  tag(TAGS.settings)
  return safely(loadSettings, DEFAULT_SETTINGS)
}

/** The live privacy policy page (footer and forms link to it), or null. */
export async function getPrivacyPolicy(): Promise<PrivacyPolicy | null> {
  'use cache'
  // The settings name the page; the page decides whether it is live and what it is called.
  tag(TAGS.settings, TAGS.pages)
  return safely(loadPrivacyPolicy, null)
}

/** Plain, serialisable shape used by pet cards (safe to send through server actions). */
export type PetCardData = {
  id: number
  slug: string
  name: string
  species: string
  status: PetStatus
  sex?: string | null
  ageDescription?: string | null
  location?: string | null
  image: { url: string; alt: string } | null
}

/**
 * The browser tab and home-screen icon from Settings > Brand, for a layout's metadata. Every upload
 * gets a new random file name, so a changed icon is a new URL and browsers cannot keep the old one.
 * Without one, Next serves no icon and browsers show their default.
 */
export function siteIcons(settings: SiteSetting): Metadata['icons'] {
  const icon = settings.favicon
  if (!icon?.url) return undefined
  return { icon: [{ url: icon.url, type: icon.mimeType }], apple: [{ url: icon.url }] }
}

export function mediaOf(value: MediaItem | null | undefined): { url: string; alt: string } | null {
  if (!value?.url) return null
  return { url: value.url, alt: value.alt || '' }
}

/** The pet fields a card needs. */
export type PetCardSource = Pick<
  PetSummary,
  'id' | 'slug' | 'name' | 'species' | 'status' | 'sex' | 'ageDescription' | 'location' | 'photos'
>

export function toPetCard(pet: PetCardSource): PetCardData {
  return {
    id: pet.id,
    slug: pet.slug || String(pet.id),
    name: pet.name,
    species: pet.species,
    status: pet.status,
    sex: pet.sex,
    ageDescription: pet.ageDescription,
    location: pet.location,
    image: mediaOf(pet.photos[0]),
  }
}

const EMPTY_PAGE: PetPage = {
  docs: [],
  totalDocs: 0,
  totalPages: 1,
  page: 1,
  limit: PAGE_SIZE,
  hasNextPage: false,
  hasPrevPage: false,
}

export async function queryPets(filters: PetFilters = {}): Promise<PetPage> {
  return petPageFor(filterKey(filters))
}

async function petPageFor(key: string): Promise<PetPage> {
  'use cache'
  tag(TAGS.pets)
  return safely(() => pets.queryPets(filtersOf(key)), EMPTY_PAGE)
}

/**
 * A pet for the Pet spotlight and the profile layouts: the card fields, a short plain excerpt of the
 * description (`story`), and the profile details, with option values already turned into labels.
 */
export type PetSpotlightData = PetCardData & {
  story: string
  sexLabel: string | null
  speciesLabel: string
  breed: string | null
  color: string | null
  neutered: boolean
  /** Health checks that are done, as labels ("Vaccinated", "Microchipped"...). */
  healthChecks: string[]
  temperament: string[]
  goodWith: string[]
  description: RichTextDoc | null
  healthNotes: RichTextDoc | null
  personalityNotes: RichTextDoc | null
}

const STORY_CHARS = 280

function toSpotlight(pet: Pet): PetSpotlightData {
  const text = pet.description ? richTextToPlain(pet.description).replace(/\s+/g, ' ').trim() : ''
  const story = text.length > STORY_CHARS ? `${text.slice(0, STORY_CHARS - 1).trimEnd()}…` : text
  return {
    ...toPetCard(pet),
    story,
    sexLabel: pet.sex && pet.sex !== 'unknown' ? labelFor(SEXES, pet.sex) : null,
    speciesLabel: labelFor(SPECIES, pet.species),
    breed: pet.breed,
    color: pet.color,
    neutered: pet.neutered,
    healthChecks: [
      pet.vaccinated && 'Vaccinated',
      pet.microchipped && 'Microchipped',
      pet.houseTrained && 'House trained',
      pet.specialNeeds && 'Has special needs',
    ].filter((label): label is string => Boolean(label)),
    temperament: pet.temperament.map((value) => labelFor(TEMPERAMENTS, value)),
    goodWith: pet.goodWith.map((value) => labelFor(GOOD_WITH, value)),
    description: pet.description,
    healthNotes: pet.healthNotes,
    personalityNotes: pet.personalityNotes,
  }
}

const visible = (pet: Pet | null): pet is Pet => Boolean(pet && !pet.unlisted && !pet.draft && pet.status !== 'adopted')

/** One pet for the Pet spotlight, or null when visitors should not see it (unlisted, draft or adopted). */
export async function getPetSpotlight(id: number): Promise<PetSpotlightData | null> {
  'use cache'
  tag(TAGS.pet(id))
  return safely(async () => {
    const pet = await pets.getPetById(id)
    return visible(pet) ? toSpotlight(pet) : null
  }, null)
}

/** Full profiles for the Pet grid's profile layout (at most 12: each is a full pet). */
export async function queryPetProfiles(filters: PetFilters = {}): Promise<PetSpotlightData[]> {
  return petProfilesFor(filterKey({ ...filters, limit: Math.min(Number(filters.limit) || 6, 12) }))
}

async function petProfilesFor(key: string): Promise<PetSpotlightData[]> {
  'use cache'
  tag(TAGS.pets)
  return safely(async () => {
    const list = await pets.queryPetList(filtersOf(key))
    const full = await Promise.all(list.map((summary) => pets.getPetById(summary.id)))
    return full.filter(visible).map(toSpotlight)
  }, [] as PetSpotlightData[])
}

/**
 * Everything a pet's page shows (the Pet page template's blocks read it, src/puck/pet-page-config.tsx):
 * the profile, every photo, and labels for the facts.
 */
export type PetPageData = PetSpotlightData & {
  statusLabel: string
  photos: Array<{ url: string; alt: string }>
  sizeLabel: string | null
  ageLabel: string | null
  location: string | null
  state: string | null
  unlisted: boolean
  /** The pet's timeline, newest first (the Pet timeline block may draw it either way). */
  timeline: TimelineEntry[]
}

// Called inside the cached getPetPage / getPetPagePreview. getSettings is cached itself (React's
// cache() does not reach into a cached scope), so this does not read the settings again.
async function toPetPage(pet: Pet): Promise<PetPageData> {
  // The country is named only for a pet outside the site's own country (see displayLocation).
  const [location, timeline] = await Promise.all([displayLocation(pet, siteCountryCode(await getSettings())), listTimeline(pet.id)])
  return {
    ...toSpotlight(pet),
    statusLabel: labelFor(STATUSES, pet.status),
    photos: pet.photos.map(mediaOf).filter((m): m is { url: string; alt: string } => Boolean(m)),
    sizeLabel: pet.size ? labelFor(SIZES, pet.size) : null,
    ageLabel: pet.ageDescription || (pet.ageGroup ? labelFor(AGE_GROUPS, pet.ageGroup) : null),
    location,
    state: pet.state,
    unlisted: pet.unlisted,
    // Visitors' pages need what is drawn, not who posted each update.
    timeline: timeline.map((entry) => ({ ...entry, createdByName: null })),
  }
}

/**
 * A pet's page by its address: unlisted pets open by link (the page sets noindex), adopted ones
 * too (their page says so). Null when there is no such pet, or it is still a draft.
 */
export async function getPetPage(slug: string): Promise<PetPageData | null> {
  return isSlug(slug) ? petPageBySlug(slug) : null
}

async function petPageBySlug(slug: string): Promise<PetPageData | null> {
  'use cache'
  return safely(async () => {
    const pet = await pets.getPetBySlug(slug)
    // Not found: a pet saved later under this address must be seen, so any pet change expires it.
    // A draft is not found either, until a person publishes it (which expires this pet's tag).
    if (!pet || pet.draft) {
      tag(TAGS.pets)
      return null
    }
    tag(TAGS.pet(pet.id), TAGS.settings)
    return toPetPage(pet)
  }, null)
}

/** Any pet by id, for previewing the Pet page template in the editor. */
export async function getPetPagePreview(id: number): Promise<PetPageData | null> {
  'use cache'
  tag(TAGS.pet(id), TAGS.settings)
  return safely(async () => {
    const pet = await pets.getPetById(id)
    return pet ? await toPetPage(pet) : null
  }, null)
}

/** "More pets like this" for one pet (the ranking is pets.rankSimilarPets). */
export async function similarPets(pet: { id: number; species: string; state: string | null }, limit: number): Promise<PetCardData[]> {
  return similarPetCards(pet.id, pet.species, pet.state ?? null, Number.isFinite(limit) ? limit : 3)
}

async function similarPetCards(id: number, species: string, state: string | null, limit: number): Promise<PetCardData[]> {
  'use cache'
  tag(TAGS.pets)
  return safely(async () => (await pets.rankSimilarPets({ id, species, state }, limit)).map(toPetCard), [] as PetCardData[])
}

/** The query string of a catalogue page, as Next gives it. */
export type CatalogParams = Record<string, string | string[] | undefined>

/** One page of the pet catalogue (the Pet catalogue block), with the filters it was asked for. */
export type CatalogData = {
  pets: PetCardData[]
  page: number
  totalPages: number
  hasPrevPage: boolean
  hasNextPage: boolean
  filters: { species: string; sex: string; ageGroup: string; size: string; status: string; location: string }
  /** Species to offer in the filter: those of visible pets, plus the chosen one. */
  speciesOptions: Option[]
  /**
   * Changes whenever a pet is written (pets.petsVersion). The browser sends it back as `?v=` on every
   * catalogue request, so a CDN's copy from before a save is never used. Blank when it is unknown.
   */
  version?: string
}

const firstParam = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)
const oneOfOptions = (value: string | undefined, options: readonly { value: string }[]) =>
  value && options.some((o) => o.value === value) ? value : ''

/**
 * The catalogue for a query string: filters parsed and checked (unknown values are ignored), then
 * one page of visible pets. No status in the URL means "available"; an empty status means "any".
 * Parsed here, outside the cache, so tracking parameters and key order never make a new entry.
 */
export async function queryCatalog(params: CatalogParams = {}): Promise<CatalogData> {
  // Species is free text (owners can add their own), so there is no fixed list to check against.
  const species = normalizeSpecies(firstParam(params.species))
  const sex = oneOfOptions(firstParam(params.sex), SEXES)
  const ageGroup = oneOfOptions(firstParam(params.ageGroup), AGE_GROUPS)
  const size = oneOfOptions(firstParam(params.size), SIZES)
  // Control characters are dropped here too, so the filter shown back in the Location box is clean.
  const location = (firstParam(params.location) ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 80)
  const rawStatus = firstParam(params.status)
  const status = rawStatus === undefined ? PetStatus.Available : oneOfOptions(rawStatus, STATUSES)
  const page = Math.min(Math.max(1, Number.parseInt(firstParam(params.page) ?? '1', 10) || 1), 10_000)
  const [catalog, version] = await Promise.all([catalogPage(species, sex, ageGroup, size, status, location, page), catalogVersion()])
  return { ...catalog, version }
}

/** pets.petsVersion, cached with the catalogue and refreshed by the same saves (tag `pets`). */
async function catalogVersion(): Promise<string> {
  'use cache'
  tag(TAGS.pets)
  return safely(() => pets.petsVersion(), '')
}

async function catalogPage(species: string, sex: string, ageGroup: string, size: string, status: string, location: string, page: number): Promise<CatalogData> {
  'use cache'
  tag(TAGS.pets)
  const filters: PetFilters = { species, sex, ageGroup, size, status: isPetStatus(status) ? status : undefined, location, page, limit: PAGE_SIZE }
  const [result, speciesChoices] = await safely<[PetPage, Option[]]>(() => Promise.all([pets.queryPets(filters), pets.getSpeciesOptions()]), [EMPTY_PAGE, []])
  // Keep the chosen species selectable even when no listed pet has it (a link to an empty species).
  const speciesOptions =
    !species || speciesChoices.some((o) => o.value === species) ? speciesChoices : [...speciesChoices, { label: labelFor(SPECIES, species), value: species }]
  return {
    pets: result.docs.map(toPetCard),
    page: result.page,
    totalPages: result.totalPages,
    hasPrevPage: result.hasPrevPage,
    hasNextPage: result.hasNextPage,
    filters: { species, sex, ageGroup, size, status, location },
    speciesOptions,
  }
}

/** Pet cards for page-builder grids. No paging, so it skips the extra COUNT query. */
export async function queryPetCards(filters: PetFilters = {}): Promise<PetCardData[]> {
  return petCardsFor(filterKey(filters))
}

async function petCardsFor(key: string): Promise<PetCardData[]> {
  'use cache'
  tag(TAGS.pets)
  return safely(async () => (await pets.queryPetList(filtersOf(key))).map(toPetCard), [] as PetCardData[])
}

/** Species of the pets visitors can see, for the catalog's filter. */
export async function getSpeciesOptions(): Promise<Option[]> {
  'use cache'
  tag(TAGS.pets)
  return safely(() => pets.getSpeciesOptions(), [] as Option[])
}

/** Distinct states and cities of listed pets, for filter dropdowns. */
export async function getLocationOptions(): Promise<{ states: string[]; cities: string[] }> {
  'use cache'
  tag(TAGS.pets)
  return safely(() => pets.getLocationOptions(), { states: [] as string[], cities: [] as string[] })
}

/** A pet by its address. Unlisted pets open too: the page is for people who have the link. A draft
 *  is not found: its name, text and photo must not reach a visitor even in the page's metadata. */
export async function getPetBySlug(slug: string): Promise<Pet | null> {
  return isSlug(slug) ? petBySlug(slug) : null
}

async function petBySlug(slug: string): Promise<Pet | null> {
  'use cache'
  return safely(async () => {
    const pet = await pets.getPetBySlug(slug)
    // As getPetPage: a miss is expired by any pet change, a pet by changes to it. A draft is a miss
    // until a person publishes it, which expires this pet's tag too.
    tag(pet ? TAGS.pet(pet.id) : TAGS.pets)
    return pet && !pet.draft ? pet : null
  }, null)
}

/**
 * What visitors see of a published page: its live address, title, search settings and layout.
 * Never the draft (layout or settings): those stay out of the cache.
 */
export type PublishedPage = Pick<Page, 'id' | 'title' | 'slug' | 'seo'> & { puckData: unknown }

/** Published version of a builder page, or null. */
export async function getPublishedPage(slug: string): Promise<PublishedPage | null> {
  return isSlug(slug) ? publishedPageBySlug(slug) : null
}

async function publishedPageBySlug(slug: string): Promise<PublishedPage | null> {
  'use cache'
  tag(TAGS.page(slug), TAGS.pages)
  return safely(async () => {
    const page = await loadPublishedPage(slug)
    return page && { id: page.id, title: page.title, slug: page.slug, seo: page.seo, puckData: page.puckData }
  }, null)
}

/** The entries of /sitemap.xml (src/server/sitemap.ts). Refreshed every 10 minutes, or when a pet or page changes. */
export async function getSitemapEntries(): Promise<Awaited<ReturnType<typeof sitemapEntries>>> {
  'use cache'
  tag(TAGS.pets, TAGS.pages)
  return safely(sitemapEntries, [], sitemapLife)
}

/**
 * One listed pet's address, or null (none yet, or no database during the build). Uncached: for the
 * pet page's generateStaticParams, so the build renders one real pet page and checks it.
 */
export async function onePetSlug(): Promise<string | null> {
  return safely(anyPublicPetSlug, null, null)
}

/** One live page of the owners' own (not the homepage, the Pets page or the Pet page template), or null. Uncached, as onePetSlug. */
export async function oneBuilderPageSlug(): Promise<string | null> {
  return safely(anyPublicPageSlug, null, null)
}
