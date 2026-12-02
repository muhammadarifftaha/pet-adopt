import { catalogQuery, loadCatalogSearchParams } from '@/lib/catalog-search-params'
import { getPetSpotlight, getSettings, queryCatalog, queryPetCards, queryPetProfiles, similarPets, type CatalogParams, type PetPageData } from '@/lib/queries'
import type { SiteSetting } from '@/server/types'

import { fetchPluginBlockData } from './plugin-block-data'
import type { LiveCatalogComponent, PuckSiteMetadata } from './types'

export function toSiteMeta(settings: SiteSetting): PuckSiteMetadata['site'] {
  return {
    siteName: settings.siteName,
    whatsappNumber: settings.whatsappNumber,
    whatsappMessage: settings.whatsappMessage,
    address: settings.address,
    openingHours: settings.openingHours,
    socials: (settings.socials ?? []).map((s) => ({ platform: s.platform, url: s.url })),
  }
}

/**
 * Server-side metadata for Puck: site settings plus the pet and plugin block reads. Every closure
 * calls a cached read (src/lib/queries.ts, plugin-block-data.ts), so whatever a block fetches is
 * cached and tagged too: the pet and page routes must read nothing uncached.
 */
export async function buildSiteMetadata(searchParams?: CatalogParams, pet?: PetPageData | null, LiveCatalog?: LiveCatalogComponent): Promise<PuckSiteMetadata> {
  const settings = await getSettings()
  return {
    site: toSiteMeta(settings),
    fetchPets: (filters) => queryPetCards(filters),
    fetchPet: (id) => getPetSpotlight(id),
    fetchPetProfiles: (filters) => queryPetProfiles(filters),
    fetchCatalog: (params) => queryCatalog(params),
    fetchPluginBlock: (name, props) => fetchPluginBlockData(name, props),
    searchParams,
    // Only the Pets page hands over its query string and the browser's catalogue; the page builder's
    // preview and every other page do not, and their catalogues stay plain forms and links.
    liveCatalog: searchParams && LiveCatalog ? { query: catalogQuery(loadCatalogSearchParams(searchParams)), Catalog: LiveCatalog } : undefined,
    pet,
    fetchSimilarPets: (current, limit) => similarPets(current, limit),
  }
}
