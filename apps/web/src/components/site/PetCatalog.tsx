import Link from 'next/link'
import React from 'react'

import { PetCard } from '@/components/site/PetCard'
import { CATALOG_FILTER_KEYS, carriedCatalogFilters, catalogFilterVisibility, isCatalogFilterActive, type CatalogFilterChoices, type CatalogFilterKey } from '@/lib/catalog-filters'
import { AGE_GROUPS, SEXES, SIZES, STATUSES } from '@/lib/options'
import type { CatalogData } from '@/lib/queries'

// The pet catalogue: a filter form, one page of matching pets and Previous / Next links. Used by
// the Pet catalogue block on the Pets page. No hooks (blocks render on the server and in the
// editor), and the filters are a plain GET form to /pets, so every search lives in the URL and
// works without JavaScript.
//
// On the Pets page itself the same markup is drawn by PetCatalogClient.tsx, which passes `live`:
// the controls then follow the address as the browser changes it, and the list comes from the
// browser's cache or the catalogue route instead of a new page. Without `live` (the page builder,
// its preview, a catalogue placed on another page) nothing here listens to anything.
//
// Each filter can be switched off on its own (`filters`, see src/lib/catalog-filters.ts). That only
// takes its control out of the form: a value for it in the address (/pets?species=cat) still
// filters the list, so the form carries it along as a hidden input and the paging links keep it.

export const CATALOG_PATH = '/pets'

/** How many placeholder cards stand in for a page that is on its way. */
const SKELETON_CARDS = 8

/**
 * What the browser's catalogue (PetCatalogClient) adds to the plain one. Every handler is optional
 * work on top of a form and links that already do the same thing through the address.
 */
export type CatalogLive = {
  /** `loading`: this search has no answer yet. `error`: it could not be fetched and nothing is cached. */
  state: 'ready' | 'loading' | 'error'
  /** The Location box as typed (the address follows a moment later). */
  location: string
  /** A filter was changed; '' is its "Any" / "All" choice. */
  onFilter: (name: CatalogFilterKey, value: string) => void
  /** Apply, or Enter in the Location box. */
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
  onReset: (event: React.MouseEvent<HTMLAnchorElement>) => void
  onPage: (event: React.MouseEvent<HTMLAnchorElement>, page: number) => void
  /** Said politely to screen readers after the list changed ("12 pets"); empty until it has. */
  message: string
  /** Names the search the message is for: two searches may have the very same wording. */
  messageKey: string
  /** This same address, for the "Try again" link: following it loads the page from the server. */
  retryHref: string
}

