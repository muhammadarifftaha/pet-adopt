import type { MetadataRoute } from 'next'
import { connection } from 'next/server'

import { getSitemapEntries } from '#core/lib/queries'
import { searchIndexingAllowed } from '#core/lib/seo'
import { logError } from '#core/server/result'

// /sitemap.xml (src/server/sitemap.ts decides what is in it). Empty on a copy of the site that must
// not be indexed (a preview or staging, see seo.ts).
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Per request (never run at build), so the environment check below reads the running server's
  // settings and a build's copy (empty when it had no database) is never served. The entries are
  // cached by getSitemapEntries: refreshed at most every 10 minutes, or at once when a pet or page
  // changes.
  await connection()
  if (!searchIndexingAllowed()) return []
  try {
    return await getSitemapEntries()
  } catch (error) {
    // The database is down: an empty sitemap now, a full one on a later request.
    logError(error, 'sitemap.xml')
    return []
  }
}
