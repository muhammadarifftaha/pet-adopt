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
// In demo mode (PET_ADOPT_DEMO=1, packages/core/src/lib/demo.ts) run it with PET_ADOPT_DEMO=1 and no DATABASE_URL
// or S3_* settings instead: it reads its own throwaway copy of the same sample content.
//
// The admin and the builders sit behind catch-all routes (packages/admin/src/lib/admin/route-table.ts), so Next no
// longer says which of their addresses exist: this script asks for every address in the tables.
// Signed out, each must lead to the sign-in page. With SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD set
// to an admin of that site (as CI seeds one), it also signs in and checks every screen's status and
// title, unknown ids and addresses, and the older addresses that send people on. Without them, and
// in demo mode, the signed-in part is skipped and says so.
//
// One line per check; exits 1 when any fails. GET requests and database reads only, apart from that
// one sign-in (and the sign-out that ends its session).
import { randomBytes } from 'node:crypto'

// In demo mode this process fills its own throwaway copy, which saves pages (the blocks check them).
import '@pet-adopt/site/puck/register-block-configs'
import config from '@pet-adopt/site-config/config'
import { closeDatabase, getDatabase } from '@pet-adopt/core/db/client'
import { ADMIN_ROUTERS, EDITOR_ROUTES, examplePath, isRedirectRoute } from '@pet-adopt/admin/lib/admin/route-table'
import { isDemo } from '@pet-adopt/core/lib/demo'
import { adminPath, editorPath, loginPath, setupPath } from '@pet-adopt/core/lib/paths'
import { anyPublicPageSlug, anyPublicPetSlug, sitemapEntries } from '@pet-adopt/core/server/sitemap'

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

