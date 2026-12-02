// Which filters the Pet catalogue block shows. Each one can be switched off on its own in the page
// builder (the block's "Filters shown" option). Switching one off only takes its control out of the
// form: a value for it in the address (/pets?species=cat) is still applied, exactly as it is when
// the whole form is hidden, so links made before a filter was hidden keep working.
//
// Pure (no React, no database), so the block, the component and check:backend share one answer.

/** The catalogue's filters, in the order the form draws them. Also their names in the query string. */
export const CATALOG_FILTER_KEYS = ['species', 'ageGroup', 'sex', 'size', 'status', 'location'] as const
export type CatalogFilterKey = (typeof CATALOG_FILTER_KEYS)[number]

/** The saved option: a filter is shown unless its value is exactly `false`. */
export type CatalogFilterChoices = Partial<Record<CatalogFilterKey, boolean>>

/** The filters' values as the catalogue read them from the address (`CatalogData.filters`). */
type ActiveFilters = Partial<Record<CatalogFilterKey, string>>

/** The status the catalogue uses when the address names none. */
export const CATALOG_DEFAULT_STATUS = 'available'
const DEFAULT_STATUS = CATALOG_DEFAULT_STATUS

/**
 * Whether each filter's control is shown, from a saved "Filters shown" option. Only an exact
 * `false` hides one: a missing option, a missing key or anything of the wrong kind means shown, so
 * pages saved before the option existed keep every filter.
 */
export function catalogFilterVisibility(filters: unknown): Record<CatalogFilterKey, boolean> {
  const choices = filters && typeof filters === 'object' && !Array.isArray(filters) ? (filters as Record<string, unknown>) : {}
  const out = {} as Record<CatalogFilterKey, boolean>
  for (const key of CATALOG_FILTER_KEYS) out[key] = choices[key] !== false
  return out
}

/**
 * Whether this filter narrows (or widens) the list beyond what a plain /pets shows. Status is in
 * use when it is anything but the default, "Any" (an empty value) included.
 */
export function isCatalogFilterActive(key: CatalogFilterKey, active: ActiveFilters): boolean {
  const value = active[key] ?? ''
  return key === 'status' ? value !== DEFAULT_STATUS : value !== ''
}

/**
 * The filters that are in use but have no control in the form, with their values: the form sends
 * each along as a hidden input, so pressing Apply does not quietly drop a filter that came from the
 * address.
 */
export function carriedCatalogFilters(active: ActiveFilters, visibility: Record<CatalogFilterKey, boolean>): { name: CatalogFilterKey; value: string }[] {
  return CATALOG_FILTER_KEYS.filter((key) => !visibility[key] && isCatalogFilterActive(key, active)).map((key) => ({ name: key, value: active[key] ?? '' }))
}
