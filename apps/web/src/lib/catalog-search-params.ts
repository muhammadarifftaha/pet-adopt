import { createLoader, createSerializer, parseAsInteger, parseAsString, type inferParserType } from 'nuqs/server'

import { CATALOG_DEFAULT_STATUS } from './catalog-filters'

// The public catalogue's filters as they appear in the address
// (/pets?species=cat&ageGroup=&sex=&size=&status=&location=&page=2), for nuqs. `nuqs/server` has no
// React in it, so the server (the Pet catalogue block, the /api/catalog route's caller) and the
// browser (src/components/site/PetCatalogClient.tsx) read the address the same way.
//
// These parsers only say which words are in the address. What a value MEANS (which species exist,
// which sizes are real, how far a page number may go) is decided in one place, queryCatalog in
// src/lib/queries.ts: the browser sends the words on and shows what comes back.
//
// The address format is the one the plain form has always written, and links made before stay good:
//   - a filter that is absent or empty is not applied;
//   - status is different: absent means available pets, present but empty (`status=`) means "Any".
//     That is why it is a plain string with no default: null and '' are two answers;
//   - page 1 is never written.
export const catalogSearchParsers = {
  species: parseAsString,
  ageGroup: parseAsString,
  sex: parseAsString,
  size: parseAsString,
  status: parseAsString,
  location: parseAsString,
  page: parseAsInteger.withDefault(1),
}

export type CatalogSearch = inferParserType<typeof catalogSearchParsers>

/** Reads the filters from a query string (a URLSearchParams, or the object Next hands a page). */
export const loadCatalogSearchParams = createLoader(catalogSearchParsers)

const serialize = createSerializer(catalogSearchParsers)

/** The route that answers one page of the catalogue as JSON (src/app/api/catalog/route.ts). */
export const CATALOG_API_PATH = '/api/catalog'

/**
 * One spelling per search: the query string ('' or '?species=cat&status=') that names a filter
 * combination and page, whatever order or extras the address had. It is the browser cache's key and
 * the query sent to the catalogue route. Only spellings that are the same by the address format
 * are folded together (an empty filter is an absent one, `status=available` is no status at all,
 * page 1 or below is no page); a value itself is never judged here.
 */
export function catalogQuery(search: Partial<CatalogSearch>): string {
  const word = (value: string | null | undefined) => value || null
  return serialize('', {
    species: word(search.species),
    ageGroup: word(search.ageGroup),
    sex: word(search.sex),
    size: word(search.size),
    // '' ("Any") is kept: it is not the same as no status.
    status: search.status === CATALOG_DEFAULT_STATUS ? null : (search.status ?? null),
    location: word(search.location),
    page: search.page && search.page > 1 ? search.page : null,
  })
}

/** The same search on page 1: two keys with the same answer here differ only by their page. */
export function catalogFiltersQuery(search: Partial<CatalogSearch>): string {
  return catalogQuery({ ...search, page: 1 })
}

/** Every catalogue entry in the browser's cache starts with this. */
export const CATALOG_CACHE_KEY = 'catalog'

/**
 * The browser cache's key for one search (a `catalogQuery`) at one catalogue version: one entry per
 * filter combination and page, and none carried over once a save has changed the version.
 */
export const catalogCacheKey = (query: string, version = '') => [CATALOG_CACHE_KEY, query, version] as const

/**
 * The address the browser fetches one search from: the route, the search, and the catalogue version
 * as `v` (CatalogData.version). The version only names the data; the route ignores it. A CDN keeps
 * one copy per address, so a save, which changes the version, leaves every older copy unused.
 */
export function catalogFetchPath(query: string, version: string): string {
  if (!version) return `${CATALOG_API_PATH}${query}`
  return `${CATALOG_API_PATH}${query}${query ? '&' : '?'}v=${encodeURIComponent(version)}`
}
