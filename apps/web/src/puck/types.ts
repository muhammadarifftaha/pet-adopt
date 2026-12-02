import type { ComponentType } from 'react'

import type { SocialLink } from '@/components/site/SocialIcons'
import type { CatalogFilterChoices } from '@/lib/catalog-filters'
import type { CatalogData, CatalogParams, PetCardData, PetFilters, PetPageData, PetSpotlightData } from '@/lib/queries'

/** The browser's catalogue as the Pet catalogue block draws it (src/components/site/PetCatalogClient.tsx). */
export type LiveCatalogComponent = ComponentType<{
  /** `catalogQuery` of the address the server rendered, and that search's answer. */
  seedQuery: string
  seed: CatalogData
  showFilters?: boolean
  filters?: CatalogFilterChoices
  cardHeading?: 'h2' | 'h3'
}>

/** What the media picker stores in a block. */
/** `width` and `height` (the file's own size in pixels) are kept by picks made since the Image block
 *  arrived; older values have none, and blocks must draw without them. */
export type MediaValue = { id: number | string; url: string; alt: string; width?: number | null; height?: number | null } | null

/**
 * Passed to Puck as `metadata` in the editor and on the public site, so blocks can read
 * site-wide settings and fetch live pets without importing server-only code.
 */
export type PuckSiteMetadata = {
  site: {
    siteName: string
    whatsappNumber?: string | null
    whatsappMessage?: string | null
    address?: string | null
    openingHours?: string | null
    socials: SocialLink[]
  }
  fetchPets: (filters: PetFilters) => Promise<PetCardData[]>
  /** One pet for the Pet spotlight; null when it is unlisted, adopted or gone. */
  fetchPet: (id: number) => Promise<PetSpotlightData | null>
  /** Full profiles for the Pet grid's profile layout. */
  fetchPetProfiles: (filters: PetFilters) => Promise<PetSpotlightData[]>
  /** One page of the pet catalogue for a query string (the Pet catalogue block). */
  fetchCatalog: (params: CatalogParams) => Promise<CatalogData>
  /**
   * What a plugin's block shows (its loader's result, as plain JSON); null when the block has no
   * loader, it returned nothing, or it failed. `props` are the block's own options.
   */
  fetchPluginBlock?: (name: string, props: Record<string, unknown>) => Promise<unknown>
  /** The page's query string (filters, page number), on the live site only. */
  searchParams?: CatalogParams
  /**
   * Set only by the public Pets page (src/app/(frontend)/pets/page.tsx, through BuilderContent): the
   * Pet catalogue there is taken over by the browser, which keeps it in step with the address.
   * `query` names the search the server drew (`catalogQuery`); `Catalog` is the browser's catalogue
   * (PetCatalogClient), handed over by that page so that no other page, and not the page builder,
   * loads its script. Never set in the page builder or its preview, where the catalogue must not
   * write to the address or fetch.
   */
  liveCatalog?: { query: string; Catalog: LiveCatalogComponent }
  /**
   * The Pet page template only: the pet whose page is drawn (on the site, the one in the address; in
   * the editor, the "Preview with" pet). Null in the editor until a pet is picked.
   */
  pet?: PetPageData | null
  /** The Pet page template's "More pets like this" (the ranking is rankSimilarPets). */
  fetchSimilarPets?: (pet: { id: number; species: string; state: string | null }, limit: number) => Promise<PetCardData[]>
}
