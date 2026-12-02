// One page of the public pet catalogue as JSON: what the Pets page shows for the same query string,
// for the browser's catalogue (src/lib/use-catalog.ts) to fetch when a visitor changes a filter or
// the page without loading the whole page again.
//
// Public, like the Pets page: no session is read and nothing is returned that the page does not
// already show (CatalogData: listed pets' cards, the filters as understood, the species to offer).
// queryCatalog (src/lib/queries.ts) parses and checks every value and reads through the cached,
// tagged functions, so saving a pet refreshes this answer exactly as it refreshes the page.
//
// A GET route, not a server action: an address can be cached by a browser or a CDN, and the answer
// needs no permission. A more specific route always wins over /api/[...absent].
import { connection, type NextRequest } from 'next/server'

import { queryCatalog, type CatalogParams } from '@/lib/queries'
import { describeError } from '@/server/result'

// Search results are not pages: the catalogue itself (/pets) is what a search engine should list.
const ROBOTS = { 'X-Robots-Tag': 'noindex' }

// A public list that changes when the team saves a pet: a shared cache may keep an answer for a
// minute (the lifetime of the cached reads behind it) and hand it out once more while it fetches a
// new one. A browser asks again each time (`max-age=0`); its own memory cache is in the page.
const CACHE = 'public, max-age=0, s-maxage=60, stale-while-revalidate=60'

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
