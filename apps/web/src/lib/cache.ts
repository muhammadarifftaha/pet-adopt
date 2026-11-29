// The pieces the public read layer (src/lib/queries.ts) uses inside its 'use cache' functions: the
// tag names, the lifetimes and the tagging call. Mutations expire the same tags through
// safeRevalidate (src/lib/revalidate.ts).
//
// Every helper does nothing outside a cache scope. The cached functions also run under tsx (seed,
// migrate, check:backend) and from instrumentation.ts, where 'use cache' is inert and Next's
// cacheLife() / cacheTag() throw. A try/catch is the only guard that works in all of those places
// (process.env.NEXT_RUNTIME does not: it is set in instrumentation too).
import { cacheLife, cacheTag } from 'next/cache'

/** Cache tags, one name per kind of public data. */
export const TAGS = {
  /** The site settings as getSettings returns them (the active theme, logo and icon included). */
  settings: 'settings',
  /** Which pages are live, under which address and title. */
  pages: 'pages',
  /** One address's published page, a miss included. By slug, not id: system pages can swap ids. */
  page: (slug: string) => `page:${slug}`,
  /** Every list of pets (grids, the catalogue, species, "more pets like this", the sitemap). */
  pets: 'pets',
  /** One pet as its own page shows it (row, photos, timeline). Pet ids are never reused. */
  pet: (id: number) => `pet:${id}`,
  /** Whatever plugin block loaders returned (one tag: `host().revalidateSite()` cannot say which plugin). */
  pluginBlocks: 'plugin-blocks',
} as const

/** Next ignores (and warns about) longer tags; a slug from a visitor's URL can be any length. */
const MAX_TAG_LENGTH = 256

/**
 * Runs a cacheLife()/cacheTag() call; outside a cache scope (tsx, instrumentation) it does nothing.
 * Only those two refusals are swallowed. Anything else (an unknown profile, a rejected option) is a
 * mistake that would leave entries untagged or with the wrong lifetime, so it surfaces.
 */
function inCacheScope(call: () => void) {
  try {
    call()
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    // Next's wording: "`cacheTag()` can only be called inside a `"use cache"` ... function" inside
    // Next, and "... is only available with the `cacheComponents` config" under tsx.
    if (/can only be called inside a|is only available with the `cacheComponents` config/.test(message)) return
    throw error
  }
}

/** Public data: refreshed in the background after a minute, gone after an hour (as `revalidate = 60` was). */
export function publicLife() {
  inCacheScope(() => cacheLife('minutes'))
}

/**
 * The build's empty fallback (no database during `next build`): the page stays static and is
 * rebuilt on the first request after the server starts, instead of serving empty content for a minute.
 */
export function fallbackLife() {
  inCacheScope(() => cacheLife({ revalidate: 1, expire: 3600 }))
}

/** The sitemap's entries: refreshed at most every 10 minutes unless a pet or page changes. */
export function sitemapLife() {
  inCacheScope(() => cacheLife({ stale: 300, revalidate: 600, expire: 3600 }))
}

/** Tags the cache entry being filled. */
export function tag(...tags: string[]) {
  const usable = tags.filter((name) => name.length <= MAX_TAG_LENGTH)
  if (usable.length) inCacheScope(() => cacheTag(...usable))
}
