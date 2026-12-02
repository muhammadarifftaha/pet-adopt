'use client'

import { useSearchParams } from 'next/navigation'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { debounce, useQueryStates } from 'nuqs'
import React from 'react'
import { SWRConfig } from 'swr'

import { CATALOG_PATH, PetCatalog, type CatalogLive } from '@/components/site/PetCatalog'
import { CATALOG_DEFAULT_STATUS, CATALOG_FILTER_KEYS, type CatalogFilterChoices, type CatalogFilterKey } from '@/lib/catalog-filters'
import { catalogFiltersQuery, catalogSearchParsers, type CatalogSearch } from '@/lib/catalog-search-params'
import type { CatalogData } from '@/lib/queries'
import { useCatalog, type CatalogSeed } from '@/lib/use-catalog'

// The Pet catalogue on the Pets page, once the browser has JavaScript. The server has already drawn
// the complete, filtered list as a plain form and links (PetCatalog.tsx), and that keeps working
// with no script at all. From here on, like the admin's pet list:
//   - the address holds the filters (nuqs). A dropdown applies at once, Location a moment after
//     the last key, and each search is its own history entry, so Back steps through them;
//   - the list is fetched with SWR from /api/catalog and kept in memory, one entry per search, so
//     a search seen before shows at once (and is refreshed in place);
//   - the server's list seeds only the search it was drawn for.
// Nothing is filtered here: the words in the address are sent on and queryCatalog answers.
//
// The public layout has no nuqs adapter or SWR cache of its own, and other pages must not pay for
// them, so both are provided here, around the catalogue only.

/** How long after the last key in Location the address (and so the list) follows. */
const LOCATION_DEBOUNCE_MS = 300

// The cache: plain memory, for as long as the page's scripts live, so going to a pet and back still
// has the searches made before. Never shared on the server, where one module serves every visitor.
const browserCache = new Map()
const SWR_OPTIONS = {
  provider: () => (typeof window === 'undefined' ? new Map() : browserCache),
  // The list changes when the team saves a pet, not because a tab was looked at again.
  revalidateOnFocus: false,
  // A failed request shows a way to try again instead of repeating by itself.
  shouldRetryOnError: false,
}

type Props = CatalogSeed & {
  showFilters?: boolean
  filters?: CatalogFilterChoices
  cardHeading?: 'h2' | 'h3'
}

export function PetCatalogClient(props: Props) {
  return (
    <NuqsAdapter>
      <SWRConfig value={SWR_OPTIONS}>
        <LiveCatalog {...props} />
      </SWRConfig>
    </NuqsAdapter>
  )
}

/** The filters as the form shows them, from what the address says (before the server has checked them). */
const filtersOf = (search: CatalogSearch): CatalogData['filters'] => ({
  species: search.species ?? '',
  ageGroup: search.ageGroup ?? '',
  sex: search.sex ?? '',
  size: search.size ?? '',
  // No status in the address is the usual one; an empty one is "Any".
  status: search.status ?? CATALOG_DEFAULT_STATUS,
  location: search.location ?? '',
})

/** What a screen reader hears after the list changed. */
function resultMessage(catalog: CatalogData): string {
  const count = catalog.pets.length
  if (count === 0) return 'No pets match these filters.'
  const pets = count === 1 ? '1 pet' : `${count} pets`
  return catalog.totalPages > 1 ? `Page ${catalog.page} of ${catalog.totalPages}, ${pets} shown.` : `${pets}.`
}

