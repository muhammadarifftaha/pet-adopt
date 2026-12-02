import Link from 'next/link'
import React from 'react'

import { PetCard } from '@/components/site/PetCard'
import { CATALOG_FILTER_KEYS, carriedCatalogFilters, catalogFilterVisibility, isCatalogFilterActive, type CatalogFilterChoices } from '@/lib/catalog-filters'
import { AGE_GROUPS, SEXES, SIZES, STATUSES } from '@/lib/options'
import type { CatalogData } from '@/lib/queries'

// The pet catalogue: a filter form, one page of matching pets and Previous / Next links. Used by
// the Pet catalogue block on the Pets page. No hooks (blocks render on the server and in the
// editor), and the filters are a plain GET form to /pets, so every search lives in the URL and
// works without JavaScript.
//
// Each filter can be switched off on its own (`filters`, see src/lib/catalog-filters.ts). That only
// takes its control out of the form: a value for it in the address (/pets?species=cat) still
// filters the list, so the form carries it along as a hidden input and the paging links keep it.

export const CATALOG_PATH = '/pets'

function FilterSelect({
  name,
  label,
  value,
  options,
  anyLabel,
}: {
  name: string
  label: string
  value: string
  options: readonly { label: string; value: string }[]
  anyLabel: string
}) {
  return (
    <label className="filter">
      <span>{label}</span>
      <select name={name} defaultValue={value}>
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
}: {
  catalog: CatalogData
  /** The old master switch: off hides the whole form, and the address still filters as it always did. */
  showFilters?: boolean
  /** Which filters have a control; one set to `false` is left out of the form. Only read while `showFilters` is on. */
  filters?: CatalogFilterChoices
  /** The pets' names are one level below the block's heading. */
  cardHeading?: 'h2' | 'h3'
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

  return (
    <>
      {showForm ? (
        <form className="filters" method="get" action={CATALOG_PATH}>
          {has.species && <FilterSelect name="species" label="Species" value={filters.species} options={speciesOptions} anyLabel="All" />}
          {has.ageGroup && <FilterSelect name="ageGroup" label="Age" value={filters.ageGroup} options={AGE_GROUPS} anyLabel="Any" />}
          {has.sex && <FilterSelect name="sex" label="Sex" value={filters.sex} options={SEXES} anyLabel="Any" />}
          {has.size && <FilterSelect name="size" label="Size" value={filters.size} options={SIZES} anyLabel="Any" />}
          {has.status && <FilterSelect name="status" label="Status" value={filters.status} options={STATUSES} anyLabel="Any" />}
          {has.location && (
            <label className="filter">
              <span>Location</span>
              <input type="search" name="location" defaultValue={filters.location} placeholder="City or area" />
            </label>
          )}
          {carried.map(({ name, value }) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <button type="submit" className="btn btn-primary btn-small">
            Apply
          </button>
          <Link href={CATALOG_PATH} className="link-more">
            Reset
          </Link>
        </form>
      ) : null}

      {pets.length ? (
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
      )}

      {totalPages > 1 && (
        <nav className="pagination" aria-label="Pagination">
          {hasPrevPage ? <Link href={linkFor(page - 1)}>Previous</Link> : <span />}
          <span aria-current="page">
            Page {page} of {totalPages}
          </span>
          {hasNextPage ? <Link href={linkFor(page + 1)}>Next</Link> : <span />}
        </nav>
      )}
    </>
  )
}
