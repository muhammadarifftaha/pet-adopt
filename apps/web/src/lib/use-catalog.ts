'use client'

import { useSearchParams } from 'next/navigation'
import useSWR, { unstable_serialize, useSWRConfig } from 'swr'

import { catalogCacheKey, catalogFetchPath, catalogQuery, loadCatalogSearchParams } from './catalog-search-params'
import type { CatalogData } from './queries'

/** What the server drew the page with: the search it was asked for, and that search's answer. */
export type CatalogSeed = {
  /** `catalogQuery` of the address the server rendered. */
  seedQuery: string
  seed: CatalogData
}

/** One page of the catalogue from the public route. The server decides what every value means. */
async function fetchCatalog(query: string, version: string): Promise<CatalogData> {
  const response = await fetch(catalogFetchPath(query, version), { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`The catalogue answered ${response.status}`)
  const data = (await response.json()) as CatalogData | null
  if (!data || !Array.isArray(data.pets) || !data.filters) throw new Error('The catalogue answered with something else')
  return data
}

/**
 * The public catalogue for the address as it is now, fetched and cached with SWR (as the admin's pet
 * list is, see src/lib/admin/use-pet-list.ts). PetCatalogClient writes the filters to the address;
 * this reads the committed address, so typing in Location fetches once the wait is over, not on
 * every key.
 *
 * A search already in the cache shows at once and is refreshed in place; one that is not has no
 * `data` until its answer arrives.
 */
export function useCatalog({ seedQuery, seed }: CatalogSeed) {
  const search = loadCatalogSearchParams(useSearchParams())
  const query = catalogQuery(search)
  // The server's list is only right for the address it was drawn for, so it only seeds that key.
  const seeded = query === seedQuery

  // A search made earlier on this visit may still be in the browser's cache, and SWR shows a cache
  // entry in place of the server's list. That entry can be older than the page that has just
  // arrived, so it must be refreshed like any other.
  const { cache } = useSWRConfig()
  // The version the page was drawn with: every search on this visit asks for that version, so a CDN
  // never answers with a copy from before the latest save (see catalogFetchPath).
  const version = seed.version ?? ''
  const key = catalogCacheKey(query, version)
  const cached = cache.get(unstable_serialize(key))?.data !== undefined

  const result = useSWR(key, ([, wanted, at]) => fetchCatalog(wanted, at), {
    fallbackData: seeded ? seed : undefined,
    // The page has just come from the server with this very list: asking again on arrival would
    // double every visit's work. Only while the server's list is what is shown (nothing cached for
    // this search), and on the first mount only; coming back to this search later refreshes it
    // like any other.
    revalidateOnMount: seeded && !cached ? false : undefined,
  })

  return { search, query, ...result }
}
