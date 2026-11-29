import { revalidatePath, revalidateTag } from 'next/cache'

import { describeError } from '#core/server/result'

/**
 * Refreshes public pages after a change: `paths` as before (each one only refreshes that page), and
 * `tags` (src/lib/cache.ts TAGS) for every cached read of the data, wherever a page reads it.
 *
 * Tags expire at once (`{ expire: 0 }`): the owner who saves and opens the page sees the change on
 * the next request. Not `updateTag`, which works only in server actions (the data layer also runs in
 * route handlers), and not `'max'`, which would serve the old page once more.
 *
 * Both calls throw outside a Next.js request (seed, scripts, the server start), and there is nothing
 * to refresh there. Any OTHER failure means pages stay stale until their cache lifetime runs out
 * (about a minute), so that one is logged instead of swallowed.
 */
export function safeRevalidate(paths: Array<string | [string, 'layout' | 'page']>, tags: readonly string[] = []) {
  for (const entry of paths) {
    attempt(Array.isArray(entry) ? entry[0] : entry, () => (Array.isArray(entry) ? revalidatePath(entry[0], entry[1]) : revalidatePath(entry)))
  }
  for (const tag of tags) attempt(`tag ${tag}`, () => revalidateTag(tag, { expire: 0 }))
}

function attempt(what: string, fn: () => void) {
  try {
    fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/static generation store|outside of a request|invariant/i.test(message)) return
    console.warn(`Could not revalidate ${what}: ${describeError(error)}`)
  }
}