async function get(path: string, cookie = ''): Promise<Answer> {
  const response = await fetch(`${BASE_URL}${path}`, {
    redirect: 'manual',
    headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,*/*;q=0.8', ...(cookie ? { cookie } : {}) },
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

/** The page's title: the last <title> in the answer (Next may send it after the page has started). */
function titleOf(answer: Answer): string | null {
  const titles = [...answer.body.matchAll(/<title[^>]*>([^<]*)<\/title>/g)]
  return titles.length ? unescapeHtml(titles[titles.length - 1][1]) : null
}

/** Whether the answer is a "not found": a real 404, or or the 200 a signed-in page answers with Next's 404 inside it (the page had started streaming). */
const isNotFound = (answer: Answer) => answer.status === 404 || /NEXT_HTTP_ERROR_FALLBACK;404/.test(answer.body)

/**
 * Whether part of the page failed on the server: React then tells the browser to draw that part's
 * error boundary, with the error's reference number (a redirect or a "not found" carries words).
 */
const hasServerError = (answer: Answer) => /\$RX\("[^"]+","\d+"/.test(answer.body)

/** One line about an answer to a page request, for a failure message. */
function describePage(answer: Answer): string {
  const redirect = redirectOf(answer)
  return `${answer.status}, title ${JSON.stringify(titleOf(answer))}${redirect ? `, redirects to ${redirect.to}` : ''}${isNotFound(answer) ? ', not found' : ''}${hasServerError(answer) ? ', a part of it failed on the server (see the server log)' : ''}`
}

// --- What to ask for, from the same database as the server --------------------------------

const paths = (await sitemapEntries()).map((entry) => new URL(entry.url).pathname)
const petSlugs = paths.filter((path) => path.startsWith('/pets/')).map((path) => decodeURIComponent(path.slice('/pets/'.length)))
const pageSlugs = paths.filter((path) => path !== '/' && path !== '/pets' && !path.startsWith('/pets/')).map((path) => decodeURIComponent(path.slice(1)))
// The slugs the build prerendered (generateStaticParams): another one is drawn at run time.
const [builtPet, builtPage] = await Promise.all([anyPublicPetSlug(), anyPublicPageSlug()])
// One real id per kind of screen, for the admin's and the builders' `[id]` addresses. A kind with no
// row (a site with no saved theme, say) is asked for with an id nothing has, and must be "not found".
const { db, t } = await getDatabase()
const firstId = async (rows: Promise<{ id: number }[]>) => (await rows)[0]?.id ?? null
const ids = {
  pet: await firstId(db.select({ id: t.pets.id }).from(t.pets).limit(1)),
  page: await firstId(db.select({ id: t.pages.id }).from(t.pages).limit(1)),
  media: await firstId(db.select({ id: t.media.id }).from(t.media).limit(1)),
  theme: await firstId(db.select({ id: t.themes.id }).from(t.themes).limit(1)),
}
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
  // A preview or SEARCH_INDEXING=off disallows everything and empties the sitemap (packages/core/src/lib/seo.ts).
  indexing = /^allow:\s*\/\s*$/im.test(answer.body)
  // Whatever else it says, the signed-in areas and the machine routes are never offered to crawlers.
  if (indexing) for (const path of [adminPath(), editorPath(), '/api', setupPath()]) ok(new RegExp(`^disallow:\\s*${path}\\s*$`, 'im').test(answer.body), `no "Disallow: ${path}" line`)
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

// --- Uploads: the email copies share the uploads route ---------------------------------------------

for (const path of ['/media/email', '/media/email/a/b', `/media/email/${unknown}.png`, `/media/${unknown}.png`]) {
  await check(`${path} answers 404, cached for a minute`, async () => {
    const answer = await get(path)
    ok(answer.status === 404 && answer.headers.get('cache-control') === 'public, max-age=60', describe(answer))
    return describe(answer)
  })
}

// --- Sign-in pages ----------------------------------------------------------------------------------

// The titles and the no-referrer rule (the three pages that take a one-time link in their address).
const SIGN_IN_PAGES = [
  { path: adminPath('login'), title: 'Sign in', noReferrer: false },
  { path: adminPath('invite'), title: 'Accept invite | Admin', noReferrer: true },
  { path: adminPath('reset-password'), title: 'Reset password | Admin', noReferrer: true },
  { path: adminPath('confirm-email'), title: 'Confirm your email | Admin', noReferrer: true },
]
for (const page of SIGN_IN_PAGES) {
  await check(`${page.path} answers 200, titled "${page.title}", noindex${page.noReferrer ? ', no-referrer' : ''}`, async () => {
    const answer = await get(page.path)
    ok(answer.status === 200 && titleOf(answer) === page.title, describePage(answer))
    ok(/<meta name="robots" content="noindex/.test(answer.body), 'no noindex robots <meta>')
    if (page.noReferrer) ok(/<meta name="referrer" content="no-referrer"/.test(answer.body), 'no no-referrer <meta>')
    return describe(answer)
  })
}

// --- The admin and the builders: every address in the route tables ---------------------------------

/** An address for a pattern, with a real id where there is one (else an id nothing has). */
const NO_SUCH_ID = '999999999'
const plugin = config.plugins?.[0]?.name ?? null
function addressFor(pattern: string): { path: string; real: boolean } {
  const kind = pattern.startsWith('pets/') ? ids.pet : pattern.startsWith('pages/') ? ids.page : pattern.startsWith('media/') ? ids.media : pattern.startsWith('theme/') ? ids.theme : null
  const needsId = pattern.includes('[id]')
  const needsPlugin = pattern.includes('[plugin]')
  const real = (!needsId || kind !== null) && (!needsPlugin || plugin !== null)
  return { path: examplePath(pattern, { id: String(kind ?? NO_SUCH_ID), plugin: plugin ?? 'no-such-plugin' }), real }
}

type Asked = { path: string; title?: string; redirect?: string; real: boolean }
const adminAsked: Asked[] = ADMIN_ROUTERS.flatMap(({ base, routes }) =>
  routes.map((route) => {
    const { path, real } = addressFor(route.pattern)
    const full = adminPath([base, path].filter(Boolean).join('/'))
    return isRedirectRoute(route) ? { path: full, redirect: adminPath(route.redirect), real } : { path: full, title: 'title' in route ? route.title : undefined, real }
  }),
)
// The builders: a page's id, and the site's own password-reset email (every site has both).
const editorAsked: Asked[] = EDITOR_ROUTES.map((route) => {
  const path = editorPath(examplePath(route.pattern, { id: route.pattern.startsWith('email/') ? 'password-reset' : String(ids.page ?? 1) }))
  return { path, title: route.title, real: true }
})

await check(`signed out, the ${adminAsked.length} admin addresses of the route table lead to the sign-in page`, async () => {
  const wrong: string[] = []
  for (const asked of adminAsked) {
    const answer = await get(asked.path)
    const to = redirectOf(answer)?.to
    // An older address sends people on before anything asks who they are; where it leads asks.
    if (to !== loginPath() && !(asked.redirect !== undefined && to === asked.redirect)) wrong.push(`${asked.path}: ${describePage(answer)}`)
  }
  ok(!wrong.length, wrong.join('; '))
})

await check(`signed out, the ${editorAsked.length} builder addresses lead to the sign-in page and back`, async () => {
  const wrong: string[] = []
  for (const asked of editorAsked) {
    const answer = await get(asked.path)
    // The theme preview only ever shows inside the theme editor, so that is where it sends people.
    const back = asked.path === editorPath('theme-preview') ? adminPath('theme') : asked.path
    if (redirectOf(answer)?.to !== loginPath(back)) wrong.push(`${asked.path}: ${describePage(answer)}`)
  }
  ok(!wrong.length, wrong.join('; '))
})

// An address no pattern matches. Under /admin the layout asks for a session first; the builders
// answer "not found" to anyone, as they do for an id that cannot be one.
const UNKNOWN_ADMIN = [`${unknown}`, `pets/${ids.pet ?? 1}/${unknown}`, `settings/${unknown}`, `email/${unknown}`, `authentication/${unknown}`, `login/${unknown}`].map((path) => adminPath(path))
const UNKNOWN_EDITOR = ['', `${ids.page ?? 1}/${unknown}`, `email/password-reset/${unknown}`, 'email', 'abc', 'email/0'].map((path) => editorPath(path))

await check('signed out, an unknown address under /admin leads to the sign-in page', async () => {
  const wrong: string[] = []
  for (const path of UNKNOWN_ADMIN) {
    const answer = await get(path)
    if (redirectOf(answer)?.to !== loginPath()) wrong.push(`${path}: ${describePage(answer)}`)
  }
  ok(!wrong.length, wrong.join('; '))
})

await check('an unknown address or id under /edit is "not found", with noindex', async () => {
  const wrong: string[] = []
  for (const path of UNKNOWN_EDITOR) {
    const answer = await get(path)
    if (!isNotFound(answer) || redirectOf(answer) || !/<meta name="robots" content="noindex/.test(answer.body)) wrong.push(`${path}: ${describePage(answer)}`)
  }
  ok(!wrong.length, wrong.join('; '))
})

await check('/setup signed out leads to the sign-in page and back, or shows the setup of a site with no account', async () => {
  const answer = await get(setupPath())
  const redirect = redirectOf(answer)
  ok(answer.status === 200 && titleOf(answer) === 'Set up your site | Setup' && (!redirect || redirect.to === loginPath(setupPath())), describePage(answer))
  return redirect ? `${redirect.how} to ${redirect.to}` : 'the setup page'
})

// --- Signed in ---------------------------------------------------------------------------------------

const email = process.env.SEED_ADMIN_EMAIL?.trim()
const password = process.env.SEED_ADMIN_PASSWORD
if (isDemo() || !email || !password) {
  console.log(`SKIP  the signed-in checks (${isDemo() ? 'demo mode has no password sign-in' : 'set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD to an admin of this site to run them'})`)
} else {
  let cookie = ''
  await check('the seeded admin signs in over HTTP', async () => {
    const response = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL, 'user-agent': USER_AGENT },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(60_000),
    })
    const body = await response.text()
    cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ')
    ok(response.status === 200 && cookie, `${response.status}: ${body.slice(0, 200)}`)
    ok(!/twoFactorRedirect/.test(body), 'this account has two-factor sign-in, which cannot be finished over HTTP: use an admin without it')
  })

  if (cookie) {
    await check(`signed in, the ${adminAsked.length} admin addresses show their screen with its title`, async () => {
      const wrong: string[] = []
      for (const asked of adminAsked) {
        const answer = await get(asked.path, cookie)
        const redirect = redirectOf(answer)
        const title = titleOf(answer)
        if (asked.redirect !== undefined) {
          // An older address that only sends people on.
          if (redirect?.to !== asked.redirect) wrong.push(`${asked.path}: ${describePage(answer)}`)
        } else if (!asked.real) {
          if (!isNotFound(answer)) wrong.push(`${asked.path} (no such id): ${describePage(answer)}`)
        } else if (
          answer.status !== 200 ||
          isNotFound(answer) ||
          hasServerError(answer) ||
          // Only the dashboard sends anyone on: an admin of a site whose guided setup is not finished.
          (redirect && !(asked.path === adminPath() && redirect.to === setupPath())) ||
          // "<screen> | <site name> admin"; a plugin screen names itself.
          !(asked.title !== undefined ? title?.startsWith(`${asked.title} | `) : title && !title.startsWith('Not found')) ||
          !title?.endsWith(' admin')
        ) {
          wrong.push(`${asked.path}: ${describePage(answer)}`)
        }
      }
      ok(!wrong.length, wrong.join('; '))
    })

    await check(`signed in, the ${editorAsked.length} builder addresses show their screen with its title`, async () => {
      const wrong: string[] = []
      for (const asked of editorAsked) {
        const answer = await get(asked.path, cookie)
        if (answer.status !== 200 || isNotFound(answer) || hasServerError(answer) || redirectOf(answer) || titleOf(answer) !== asked.title || !/<meta name="robots" content="noindex/.test(answer.body)) {
          wrong.push(`${asked.path}: ${describePage(answer)}`)
        }
      }
      ok(!wrong.length, wrong.join('; '))
    })

    await check('signed in, an unknown id or address under /admin is "not found"', async () => {
      const wrong: string[] = []
      const unknownIds = ['pets', 'pages', 'media', 'theme'].flatMap((kind) => [`${kind}/${NO_SUCH_ID}`, `${kind}/abc`]).map((path) => adminPath(path))
      for (const path of [...unknownIds, adminPath(`plugins/${unknown}`), ...(plugin ? [adminPath(`plugins/${plugin}/${unknown}`)] : [])]) {
        const answer = await get(path, cookie)
        if (!isNotFound(answer) || redirectOf(answer)) wrong.push(`${path}: ${describePage(answer)}`)
      }
      for (const path of UNKNOWN_ADMIN) {
        const answer = await get(path, cookie)
        if (!isNotFound(answer) || redirectOf(answer) || !titleOf(answer)?.startsWith('Not found | ')) wrong.push(`${path}: ${describePage(answer)}`)
      }
      ok(!wrong.length, wrong.join('; '))
    })

    await check('signed in, a page or an email template that does not exist is "not found" in the builders', async () => {
      const wrong: string[] = []
      for (const path of [NO_SUCH_ID, `${NO_SUCH_ID}/preview`, `email/${NO_SUCH_ID}`].map((path) => editorPath(path))) {
        const answer = await get(path, cookie)
        if (!isNotFound(answer) || redirectOf(answer)) wrong.push(`${path}: ${describePage(answer)}`)
      }
      ok(!wrong.length, wrong.join('; '))
    })

    await check('signed in, the query string reaches a screen behind the router', async () => {
      // The Account page words a sign-in provider's error from ?error=; the pets list reads its filters.
      const account = await get(`${adminPath('account')}?error=${unknown}`, cookie)
      ok(account.status === 200 && !isNotFound(account) && titleOf(account)?.startsWith('Account | '), describePage(account))
      const pets = await get(`${adminPath('pets')}?status=adopted&q=${unknown}`, cookie)
      ok(pets.status === 200 && titleOf(pets)?.startsWith('Pets | ') && pets.body.includes(unknown), `${describePage(pets)}; the search text is not in the page`)
    })

    // Ends the session this script opened.
    await fetch(`${BASE_URL}/api/auth/sign-out`, { method: 'POST', headers: { cookie, origin: BASE_URL, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(60_000) }).catch(() => {})
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll route checks passed.')
process.exit(failures ? 1 : 0)