/** A plain click: anything else (a new tab, a download) is left to the link. */
const isPlainClick = (event: React.MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

function LiveCatalog({ seedQuery, seed, showFilters, filters: shownFilters, cardHeading }: Props) {
  // The address as it is committed (what the list is fetched for) ...
  const { search, query, data, error } = useCatalog({ seedQuery, seed })
  // ... and the same filters as they were last set here, which is a moment ahead of the address
  // while Location waits for the typing to stop. `shallow` (nuqs's default, spelled out): the
  // address changes without asking the server for the page again.
  const [typed, setSearch] = useQueryStates(catalogSearchParsers, { history: 'push', shallow: true, scroll: false })
  const rawAddress = useSearchParams().toString()
  const resultsRef = React.useRef<HTMLDivElement>(null)

  // The last answer seen, and the search it was for: while another search loads, the form keeps its
  // species (they come with each answer) and, if only the page changed, the pager keeps its count.
  // `asked` is the address that answer was for, as it was written (before the server read it).
  const [last, setLast] = React.useState({ filtersQuery: catalogFiltersQuery(search), asked: filtersOf(search), data: data ?? seed })
  if (data && last.data !== data) setLast({ filtersQuery: catalogFiltersQuery(search), asked: filtersOf(search), data })

  // Nothing is read out for the list the page arrived with: only once the search has changed here.
  const [arrivedWith] = React.useState(query)
  const [changed, setChanged] = React.useState(false)
  if (!changed && query !== arrivedWith) setChanged(true)

  // The dropdowns show what the server made of the address (so /pets?species=Cat selects "Cat").
  // While a choice made here is on its way to the address, or its list is loading, only the filters
  // that were changed show the new choice: the others keep the server's reading of them, since the
  // address's own spelling ("Cat") may match no option at all.
  const now = filtersOf(typed)
  const understood = (data ?? last.data).filters
  const shown = { ...now }
  for (const key of CATALOG_FILTER_KEYS) if (now[key] === last.asked[key]) shown[key] = understood[key]
  // A Location typed here that has not reached the address yet.
  const locationPending = (typed.location ?? '') !== (search.location ?? '')

  let catalog: CatalogData
  if (data) {
    catalog = { ...data, filters: shown }
  } else {
    const samePages = catalogFiltersQuery(search) === last.filtersQuery
    const totalPages = samePages ? last.data.totalPages : 1
    const page = Math.min(Math.max(1, search.page), totalPages)
    catalog = { ...last.data, pets: [], filters: shown, page, totalPages, hasPrevPage: page > 1, hasNextPage: page < totalPages }
  }

  const live: CatalogLive = {
    state: data ? 'ready' : error ? 'error' : 'loading',
    location: typed.location ?? '',
    onFilter: (name: CatalogFilterKey, value: string) => {
      // Any change starts again from the first page: page 3 of the old search may not exist in the new one.
      if (name === 'location') {
        void setSearch({ location: value || null, page: null }, { limitUrlUpdates: debounce(LOCATION_DEBOUNCE_MS) })
      } else if (name === 'status') {
        // The usual status is not written; "Any" is, as an empty value.
        void setSearch({ status: value === CATALOG_DEFAULT_STATUS ? null : value, page: null })
      } else {
        void setSearch({ [name]: value || null, page: null })
      }
    },
    onSubmit: (event) => {
      // Apply, or Enter in Location: skip the wait and update the address now. The values are read
      // from the form itself, as the browser would send them: a choice made before this script was
      // running (or put back by the browser) never passed through onFilter. The carried hidden
      // filters are in the form too.
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const next: Partial<Record<CatalogFilterKey, string | null>> = {}
      for (const key of CATALOG_FILTER_KEYS) {
        const value = form.get(key)
        if (typeof value !== 'string') continue
        // The usual status is not written; "Any" is, as an empty value.
        next[key] = key === 'status' ? (value === CATALOG_DEFAULT_STATUS ? null : value) : value || null
      }
      void setSearch({ ...next, page: null })
    },
    onReset: (event) => {
      if (!isPlainClick(event)) return
      event.preventDefault()
      // Every filter and the page: plain /pets.
      void setSearch(null)
    },
    onPage: (event, page) => {
      if (!isPlainClick(event)) return
      event.preventDefault()
      if (locationPending) {
        // The link belonged to the search before the typing: the typed Location goes to the address
        // now (which ends its wait), and a changed filter starts from the first page.
        void setSearch({ location: typed.location || null, page: null })
      } else {
        void setSearch({ page: page > 1 ? page : null })
      }
      // The link that was pressed may be gone on the new page, so focus moves to the start of the
      // results (not lost to <body>), and that is brought into view.
      const results = resultsRef.current
      if (results) {
        results.focus({ preventScroll: true })
        results.scrollIntoView({ block: 'start' })
      }
    },
    message: changed && data ? resultMessage(data) : '',
    messageKey: query,
    retryHref: rawAddress ? `${CATALOG_PATH}?${rawAddress}` : CATALOG_PATH,
  }

  return <PetCatalog catalog={catalog} showFilters={showFilters} filters={shownFilters} cardHeading={cardHeading} live={live} resultsRef={resultsRef} />
}
