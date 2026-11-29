// Requests against a RUNNING production build of the site, for what only a real server shows: real
// pages answer 200 with CDN headers, unknown addresses a real 404 on the first request, and the
// routes that work per request (health, robots.txt, sitemap.xml, the admin) answer.
//
// Why: the pet and page routes prerender one real slug at build time (generateStaticParams), and a
// build with no database prerenders none, only the not-found path. A mistake on the found path (an
// uncached read, a clock read outside a cache, a block loader that reads the request) then passes
// the build and answers 500 at run time. So this script asks for a pet and a page the build did not
// prerender, when there is one: the run-time render is what gets checked.
//
// Needs: a production server already running (`next build`, then `next start`; not `next dev`,
// whose status codes and headers differ) and the same DATABASE_URL as that server. It reads one
// listed pet that is not adopted and one live page of the owners' own (not the homepage, the Pets
// page or the Pet page template) through the data layer, as sitemap.xml lists them. A database
// that check:backend filled has both; otherwise run `pnpm seed`, or add them in the admin.
//
//   pnpm --filter @pet-adopt/web build
//   pnpm --filter @pet-adopt/web start              (in another terminal; PORT=3100 for another port)
//   pnpm --filter @pet-adopt/web check:routes       (BASE_URL=http://localhost:3000 by default)
//
// In demo mode (PET_ADOPT_DEMO=1, src/lib/demo.ts) run it with PET_ADOPT_DEMO=1 and no DATABASE_URL
// or S3_* settings instead: it reads its own throwaway copy of the same sample content.
//
// One line per check; exits 1 when any fails. GET requests and database reads only.
import { randomBytes } from 'node:crypto'

// In demo mode this process fills its own throwaway copy, which saves pages (the blocks check them).
import '../src/puck/register-block-configs'
import { closeDatabase } from '../src/db/client'
import { anyPublicPageSlug, anyPublicPetSlug, sitemapEntries } from '../src/server/sitemap'

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
// Not a link-preview bot: those always get a page drawn per request, without CDN headers.
const USER_AGENT = 'Mozilla/5.0 (pet-adopt check-routes)'

let failures = 0
async function check(name: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn()
    console.log(`PASS  ${name}${detail ? `  (${detail})` : ''}`)
  } catch (error) {
    failures++
    console.log(`FAIL  ${name}  (${error instanceof Error ? error.message : String(error)})`)
  }
}
const ok = (cond: unknown, msg: string) => {
  if (!cond) throw new Error(msg)
}

type Answer = { status: number; headers: Headers; body: string }

async function get(path: string): Promise<Answer> {
  const response = await fetch(`${BASE_URL}${path}`, {
    redirect: 'manual',
    headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    signal: AbortSignal.timeout(60_000),
  })
  return { status: response.status, headers: response.headers, body: await response.text() }
}

/** The status and the headers worth seeing in a line. */
function describe(answer: Answer): string {
  const parts = [`${answer.status}`, `cache-control: ${answer.headers.get('cache-control') ?? 'none'}`]
  const cache = answer.headers.get('x-nextjs-cache')
  if (cache) parts.push(`x-nextjs-cache: ${cache}`)
  return parts.join(', ')
}

const unescapeHtml = (text: string) => text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")

/**
 * Where a redirect sends the browser, and how: the Location of a 30x answer, or, when the page had
 * started streaming before the redirect, the target Next writes into the 200 page (a refresh
 * <meta id="__next-page-redirect">, and the NEXT_REDIRECT digest in the page's payload).
 */
