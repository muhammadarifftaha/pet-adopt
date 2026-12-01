// Checks of demo mode (PET_ADOPT_DEMO=1, src/lib/demo.ts) that need no database server, no bucket and
// no other service, so CI runs them anywhere:
//
//   pnpm --filter @pet-adopt/web check:demo
//
// The package script switches the demo on. It refuses to run while DATABASE_URL, DATABASE_AUTH_TOKEN
// or an S3_* setting is present (empty values are fine): the demo would refuse them too. It does not
// load .env. Throwaway copies go to the system's temporary folder (TMPDIR) and are deleted on the way
// out.
//
// Covered: the switch and its refusals (isDemo, demoProblem, demoResetMinutes, notInDemo), the
// throwaway database and memory storage, a fresh copy's content, a forced reset that drops an edit,
// one rebuild for many callers, a transaction kept on its copy across a reset, a failed fill (the
// copy in use is kept; with none, the next call tries again), `next build` creating nothing, and the
// switch off taking the usual path. Sessions and locked actions are checked by the sections other
// agents add below (see .claude/demo/notes/).
//
// One line per check; exits 1 when any fails.
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Next's server runtime sets this before any of its modules load; the session checks below run
// actions in a Next request scope, so it is set here, before the first dynamic import.
;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage

let failures = 0
let section = ''
async function check(name: string, fn: () => Promise<string | void> | string | void) {
  try {
    const detail = await fn()
    console.log(`PASS  ${section}${name}${detail ? `  (${detail})` : ''}`)
  } catch (error) {
    failures++
    console.log(`FAIL  ${section}${name}  (${error instanceof Error ? error.message : String(error)})`)
  }
}
function ok(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg)
}
function begin(name: string) {
  section = `${name}: `
  console.log(`\n${name}`)
}
async function rejects(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('it did not fail')
}
/** Sets process.env values for the length of `fn` (undefined removes one), then puts them back. */
async function withEnv<T>(values: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  const apply = (next: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  apply(values)
  try {
    return await fn()
  } finally {
    apply(before)
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// ---- The environment ----------------------------------------------------------------------------

const { demoProblem, demoResetEvery, demoResetMinutes, DEMO_ACCOUNT, isDemo, notInDemo, assertNotDemo } = await import('../src/lib/demo')

if (!isDemo()) {
  console.error('check:demo needs PET_ADOPT_DEMO=1 (the package script sets it): pnpm --filter @pet-adopt/web check:demo')
  process.exit(1)
}
const startProblem = demoProblem()
if (startProblem) {
  console.error(`check:demo runs without a real database or bucket. ${startProblem}`)
  console.error('Set them to empty strings for this run, for example: DATABASE_URL= S3_BUCKET= pnpm --filter @pet-adopt/web check:demo')
  process.exit(1)
}

const { failDemoFillForChecks } = await import('../src/server/demo-site')
const { closeDatabase, demoCopyFile, expireDemoCopyForChecks, getDatabase, resolveDatabaseUrl, DEFAULT_SQLITE_URL } = await import('../src/db/client')
const { getStorage } = await import('../src/server/storage')
const { getSettings } = await import('../src/server/settings')
const { isSetupDone } = await import('../src/server/setup')
const { savePet } = await import('../src/server/pets')
const { listTimeline } = await import('../src/server/pet-timeline')
const { getPluginStorageStatus } = await import('../src/plugins/storage')
const { UserError } = await import('../src/server/result')
const { hashPassword, verifyPassword } = await import('better-auth/crypto')
const { getAuth } = await import('../src/server/auth')
const { and, count, eq } = await import('drizzle-orm')

const tmp = os.tmpdir()
const ownFiles = () => readdirSync(tmp).filter((name) => name.startsWith(`pet-adopt-demo-${process.pid}-`) && name.endsWith('.db'))

async function petNamed(slug: string) {
  const { db, t } = await getDatabase()
  const [pet] = await db.select({ id: t.pets.id, name: t.pets.name }).from(t.pets).where(eq(t.pets.slug, slug)).limit(1)
  return pet ?? null
}
async function demoAccount() {
  const { db, t } = await getDatabase()
  const [user] = await db.select().from(t.users).where(eq(t.users.email, DEMO_ACCOUNT.email)).limit(1)
  return user ?? null
}
async function anyPictureName(): Promise<string> {
  const { db, t } = await getDatabase()
  const [row] = await db.select({ filename: t.media.filename }).from(t.media).limit(1)
  ok(row?.filename, 'the copy has no pictures')
  return row.filename
}

// ---- The switch (pure) ---------------------------------------------------------------------------

begin('The switch')

await check('isDemo is off by default and for anything but "1"', () => {
  for (const value of [undefined, '', '0', 'true', 'yes', 'on', '2', '01', 'demo']) {
    ok(!isDemo({ PET_ADOPT_DEMO: value }), `PET_ADOPT_DEMO=${JSON.stringify(value)} switched it on`)
  }
  ok(isDemo({ PET_ADOPT_DEMO: '1' }) && isDemo({ PET_ADOPT_DEMO: ' 1 ' }), '"1" did not switch it on')
})

await check('demoProblem refuses each setting that points at real data', () => {
  const settings = ['DATABASE_URL', 'DATABASE_AUTH_TOKEN', 'S3_BUCKET', 'S3_ENDPOINT', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_FORCE_PATH_STYLE', 'S3_PREFIX']
  for (const name of settings) {
    const problem = demoProblem({ PET_ADOPT_DEMO: '1', [name]: 'x' })
    ok(problem?.includes(name), `${name} was not refused (${problem})`)
  }
  const both = demoProblem({ PET_ADOPT_DEMO: '1', DATABASE_URL: 'postgres://db/site', S3_BUCKET: 'site' })
  ok(both?.includes('DATABASE_URL, S3_BUCKET are set'), `two settings: ${both}`)
  return `${settings.length} settings`
})

await check('demoProblem ignores empty settings, unrelated ones and the switch off', () => {
  ok(demoProblem({ PET_ADOPT_DEMO: '1' }) === null, 'refused a clean demo')
  ok(demoProblem({ PET_ADOPT_DEMO: '1', DATABASE_URL: '', S3_BUCKET: '   ', DATABASE_AUTH_TOKEN: '' }) === null, 'refused empty settings')
  ok(demoProblem({ PET_ADOPT_DEMO: '1', BETTER_AUTH_SECRET: 'x'.repeat(40), SMTP_HOST: 'mail', DATABASE_URL_X: 'y', MY_S3_BUCKET: 'z' }) === null, 'refused an unrelated setting')
  ok(demoProblem({ DATABASE_URL: 'postgres://db/site', S3_BUCKET: 'site' }) === null, 'refused a real site (switch off)')
})

await check('demoResetMinutes defaults to 60 and accepts whole minutes from 1 to 1440', () => {
  const cases: Array<[string | undefined, number]> = [[undefined, 60], ['', 60], ['1', 1], [' 15 ', 15], ['1440', 1440], ['0', 60], ['1441', 60], ['-5', 60], ['1.5', 60], ['abc', 60]]
  for (const [value, expected] of cases) {
    const got = demoResetMinutes({ DEMO_RESET_MINUTES: value })
    ok(got === expected, `DEMO_RESET_MINUTES=${JSON.stringify(value)} gave ${got}, expected ${expected}`)
  }
})

await check('demoResetEvery says the period in words', () => {
  const cases: Array<[number, string]> = [[60, 'every hour'], [1, 'every minute'], [120, 'every 2 hours'], [90, 'every 90 minutes'], [30, 'every 30 minutes'], [1440, 'every 24 hours']]
  for (const [minutes, expected] of cases) ok(demoResetEvery(minutes) === expected, `${minutes}: "${demoResetEvery(minutes)}"`)
  ok(demoResetEvery() === demoResetEvery(demoResetMinutes()), 'the default is not DEMO_RESET_MINUTES')
})

await check('notInDemo is a UserError that names what is off; assertNotDemo throws only in the demo', async () => {
  const error = notInDemo('Changing the password', 'every visitor shares this account')
  ok(error instanceof UserError, 'not a UserError (actions would hide its message)')
  ok(error.message === 'Changing the password is turned off in the demo: every visitor shares this account. Install Pet Adopt to try it on your own site.', error.message)
  ok(/^Uploading is turned off in the demo\. /.test(notInDemo('Uploading').message), notInDemo('Uploading').message)
  ok(throws(() => assertNotDemo('Uploading')) instanceof UserError, 'assertNotDemo did not throw with the switch on')
  await withEnv({ PET_ADOPT_DEMO: undefined }, () => assertNotDemo('Uploading'))
})

function throws(fn: () => void): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  return null
}

// ---- The throwaway database and storage ----------------------------------------------------------

begin('Throwaway database')

await check('the database is a fresh SQLite file in the temporary folder', () => {
  const { dialect, url } = resolveDatabaseUrl()
  ok(dialect === 'sqlite', `dialect ${dialect}`)
  const file = url.replace(/^file:/, '')
  ok(path.dirname(file) === tmp, `${file} is not in ${tmp}`)
  ok(new RegExp(`^pet-adopt-demo-${process.pid}-[0-9a-f]{12}\\.db$`).test(path.basename(file)), `unexpected name ${path.basename(file)}`)
  return path.basename(file)
})

await check('with DATABASE_URL or an S3_ setting present, the database and the storage refuse', async () => {
  await withEnv({ DATABASE_URL: 'postgres://example.invalid/site' }, async () => {
    ok(throws(() => resolveDatabaseUrl()), 'resolveDatabaseUrl used it')
    const error = await rejects(getDatabase())
    ok(error instanceof Error && error.message.includes('DATABASE_URL'), `getDatabase: ${String(error)}`)
  })
  await withEnv({ S3_BUCKET: 'site' }, async () => {
    const error = await rejects(getStorage())
    ok(error instanceof Error && error.message.includes('S3_BUCKET'), `getStorage: ${String(error)}`)
  })
  ok(ownFiles().length === 0, `files were made: ${ownFiles().join(', ')}`)
})

await check('`next build` creates no file and gets the missing-database error the build fallback expects', async () => {
  await withEnv({ NEXT_PHASE: 'phase-production-build' }, async () => {
    const error = (await rejects(getDatabase())) as { code?: string }
    ok(error?.code === 'SQLITE_CANTOPEN', `got ${String(error)}`)
  })
  ok(ownFiles().length === 0, `files were made: ${ownFiles().join(', ')}`)
})

await check('the storage is in memory and never asks for S3_* settings', async () => {
  const storage = await getStorage()
  ok(storage.describe() === 'memory (demo)', storage.describe())
  await storage.put('check-demo-file.png', Buffer.from('hello'), 'image/png')
  const file = await storage.get('check-demo-file.png')
  ok(file?.body.toString() === 'hello' && file.contentType === 'image/png', 'did not read back what it wrote')
  ok(await storage.exists('check-demo-file.png'), 'exists() said no')
  await storage.delete('check-demo-file.png')
  ok(!(await storage.exists('check-demo-file.png')) && (await storage.get('check-demo-file.png')) === null, 'still there after delete')
  ok(await rejects(storage.put('../escape.png', Buffer.from('x'), 'image/png')), 'accepted an unsafe key')
})

// ---- A fresh copy ----------------------------------------------------------------------------------

begin('A fresh copy')

// Replaced copies are deleted 50 ms after a reset here, not 30 s (no copy exists yet, so nothing expires).
expireDemoCopyForChecks({ retireAfterMs: 50 })
const started = performance.now()
await check('the first getDatabase() opens and fills a copy', async () => {
  await getDatabase()
  const file = demoCopyFile()
  ok(file && existsSync(file), `no file (${file})`)
  return `${path.basename(file)} in ${Math.round(performance.now() - started)} ms`
})

await check('the demo account: one admin with a confirmed email and a password nobody knows', async () => {
  const { db, t } = await getDatabase()
  const [{ n }] = await db.select({ n: count() }).from(t.users)
  ok(n === 1, `${n} accounts`)
  const user = await demoAccount()
  ok(user, `no ${DEMO_ACCOUNT.email}`)
  ok(user.name === DEMO_ACCOUNT.name && user.role === 'admin' && user.emailVerified === true, `name ${user.name}, role ${user.role}, confirmed ${user.emailVerified}`)
  ok(!user.archivedAt && !user.deleteAfter && !user.twoFactorEnabled, 'archived, leaving or with two-factor')
  const [credential] = await db.select({ password: t.accounts.password }).from(t.accounts).where(and(eq(t.accounts.userId, user.id), eq(t.accounts.providerId, 'credential')))
  ok(credential?.password, 'no password (the Users screen would call it invited)')
  for (const guess of ['', 'demo', 'password', DEMO_ACCOUNT.email]) {
    ok(!(await verifyPassword({ hash: credential.password, password: guess })), `the password is "${guess}"`)
  }
})

await check('the account’s password is hashed the way Better Auth checks it', async () => {
  const ctx = await (await getAuth()).$context
  ok(await ctx.password.verify({ hash: await hashPassword('a demo check'), password: 'a demo check' }), 'Better Auth does not read this hash format')
})

await check('the guided setup is done and the sample settings are in', async () => {
  ok(await isSetupDone(), 'the setup would open')
  const settings = await getSettings()
  ok(settings.siteName === 'Happy Tails Rescue', `site name ${settings.siteName}`)
  ok(settings.nav.length === 2 && settings.footerText === 'Adopt, do not shop.', 'menu or footer missing')
  // No role must set up two-factor: visitors could not (the demo refuses it) and would be stuck.
  const { db, t } = await getDatabase()
  const [row] = await db.select({ roles: t.siteSettings.twoFactorRoles }).from(t.siteSettings).limit(1)
  ok(row && row.roles.length === 0, `two-factor required for ${row?.roles.join(', ')}`)
})

await check('six sample pets, the system pages and a live About page', async () => {
  const { db, t } = await getDatabase()
  const pets = await db.select({ slug: t.pets.slug }).from(t.pets)
  ok(pets.length === 6, `${pets.length} pets`)
  const pages = await db.select({ id: t.pages.id, slug: t.pages.slug, status: t.pages.status, archivedAt: t.pages.archivedAt }).from(t.pages)
  for (const [id, slug] of [[1, 'home'], [2, 'pets'], [3, 'pet-page']] as const) {
    ok(pages.some((page) => page.id === id && page.slug === slug), `no ${slug} at id ${id}`)
  }
  const about = pages.find((page) => page.slug === 'about')
  ok(about?.status === 'published' && !about.archivedAt, `About: ${about ? about.status : 'missing'}`)
  return pets.map((pet) => pet.slug).join(', ')
})

await check('every picture is readable from the memory storage, with its preview', async () => {
  const { db, t } = await getDatabase()
  const media = await db.select({ filename: t.media.filename }).from(t.media)
  ok(media.length === 6, `${media.length} pictures`)
  const storage = await getStorage()
  for (const { filename } of media) {
    const file = await storage.get(filename)
    ok(file && file.body.byteLength > 1000 && file.contentType === 'image/png', `${filename}: ${file ? `${file.body.byteLength} bytes, ${file.contentType}` : 'missing'}`)
    ok(await storage.exists(filename.replace(/\.[a-z]+$/, '.thumb.webp')), `${filename}: no preview`)
  }
})

await check('pet timeline updates on Mochi and Biscuit', async () => {
  const mochi = await petNamed('mochi')
  const biscuit = await petNamed('biscuit')
  ok(mochi && biscuit, 'pets missing')
  const [a, b] = await Promise.all([listTimeline(mochi.id), listTimeline(biscuit.id)])
  ok(a.length === 3 && b.length === 2, `${a.length} and ${b.length} updates`)
  ok(a.some((entry) => entry.photos.length === 1), 'no update with a photo')
})

await check('plugin tables are set up and their email templates are in', async () => {
  const statuses = await getPluginStorageStatus()
  ok(statuses.length > 0 && statuses.every((status) => status.ready), statuses.map((s) => `${s.plugin}: ${s.problem ?? 'ready'}`).join('; '))
  const { db, t } = await getDatabase()
  const [{ n }] = await db.select({ n: count() }).from(t.emailTemplates)
  ok(n > 0, 'no email templates')
  return statuses.map((status) => status.plugin).join(', ')
})

await check('the data layer works on the copy (a pet edit reads back)', async () => {
  const mochi = await petNamed('mochi')
  ok(mochi, 'no Mochi')
  await savePet(mochi.id, { name: 'Mochi (edited)' })
  ok((await petNamed('mochi'))?.name === 'Mochi (edited)', 'the edit did not read back')
})

// ---- Resets --------------------------------------------------------------------------------------

begin('Resets')

await check('a forced reset gives a fresh copy in a new file and drops the edit', async () => {
  const before = demoCopyFile()
  const accountBefore = (await demoAccount())?.id
  const picture = await anyPictureName()
  expireDemoCopyForChecks()
  await getDatabase()
  const after = demoCopyFile()
  ok(after && after !== before && existsSync(after), `file ${before} -> ${after}`)
  ok((await petNamed('mochi'))?.name === 'Mochi', `Mochi is "${(await petNamed('mochi'))?.name}"`)
  const account = await demoAccount()
  ok(account && account.id !== accountBefore, 'the account was not made again')
  ok(await (await getStorage()).exists(picture), 'the previous copy’s pictures went at once (cached pages still show them)')
  await sleep(300)
  ok(before && !existsSync(before) && !existsSync(`${before}-wal`) && !existsSync(`${before}-shm`), `the old copy is still on disk: ${before}`)
  return `${path.basename(before!)} -> ${path.basename(after)}`
})

await check('files of two copies ago are gone; the previous copy’s stay readable', async () => {
  const storage = await getStorage()
  await storage.put('check-demo-older.png', Buffer.from('older'), 'image/png')
  expireDemoCopyForChecks()
  await getDatabase()
  await storage.put('check-demo-previous.png', Buffer.from('previous'), 'image/png')
  ok(await storage.exists('check-demo-older.png'), 'the previous copy’s file went at once')
  expireDemoCopyForChecks()
  await getDatabase()
  ok(!(await storage.exists('check-demo-older.png')), 'a file of two copies ago is still kept')
  ok(await storage.exists('check-demo-previous.png'), 'the previous copy’s file went too early')
})

await check('the sample pictures get the same names in every copy (any instance can serve them)', async () => {
  const names = async () => {
    const { db, t } = await getDatabase()
    return (await db.select({ id: t.media.id, filename: t.media.filename }).from(t.media).orderBy(t.media.id)).map((row) => `${row.id}:${row.filename}`)
  }
  const first = await names()
  ok(first.every((entry) => /^\d+:demo-\d+-[0-9a-f]{24}\.png$/.test(entry)), `names: ${first.join(', ')}`)
  expireDemoCopyForChecks()
  await getDatabase()
  const second = await names()
  ok(JSON.stringify(first) === JSON.stringify(second), `${first.join(', ')} then ${second.join(', ')}`)
  const storage = await getStorage()
  for (const entry of second) ok(await storage.exists(entry.split(':')[1]), `${entry} is not stored`)
  ok((await storage.get(second[0].split(':')[1]))?.contentType === 'image/png', 'wrong content type')
})

await check('many callers after the deadline share one rebuild', async () => {
  const before = demoCopyFile()
  expireDemoCopyForChecks()
  const databases = await Promise.all(Array.from({ length: 8 }, () => getDatabase()))
  const after = demoCopyFile()
  ok(after !== before, 'no rebuild')
  ok(new Set(databases).size === 1, `${new Set(databases).size} different copies handed out`)
  await sleep(300)
  ok(ownFiles().length === 1, `files on disk: ${ownFiles().join(', ')}`)
})

await check('a transaction stays on its copy when the deadline passes during it', async () => {
  const { withTransaction } = await getDatabase()
  const before = demoCopyFile()
  await withTransaction(async () => {
    expireDemoCopyForChecks()
    const inside = await getDatabase()
    ok(demoCopyFile() === before, 'a rebuild ran inside the transaction')
    const [{ n }] = await inside.db.select({ n: count() }).from(inside.t.pets)
    ok(n === 6, `${n} pets inside`)
  })
  await getDatabase()
  ok(demoCopyFile() !== before, 'the deadline was forgotten after the transaction')
})

await check('a failed fill keeps the copy in use (and its pictures), and tries again later', async () => {
  const mochi = await petNamed('mochi')
  ok(mochi, 'no Mochi')
  await savePet(mochi.id, { name: 'Mochi (kept)' })
  const before = demoCopyFile()
  const picture = await anyPictureName()
  failDemoFillForChecks(true)
  try {
    expireDemoCopyForChecks()
    await getDatabase()
  } finally {
    failDemoFillForChecks(false)
  }
  ok(demoCopyFile() === before, 'the copy in use was replaced by a failed one')
  ok((await petNamed('mochi'))?.name === 'Mochi (kept)', 'the copy in use lost its edit')
  ok(await (await getStorage()).exists(picture), 'the copy in use lost its pictures')
  ok(ownFiles().length === 1, `files on disk: ${ownFiles().join(', ')}`)
  // Tried again on the next call after the deadline.
  expireDemoCopyForChecks()
  await getDatabase()
  ok(demoCopyFile() !== before && (await petNamed('mochi'))?.name === 'Mochi', 'the retry did not make a fresh copy')
})

await check('a failed first copy is tried again by the next call', async () => {
  await closeDatabase()
  failDemoFillForChecks(true)
  try {
    ok(await rejects(getDatabase()), 'the failed fill was not reported')
  } finally {
    failDemoFillForChecks(false)
  }
  ok(ownFiles().length === 0, `the failed copy was left on disk: ${ownFiles().join(', ')}`)
  await getDatabase()
  ok((await demoAccount()) && (await petNamed('mochi')), 'the retry did not fill a copy')
})

await check('Better Auth first on a cold instance (as a session lookup is) fills the copy without waiting on itself', async () => {
  await closeDatabase()
  const auth = await Promise.race([getAuth(), sleep(60_000).then(() => null)])
  ok(auth, 'getAuth() did not finish within a minute (the fill waits for Better Auth, which waits for the fill)')
  ok(await demoAccount(), 'no demo account after getAuth()')
  const ctx = await auth.$context
  ok(await ctx.internalAdapter.findUserByEmail(DEMO_ACCOUNT.email), 'Better Auth does not see the demo account')
})

await check('after a reset Better Auth is built on the new copy', async () => {
  expireDemoCopyForChecks()
  await getDatabase()
  const ctx = await (await getAuth()).$context
  const found = await ctx.internalAdapter.findUserByEmail(DEMO_ACCOUNT.email)
  ok(found?.user.id === (await demoAccount())?.id, 'Better Auth still reads the previous copy')
})

await check('closeDatabase deletes the copy and empties the pictures', async () => {
  await sleep(300)
  const file = demoCopyFile()
  const picture = await anyPictureName()
  await closeDatabase()
  ok(file && !existsSync(file), `${file} is still there`)
  ok(!(await (await getStorage()).exists(picture)), 'pictures are still there')
  ok(ownFiles().length === 0, `files on disk: ${ownFiles().join(', ')}`)
})

// ---- The switch off ------------------------------------------------------------------------------

begin('Switch off')

await check('without PET_ADOPT_DEMO the usual database and storage settings apply', async () => {
  await withEnv({ PET_ADOPT_DEMO: undefined, DATABASE_URL: undefined, S3_BUCKET: undefined }, async () => {
    const resolved = resolveDatabaseUrl()
    ok(resolved.url === DEFAULT_SQLITE_URL, `got ${resolved.url}`)
    const error = await rejects(getStorage())
    ok(error instanceof Error && /S3_BUCKET/.test(error.message), `getStorage: ${String(error)}`)
    ok(demoCopyFile() === null, 'demoCopyFile answered outside the demo')
  })
  await withEnv({ PET_ADOPT_DEMO: undefined, DATABASE_URL: 'postgres://example.invalid/site' }, () => {
    ok(resolveDatabaseUrl().dialect === 'pg', 'DATABASE_URL was not used')
  })
})

// ---- More sections (merged by the verification stage from .claude/demo/notes/*.md) -------------------

// ---- The banner and search engines (demo-chrome) --------------------------------------------------

begin('Banner and search engines')
{
  const seo = await import('../src/lib/seo')
  const wording = await import('../src/components/demo/wording')
  const React = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { SiteDemoBanner } = await import('../src/components/demo/SiteDemoBanner')
  const { DemoBanner } = await import('../src/components/demo/DemoBanner')

  await check('search engines are kept away in the demo, whatever SEARCH_INDEXING or VERCEL_ENV say', () => {
    ok(!seo.searchIndexingAllowed({ PET_ADOPT_DEMO: '1' }), 'the demo is indexed')
    ok(!seo.searchIndexingAllowed({ PET_ADOPT_DEMO: '1', VERCEL_ENV: 'production', SEARCH_INDEXING: 'on' }), 'the demo on Vercel production is indexed')
    ok(seo.searchIndexingAllowed({}) && seo.searchIndexingAllowed({ PET_ADOPT_DEMO: '0' }) && seo.searchIndexingAllowed({ PET_ADOPT_DEMO: 'true' }), 'a site with the switch off is no longer indexed')
    ok(JSON.stringify(seo.robotsFor()) === '{"index":false,"follow":false}', `robotsFor(): ${JSON.stringify(seo.robotsFor())}`)
  })
  await check('the banner says how often the demo resets (DEMO_RESET_MINUTES)', () => {
    const cases: Array<[number, string]> = [[60, 'every hour'], [1, 'every minute'], [120, 'every 2 hours'], [90, 'every 90 minutes']]
    for (const [minutes, want] of cases) ok(wording.resetPhrase(minutes) === want, `${minutes}: "${wording.resetPhrase(minutes)}"`)
    ok(wording.demoNotice(60) === 'This is the Pet Adopt demo. Changes are shared with other visitors and reset every hour.', wording.demoNotice(60))
  })
  await check('the banner and the sign-in page say the period in the same words (1 to 1440 minutes)', () => {
    for (let minutes = 1; minutes <= 1440; minutes++) {
      ok(wording.resetPhrase(minutes) === demoResetEvery(minutes), `${minutes}: banner "${wording.resetPhrase(minutes)}", sign-in "${demoResetEvery(minutes)}"`)
    }
  })
  await check('both banners draw the notice and the docs link, in a labelled region', () => {
    for (const html of [
      renderToStaticMarkup(React.createElement(SiteDemoBanner, { resetMinutes: 60 })),
      renderToStaticMarkup(React.createElement(SiteDemoBanner, { resetMinutes: 60, editor: true })),
      renderToStaticMarkup(React.createElement(DemoBanner, { resetMinutes: 60, besideSidebar: true })),
    ]) {
      ok(html.startsWith('<section aria-label="About this demo"'), html.slice(0, 80))
      ok(html.includes(wording.demoNotice(60)) && html.includes(`href="${wording.DEMO_DOCS_URL}"`), html)
    }
  })
}

// ---- Locked actions (demo-locks) ------------------------------------------------------------------

begin('Locked actions')
{
  const twoFactor = await import('../src/server/actions/two-factor')
  const emailChange = await import('../src/server/actions/email-change')
  const providers = await import('../src/server/actions/auth-providers')
  const email = await import('../src/server/actions/email')
  const emailTemplates = await import('../src/server/actions/email-templates')
  const media = await import('../src/server/actions/media')
  const agents = await import('../src/server/actions/agents')
  // The Instagram feed plugin reaches the app through host(): load the app's services first.
  await import('../src/plugins/host')
  const instagram = await import('@pet-adopt/plugin-instagram-feed/actions')
  const formBuilder = await import('@pet-adopt/plugin-form-builder/actions')
  // Each one refuses first, before the session, a counter or the database (no request scope here).
  const calls: Array<[string, () => Promise<{ ok: boolean; error?: string }>]> = [
    ['verifyTwoFactorAction', () => twoFactor.verifyTwoFactorAction({ code: '123456' })],
    ['startTwoFactorSetupAction', () => twoFactor.startTwoFactorSetupAction({ password: 'x' })],
    ['confirmTwoFactorSetupAction', () => twoFactor.confirmTwoFactorSetupAction({ code: '123456' })],
    ['disableTwoFactorAction', () => twoFactor.disableTwoFactorAction({ password: 'x' })],
    ['regenerateBackupCodesAction', () => twoFactor.regenerateBackupCodesAction({ password: 'x' })],
    ['saveTwoFactorRolesAction', () => twoFactor.saveTwoFactorRolesAction({ roles: [] })],
    ['resetUserTwoFactorAction', () => twoFactor.resetUserTwoFactorAction('someone')],
    ['requestEmailChangeAction', () => emailChange.requestEmailChangeAction({ email: 'new@example.com', password: 'x' })],
    ['cancelEmailChangeAction', () => emailChange.cancelEmailChangeAction()],
    ['confirmEmailChangeAction', () => emailChange.confirmEmailChangeAction({ token: 'not-a-token' })],
    ['requestEmailVerificationAction', () => emailChange.requestEmailVerificationAction()],
    ['saveAuthProviderAction', () => providers.saveAuthProviderAction(null, { name: 'X' })],
    ['deleteAuthProviderAction', () => providers.deleteAuthProviderAction(1)],
    ['startProviderSignInAction', () => providers.startProviderSignInAction({ provider: 'x' })],
    ['connectProviderAction', () => providers.connectProviderAction('x')],
    ['disconnectProviderAction', () => providers.disconnectProviderAction('x')],
    ['sendTestEmailAction', () => email.sendTestEmailAction('someone@example.com')],
    ['sendEmailTemplateTestAction', () => emailTemplates.sendEmailTemplateTestAction('test', {}, 'someone@example.com')],
    ['saveEmailSettingsAction', () => email.saveEmailSettingsAction({ host: '127.0.0.1' })],
    ['uploadMediaAction', () => media.uploadMediaAction(new FormData())],
    // A key would act as every visitor at once: the one demo account is shared.
    // (With the server's switch on: with it off the feature does not exist, see the next check.)
    ['createAgentKeyAction', () => withEnv({ MCP_ENABLED: '1' }, () => agents.createAgentKeyAction({ name: 'Laptop', password: 'x' }))],
    ['revokeAgentKeyAction', () => withEnv({ MCP_ENABLED: '1' }, () => agents.revokeAgentKeyAction('some-key'))],
    // A visitor's Meta app or token would put an account they chose on every visitor's pages.
    ['instagram saveAppKeysAction', () => instagram.saveAppKeysAction({ appId: '1234567890' })],
    ['instagram startAuthorizationAction', () => instagram.startAuthorizationAction()],
    ['instagram completeAuthorizationAction', () => instagram.completeAuthorizationAction({ code: 'x', state: 'y' })],
    ['instagram connectWithTokenAction', () => instagram.connectWithTokenAction({ token: 'not-a-token' })],
    ['instagram refreshFeedAction', () => instagram.refreshFeedAction()],
    ['instagram setPinnedPostsAction', () => instagram.setPinnedPostsAction({ ids: [] })],
    // A visitor's captcha keys would be sent to an outside service and put on every visitor's forms.
    ['form builder saveCaptchaSettingsAction', () => formBuilder.saveCaptchaSettingsAction({ provider: 'turnstile', siteKey: '1x00000000000000000000AA', secret: '1x0000000000000000000000000000000AA' })],
    ['form builder checkCaptchaKeysAction', () => formBuilder.checkCaptchaKeysAction('not-a-token')],
  ]
  for (const [name, call] of calls) {
    await check(`${name} is refused`, async () => {
      const result = await call()
      ok(!result.ok && /is turned off in the demo/.test(result.error ?? ''), `answered ${JSON.stringify(result)}`)
    })
  }
  await check('AI assistant keys: with the server\'s switch off the actions answer "Not found." and the Account page is told there is nothing', async () => {
    for (const result of [await agents.createAgentKeyAction({ name: 'Laptop', password: 'x' }), await agents.revokeAgentKeyAction('some-key')]) {
      ok(!result.ok && result.error === 'Not found.', `answered ${JSON.stringify(result)}`)
    }
  })
  await check('a public form answers with its thank-you and stores nothing', async () => {
    const forms = await import('@pet-adopt/plugin-form-builder/server')
    const { id } = await forms.createForm({ name: 'Demo check form', fields: [{ type: 'text', label: 'Your name', required: true }] })
    const form = await forms.getForm(id)
    const field = form!.fields[0].id
    const sent = await forms.submitResponse(id, { [field]: 'A visitor' }, { client: null })
    ok(sent.stored === null && sent.message.length > 0, `answered ${JSON.stringify(sent)}`)
    ok((await forms.listResponses(id)).total === 0, 'a response was stored')
    // Answers are still checked, so the form behaves as it would on a real site.
    let refused = false
    await forms.submitResponse(id, {}, { client: null }).catch(() => { refused = true })
    ok(refused, 'an empty required answer was accepted')
    await forms.deleteForm(id)
  })
  await check('getEmailSender is null in the demo, even with SMTP settings present', async () => {
    const { getEmailSender } = await import('../src/server/email')
    await withEnv({ SMTP_HOST: '127.0.0.1', SMTP_PORT: '1025', EMAIL_FROM: 'Demo <demo@example.com>', SMTP_SECURITY: 'none' }, async () => {
      ok((await getEmailSender()) === null, 'it returned a sender')
    })
  })
}

// ---- Sessions, the one-click admin and the Users screen (demo-access, demo-locks) ----------------

begin('Demo access')
{
  // A Next request scope for getSessionUser, the actions and the route (they read headers and
  // cookies). This uses Next 16.4 internals; if an upgrade breaks it, these checks fail to start
  // rather than pass. The refusals above do not depend on it.
  const { workUnitAsyncStorage } = await import('next/dist/server/app-render/work-unit-async-storage.external.js')
  const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external.js')
  const { createRequestStoreForAPI } = await import('next/dist/server/async-storage/request-store.js')
  const { DEMO_COOKIE } = await import('../src/lib/demo')
  const session = await import('../src/server/session')
  const authActions = await import('../src/server/actions/auth')
  const demoActions = await import('../src/server/actions/demo')
  const usersActions = await import('../src/server/actions/users')
  const resetActions = await import('../src/server/actions/password-reset')
  const route = await import('../src/app/api/auth/[...all]/route')

  /** Runs fn as a server action would (action phase), with this cookie header. Returns what it set. */
  async function inRequest<T>(cookie: string | null, fn: () => Promise<T>): Promise<{ value: T; setCookies: string[] }> {
    const headers: Record<string, string> = { 'x-forwarded-for': '192.0.2.10', origin: 'http://localhost:3000', host: 'localhost:3000' }
    if (cookie) headers.cookie = cookie
    let setCookies: string[] = []
    const store = createRequestStoreForAPI(
      { headers } as never,
      new URL('http://localhost:3000/admin/login') as never,
      { tags: [], expirationsByCacheKind: new Map() } as never,
      (cookies: string[]) => {
        setCookies = cookies
      },
      undefined as never,
      undefined,
    )
    // headers() and cookies() also need a work store; these are the fields they read for a request.
    const workStore = { route: '/check-demo', page: '/check-demo', isStaticGeneration: false, forceStatic: false, dynamicShouldError: false }
    const value = await workAsyncStorage.run(workStore as never, () => workUnitAsyncStorage.run(store as never, fn))
    return { value, setCookies }
  }
  const cookie = `${DEMO_COOKIE}=1`
  const refusal = /turned off in the demo/
  // A copy is open from here on: the switch-off checks below must reuse it, never open another file.
  await getDatabase()

  await check('the demo cookie signs in the demo account; no cookie or another value is signed out', async () => {
    const row = await demoAccount()
    ok(row, 'no demo account')
    const account = await session.demoAccount()
    ok(account?.id === row.id && account.signInMethod === 'demo' && account.role === 'admin', 'demoAccount does not read the demo account from this copy')
    ok((await inRequest(null, () => session.getSessionUser())).value === null, 'no cookie: signed in')
    ok((await inRequest(`${DEMO_COOKIE}=yes`, () => session.getSessionUser())).value === null, 'another cookie value: signed in')
    ok((await inRequest(cookie, () => session.getSessionUser())).value?.id === row.id, 'the demo cookie: not the demo account')
    ok((await inRequest(cookie, () => session.requirePermission('pets:edit'))).value.id === row.id, 'the demo admin fails requirePermission')
  })

  await check('Open the admin sets the cookie and logs the first visit only', async () => {
    const { db, t } = await getDatabase()
    const opened = async () => (await db.select().from(t.activityLog).where(eq(t.activityLog.summary, 'Opened the demo'))).length
    const before = await opened()
    const entered = await inRequest(null, () => demoActions.enterDemoAction())
    const set = entered.setCookies.find((c) => c.startsWith(`${DEMO_COOKIE}=`)) ?? ''
    ok(entered.value.ok, `enterDemoAction: ${JSON.stringify(entered.value)}`)
    ok(/^pet-adopt-demo=1;/.test(set) && /HttpOnly/i.test(set) && /SameSite=lax/i.test(set) && /Path=\//.test(set) && /Max-Age=86400/.test(set), `the demo cookie: ${set}`)
    ok((await opened()) === before + 1, 'opening the demo is not logged')
    // Every visitor is the admin and reads this log: the request's address (192.0.2.10) is not kept.
    const clients = (await db.select({ client: t.activityLog.client }).from(t.activityLog).where(eq(t.activityLog.summary, 'Opened the demo'))).map((row) => row.client)
    ok(clients.every((client) => client === null), `the log kept client addresses: ${JSON.stringify(clients)}`)
    ok((await inRequest(cookie, () => demoActions.enterDemoAction())).value.ok && (await opened()) === before + 1, 'a second press from the same browser is logged again')
    return set
  })

  await check('signing out clears the cookie', async () => {
    const out = await inRequest(cookie, () => authActions.signOutAction())
    const cleared = out.setCookies.find((c) => c.startsWith(`${DEMO_COOKIE}=`)) ?? ''
    ok(out.value.ok && /^pet-adopt-demo=;/.test(cleared) && /Max-Age=0/.test(cleared), `cleared: ${cleared}`)
  })

  await check('the password, picture and account deletion are refused; the display name is not', async () => {
    const r1 = await authActions.signInAction({ email: DEMO_ACCOUNT.email, password: 'any-password-123' })
    const r2 = await authActions.changePasswordAction({ currentPassword: 'x', newPassword: 'y' })
    const r3 = await authActions.uploadAvatarAction(new FormData())
    const r4 = await authActions.requestAccountDeletionAction({ password: 'x' })
    for (const [name, r] of [['signInAction', r1], ['changePasswordAction', r2], ['uploadAvatarAction', r3], ['requestAccountDeletionAction', r4]] as const) {
      ok(!r.ok && refusal.test(r.error), `${name}: ${JSON.stringify(r)}`)
    }
    const renamed = await inRequest(cookie, () => authActions.updateProfileAction({ name: 'Renamed demo admin' }))
    ok(renamed.value.ok, `updateProfileAction: ${JSON.stringify(renamed.value)}`)
    await inRequest(cookie, () => authActions.updateProfileAction({ name: DEMO_ACCOUNT.name }))
  })

  await check("Better Auth's HTTP routes: only get-session and sign-out", async () => {
    const call = (method: 'GET' | 'POST', where: string, extra: Record<string, string> = {}) =>
      (method === 'GET' ? route.GET : route.POST)(
        new Request(`http://localhost:3000/api/auth/${where}`, {
          method,
          headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', 'x-forwarded-for': '192.0.2.60', ...extra },
          body: method === 'POST' ? '{}' : undefined,
        }),
      )
    const httpSignIn = await call('POST', 'sign-in/email')
    ok(httpSignIn.status === 403 && ((await httpSignIn.json()) as { code?: string }).code === 'DEMO', `HTTP sign-in: ${httpSignIn.status}`)
    ok((await call('POST', 'change-password')).status === 403, 'HTTP change-password is not refused')
    for (const where of ['callback/google', 'update-user', 'sign-in/social', 'two-factor/enable', 'list-sessions']) {
      const status = (await call('POST', where)).status
      ok(status === 404, `${where} answered ${status}`)
    }
    ok((await call('GET', 'get-session')).status === 200, 'get-session is closed')
    const httpOut = await inRequest(cookie, () => call('POST', 'sign-out', { cookie }))
    ok(httpOut.value.status === 200 && httpOut.setCookies.some((c) => c.startsWith(`${DEMO_COOKIE}=;`) && /Max-Age=0/.test(c)), `HTTP sign-out: ${httpOut.value.status}, ${httpOut.setCookies.join(' | ')}`)
  })

  await check('the Users screen keeps the demo account to its name; other accounts change as usual', async () => {
    const as = <T,>(fn: () => Promise<T>) => inRequest(cookie, fn).then((answer) => answer.value)
    const demo = await demoAccount()
    ok(demo, 'no demo account')
    const created = await as(() => usersActions.createUserAction({ email: 'check-demo-editor@example.com', name: 'Check editor', role: 'editor', invite: true }))
    ok(created.ok, `createUserAction: ${JSON.stringify(created)}`)
    ok(created.data.invite && !created.data.invite.sent && created.data.invite.url.includes('/admin/invite?token='), `the invite is not a link to copy: ${JSON.stringify(created.data.invite)}`)
    const same = { name: DEMO_ACCOUNT.name, role: 'admin', email: DEMO_ACCOUNT.email }
    const renamed = await as(() => usersActions.updateUserAction(demo.id, { ...same, name: 'Renamed by check' }))
    ok(renamed.ok && (await demoAccount())?.name === 'Renamed by check', `renaming: ${JSON.stringify(renamed)}`)
    await as(() => usersActions.updateUserAction(demo.id, same))
    const refusedCalls: Array<[string, () => Promise<{ ok: boolean; error?: string }>]> = [
      ['a role change', () => usersActions.updateUserAction(demo.id, { ...same, role: 'editor' })],
      ['an email change', () => usersActions.updateUserAction(demo.id, { ...same, email: 'taken-over@example.com' })],
      ['a new password', () => usersActions.resetUserPasswordAction(demo.id, { password: 'a-new-password-1234' })],
      ['archiving', () => usersActions.archiveUserAction(demo.id)],
      ['deleting', () => usersActions.deleteUserAction(demo.id)],
      ['removing its picture', () => usersActions.removeUserAvatarAction(demo.id)],
      ['a reset link', () => resetActions.createResetLinkAction(demo.id)],
    ]
    for (const [what, call] of refusedCalls) {
      const result = await as(call)
      ok(!result.ok && /turned off in the demo: every visitor shares it/.test(result.error ?? ''), `${what}: ${JSON.stringify(result)}`)
    }
    const after = await demoAccount()
    ok(after && after.role === 'admin' && after.email === DEMO_ACCOUNT.email && !after.archivedAt, 'the demo account changed')
    const archived = await as(() => usersActions.archiveUserAction(created.data.id))
    const deleted = await as(() => usersActions.deleteUserAction(created.data.id))
    ok(archived.ok && deleted.ok, `another account: archive ${JSON.stringify(archived)}, delete ${JSON.stringify(deleted)}`)
    return `${refusedCalls.length} refusals`
  })

  await check('off the demo the cookie and the button do nothing', async () => {
    // A throwaway DATABASE_URL in case anything tried to open a database: it must reuse the open copy.
    const guard = path.join(tmp, `check-demo-${process.pid}-must-not-exist.db`)
    try {
      await withEnv({ PET_ADOPT_DEMO: undefined, DATABASE_URL: `file:${guard}` }, async () => {
        ok((await session.demoAccount()) === null, 'demoAccount answered off the demo')
        const entered = await inRequest(null, () => demoActions.enterDemoAction())
        ok(!entered.value.ok && !entered.setCookies.some((c) => c.startsWith(DEMO_COOKIE)), 'enterDemoAction did not refuse, or set a cookie')
        ok((await inRequest(cookie, () => session.getSessionUser())).value === null, 'the demo cookie signed someone in')
        const set = await inRequest(null, () => session.setDemoCookie().then(() => 'set', (e: Error) => e.message))
        ok(set.value !== 'set' && set.setCookies.length === 0, 'setDemoCookie did not refuse')
        const http = await route.POST(
          new Request('http://localhost:3000/api/auth/sign-in/email', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
            body: JSON.stringify({ email: 'nobody@example.test', password: 'x' }),
          }),
        )
        ok(http.status === 401, `the HTTP sign-in answered ${http.status} (the normal one answers 401)`)
      })
    } finally {
      ok(!existsSync(guard), `a database was opened off the demo: ${guard}`)
    }
  })
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll demo checks passed.')
await closeDatabase()
process.exit(failures ? 1 : 0)
