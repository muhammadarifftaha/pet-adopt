// One page of the public pet catalogue as JSON: what the Pets page shows for the same query string,
// for the browser's catalogue (src/lib/use-catalog.ts) to fetch when a visitor changes a filter or
// the page without loading the whole page again.
//
// Public, like the Pets page: no session is read and nothing is returned that the page does not
// already show (CatalogData: listed pets' cards, the filters as understood, the species to offer).
// queryCatalog (src/lib/queries.ts) parses and checks every value and reads through the cached,
// tagged functions, so saving a pet refreshes this answer exactly as it refreshes the page.
//
// A GET route, not a server action: server actions run one at a time per page, so quick filter
// changes would queue, and they are meant for changes, not reads. The answer needs no permission.
// A more specific route always wins over /api/[...absent].
import { connection, type NextRequest } from 'next/server'

import { queryCatalog, type CatalogParams } from '@/lib/queries'
import { describeError } from '@/server/result'

// Search results are not pages: the catalogue itself (/pets) is what a search engine should list.
const ROBOTS = { 'X-Robots-Tag': 'noindex' }

// Never kept by a CDN or the browser, like /pets itself: a CDN cannot be told when the team saves,
// so a pet made link-only or adopted would linger in filtered results. The server's own cached reads
// (queryCatalog, refreshed by every save) keep repeated searches cheap, and the page keeps a memory
// cache for the visit (use-catalog.ts).
const CACHE = 'no-store'

export async function GET(request: NextRequest): Promise<Response> {
  // Per request: the answer depends on the query string, and must never be built once by `next build`.
  await connection()
  // The first value of each name, as the page reads it. Names queryCatalog does not know are ignored there.
  const params: CatalogParams = {}
  for (const [name, value] of request.nextUrl.searchParams) params[name] ??= value
  try {
    return Response.json(await queryCatalog(params), { headers: { 'Cache-Control': CACHE, ...ROBOTS } })
  } catch (error) {
    // Never the error object: a failed query carries its bound values.
    console.error(`The catalogue could not be read: ${describeError(error)}`)
    return Response.json({ error: 'The pets could not be loaded.' }, { status: 500, headers: { 'Cache-Control': 'no-store', ...ROBOTS } })
  }
}