function redirectOf(answer: Answer): { how: string; to: string } | null {
  const location = answer.headers.get('location')
  if (answer.status >= 300 && answer.status < 400 && location) {
    const url = new URL(location, BASE_URL)
    return { how: `a real ${answer.status} with Location`, to: url.pathname + url.search }
  }
  const meta = /<meta\b[^>]*\bid="__next-page-redirect"[^>]*>/i.exec(answer.body)?.[0]
  const fromMeta = meta ? /\bcontent="\d+;url=([^"]*)"/i.exec(meta)?.[1] : undefined
  if (fromMeta) return { how: `a ${answer.status} whose page redirects (refresh <meta>)`, to: unescapeHtml(fromMeta) }
  const digest = /NEXT_REDIRECT;(?:replace|push);([^;"\\]+);30[78];/.exec(answer.body)?.[1]
  if (digest) return { how: `a ${answer.status} whose page redirects (NEXT_REDIRECT in the payload)`, to: digest }
  return null
}

// --- What to ask for, from the same database as the server --------------------------------

const paths = (await sitemapEntries()).map((entry) => new URL(entry.url).pathname)
const petSlugs = paths.filter((path) => path.startsWith('/pets/')).map((path) => decodeURIComponent(path.slice('/pets/'.length)))
const pageSlugs = paths.filter((path) => path !== '/' && path !== '/pets' && !path.startsWith('/pets/')).map((path) => decodeURIComponent(path.slice(1)))
// The slugs the build prerendered (generateStaticParams): another one is drawn at run time.
const [builtPet, builtPage] = await Promise.all([anyPublicPetSlug(), anyPublicPageSlug()])
await closeDatabase()
const pet = petSlugs.find((slug) => slug !== builtPet) ?? petSlugs[0] ?? null
const page = pageSlugs.find((slug) => slug !== builtPage) ?? pageSlugs[0] ?? null
const prerendered = (slug: string | null, built: string | null) => (slug !== null && slug === built ? ', the one the build prerendered (the only one there is)' : '')

console.log(`Checking ${BASE_URL}: pet "${pet ?? 'none'}"${prerendered(pet, builtPet)}, page "${page ?? 'none'}"${prerendered(page, builtPage)}`)

try {
  await get('/health')
} catch (error) {
  console.log(`FAIL  no server answers at ${BASE_URL} (${error instanceof Error ? error.message : String(error)}). Start it first: pnpm --filter @pet-adopt/web start`)
  process.exit(1)
}

// --- Found: 200 with CDN headers on the first request ----------------------------------------

await check('a pet page answers 200 with s-maxage on its first request', async () => {
  ok(pet, 'the database has no listed pet that is not adopted: add one (pnpm seed, or the admin) and run this again')
  const answer = await get(`/pets/${encodeURIComponent(pet!)}`)
  ok(answer.status === 200 && /s-maxage=/.test(answer.headers.get('cache-control') ?? ''), `/pets/${pet}: ${describe(answer)}`)
  return `/pets/${pet}: ${describe(answer)}`
})

await check('a page of the owners\' own answers 200 with s-maxage on its first request', async () => {
  ok(page, 'the database has no live page besides the homepage, the Pets page and the Pet page template: publish one (pnpm seed adds an About page) and run this again')
  const answer = await get(`/${encodeURIComponent(page!)}`)
  ok(answer.status === 200 && /s-maxage=/.test(answer.headers.get('cache-control') ?? ''), `/${page}: ${describe(answer)}`)
  return `/${page}: ${describe(answer)}`
})

await check('the homepage answers 200 with s-maxage', async () => {
  const answer = await get('/')
  ok(answer.status === 200 && /s-maxage=/.test(answer.headers.get('cache-control') ?? ''), describe(answer))
  return describe(answer)
})

await check('the Pets page (/pets) answers 200', async () => {
  const answer = await get('/pets')
  ok(answer.status === 200, describe(answer))
  return describe(answer)
})

// --- Not found: a real 404 on the first request ------------------------------------------------

const unknown = `check-routes-${randomBytes(4).toString('hex')}`
for (const path of ['/pets/__none__', '/__none__', '/pet-page', `/pets/${unknown}`, `/${unknown}`]) {
  await check(`${path} answers 404`, async () => {
    const answer = await get(path)
    ok(answer.status === 404, describe(answer))
    return describe(answer)
  })
}

await check('/home redirects to /', async () => {
  const answer = await get('/home')
  const redirect = redirectOf(answer)
  ok(redirect?.to === '/', `${describe(answer)}, redirect: ${redirect ? `${redirect.how} to ${redirect.to}` : 'none found'}`)
  return redirect!.how
})

// --- Per-request routes ----------------------------------------------------------------------------

await check('/health answers 200 with {"ok":true}', async () => {
  const answer = await get('/health')
  let body: unknown = null
  try {
    body = JSON.parse(answer.body)
  } catch {
    // Not JSON: reported below.
  }
  ok(answer.status === 200 && (body as { ok?: unknown } | null)?.ok === true, `${describe(answer)}, body: ${answer.body.slice(0, 100)}`)
  return describe(answer)
})

let indexing = true
await check('/robots.txt answers 200', async () => {
  const answer = await get('/robots.txt')
  ok(answer.status === 200, describe(answer))
  // A preview or SEARCH_INDEXING=off disallows everything and empties the sitemap (src/lib/seo.ts).
  indexing = /^allow:\s*\/\s*$/im.test(answer.body)
  return `${describe(answer)}, search indexing ${indexing ? 'allowed' : 'off on this server'}`
})

await check('/sitemap.xml answers 200 and lists the pet', async () => {
  const answer = await get('/sitemap.xml')
  ok(answer.status === 200, describe(answer))
  if (!indexing) return `${describe(answer)}; empty by design while search indexing is off, so the pet is not looked for`
  ok(pet, 'no pet to look for (see the pet page check)')
  ok(answer.body.includes(`/pets/${encodeURIComponent(pet!)}</loc>`), `/pets/${pet} is not in it`)
  return describe(answer)
})

await check('/admin signed out leads to /admin/login', async () => {
  const answer = await get('/admin')
  const redirect = redirectOf(answer)
  ok((answer.status === 200 || answer.status === 307) && redirect?.to.startsWith('/admin/login'), `${describe(answer)}, redirect: ${redirect ? `${redirect.how} to ${redirect.to}` : 'none found'}`)
  return `${redirect!.how} to ${redirect!.to}`
})

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll route checks passed.')
process.exit(failures ? 1 : 0)