function FilterSelect({
  name,
  label,
  value,
  options,
  anyLabel,
  onChange,
}: {
  name: CatalogFilterKey
  label: string
  value: string
  options: readonly { label: string; value: string }[]
  anyLabel: string
  /** Given by the browser's catalogue: the select then shows `value` as it changes. */
  onChange?: (name: CatalogFilterKey, value: string) => void
}) {
  return (
    <label className="filter">
      <span>{label}</span>
      <select name={name} {...(onChange ? { value, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => onChange(name, event.target.value) } : { defaultValue: value })}>
        <option value="">{anyLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function PetCatalog({
  catalog,
  showFilters = true,
  filters: shown,
  cardHeading = 'h3',
  live,
  resultsRef,
}: {
  catalog: CatalogData
  /** The old master switch: off hides the whole form, and the address still filters as it always did. */
  showFilters?: boolean
  /** Which filters have a control; one set to `false` is left out of the form. Only read while `showFilters` is on. */
  filters?: CatalogFilterChoices
  /** The pets' names are one level below the block's heading. */
  cardHeading?: 'h2' | 'h3'
  /** Only from PetCatalogClient: the browser keeps the list and the controls in step with the address. */
  live?: CatalogLive
  /** With `live`: the start of the results, where focus goes after a paging click. */
  resultsRef?: React.Ref<HTMLDivElement>
}) {
  const { pets, filters, page, totalPages, hasPrevPage, hasNextPage, speciesOptions } = catalog

  const has = catalogFilterVisibility(shown)
  // With every filter switched off there is nothing to draw a form around.
  const showForm = Boolean(showFilters) && CATALOG_FILTER_KEYS.some((key) => has[key])
  // Filters in use that have no control here (they came from the address): Apply must keep them.
  const carried = showForm ? carriedCatalogFilters(filters, has) : []
  const filtered = CATALOG_FILTER_KEYS.some((key) => isCatalogFilterActive(key, filters))

  // Every filter in use is kept, shown or not. Status is always sent, because an empty status
  // ("Any") differs from none at all (available pets).
  const linkFor = (target: number) => {
    const qs = new URLSearchParams()
    for (const key of ['species', 'sex', 'ageGroup', 'size', 'location'] as const) if (filters[key]) qs.set(key, filters[key])
    qs.set('status', filters.status)
    if (target > 1) qs.set('page', String(target))
    return `${CATALOG_PATH}?${qs.toString()}`
  }

  const change = live?.onFilter

  const results =
    live?.state === 'error' ? (
      // A real link to this same address: following it asks the server for the whole page again.
      <p className="muted empty" role="alert">
        The pets could not be loaded. <a href={live.retryHref}>Try again</a>
      </p>
    ) : live?.state === 'loading' ? (
      <>
        <p className="sr-only">Loading pets…</p>
        <div className="pet-grid" aria-hidden="true">
          {Array.from({ length: SKELETON_CARDS }, (_, index) => (
            <div key={index} className="pet-card-skeleton">
              <div className="pet-card-skeleton-image" />
              <div className="pet-card-skeleton-line" />
              <div className="pet-card-skeleton-line pet-card-skeleton-line-short" />
            </div>
          ))}
        </div>
      </>
    ) : pets.length ? (
      <div className="pet-grid">
        {pets.map((pet) => (
          <PetCard key={pet.id} pet={pet} headingLevel={cardHeading} />
        ))}
      </div>
    ) : (
      // Without a form there is nothing to widen: the line says only that, or, when the address
      // itself filters the list, offers the one way out.
      <p className="muted empty">
        {showForm ? (
          'No pets match these filters. Try widening your search.'
        ) : filtered ? (
          <>
            No pets match this search. <Link href={CATALOG_PATH}>See all pets</Link>
          </>
        ) : (
          'No pets to show right now.'
        )}
      </p>
    )

  return (
    <>
      {showForm ? (
        <form className="filters" method="get" action={CATALOG_PATH} onSubmit={live?.onSubmit}>
          {has.species && <FilterSelect name="species" label="Species" value={filters.species} options={speciesOptions} anyLabel="All" onChange={change} />}
          {has.ageGroup && <FilterSelect name="ageGroup" label="Age" value={filters.ageGroup} options={AGE_GROUPS} anyLabel="Any" onChange={change} />}
          {has.sex && <FilterSelect name="sex" label="Sex" value={filters.sex} options={SEXES} anyLabel="Any" onChange={change} />}
          {has.size && <FilterSelect name="size" label="Size" value={filters.size} options={SIZES} anyLabel="Any" onChange={change} />}
          {has.status && <FilterSelect name="status" label="Status" value={filters.status} options={STATUSES} anyLabel="Any" onChange={change} />}
          {has.location && (
            <label className="filter">
              <span>Location</span>
              {live ? (
                <input type="search" name="location" value={live.location} onChange={(event) => live.onFilter('location', event.target.value)} placeholder="City or area" />
              ) : (
                <input type="search" name="location" defaultValue={filters.location} placeholder="City or area" />
              )}
            </label>
          )}
          {carried.map(({ name, value }) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <button type="submit" className="btn btn-primary btn-small">
            Apply
          </button>
          <Link href={CATALOG_PATH} className="link-more" onClick={live?.onReset}>
            Reset
          </Link>
        </form>
      ) : null}

      {live ? (
        <>
          {/* In the page from the start and empty, so only a change made here is read out. The text
              sits in an element of its own per search: a new search with the same wording ("12 pets.")
              is then a new element in the region, which is read out, where unchanged text is not. */}
          <p className="sr-only" role="status" aria-live="polite">
            <span key={live.messageKey}>{live.message}</span>
          </p>
          <div className="catalog-results" ref={resultsRef} tabIndex={-1} aria-busy={live.state === 'loading'}>
            {results}
          </div>
        </>
      ) : (
        results
      )}

      {totalPages > 1 && (
        <nav className="pagination" aria-label="Pagination">
          {hasPrevPage ? (
            <Link href={linkFor(page - 1)} onClick={live ? (event) => live.onPage(event, page - 1) : undefined}>
              Previous
            </Link>
          ) : (
            <span />
          )}
          <span aria-current="page">
            Page {page} of {totalPages}
          </span>
          {hasNextPage ? (
            <Link href={linkFor(page + 1)} onClick={live ? (event) => live.onPage(event, page + 1) : undefined}>
              Next
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </>
  )
}
