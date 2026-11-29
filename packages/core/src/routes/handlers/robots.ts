import type { MetadataRoute } from 'next'
import { connection } from 'next/server'

import { adminPath, editorPath, setupPath } from '#core/lib/paths'
import { absoluteUrl, searchIndexingAllowed } from '#core/lib/seo'

// /robots.txt: the public site is open to search engines, the team's screens are not (they also
// send noindex), and sitemap.xml is announced. A preview or staging copy (see seo.ts) asks every
// search engine to stay away entirely.
export default async function robots(): Promise<MetadataRoute.Robots> {
  // Per request: without this the file is built once with the build's environment (and rebuilt at
  // odd times, on the next site-wide refresh), so SEARCH_INDEXING set on the running server would
  // not apply.
  await connection()
  if (!searchIndexingAllowed()) return { rules: { userAgent: '*', disallow: '/' } }
  return {
    rules: { userAgent: '*', allow: '/', disallow: [adminPath(), editorPath(), '/api', setupPath()] },
    sitemap: absoluteUrl('/sitemap.xml'),
  }
}
