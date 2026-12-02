// End-to-end check of the backend (accounts, auth, uploads, pets, pages, settings) against a
// database you can throw away. Run it on SQLite and on Postgres: the repositories are written once
// and must behave the same on both.
//
//   SQLite:   DATABASE_URL=file:/tmp/check.db \
//             SEED_ADMIN_EMAIL=owner@example.test SEED_ADMIN_PASSWORD=owner-password-123 pnpm check:backend
//   Postgres: run `pnpm migrate` against an empty database first, with the same variables and a
//             postgres:// DATABASE_URL.
//   Uploads go to the S3 storage in the S3_* variables (`docker compose up -d garage`
//   and the settings at the top of docker-compose.yml); use S3_PREFIX=check to keep them apart.
//
// It creates accounts, pets and pages, so never point it at a real site.
import { APIError } from 'better-auth/api'
import { and, eq, like, sql, type SQL } from 'drizzle-orm'
import zlib from 'node:zlib'

import { isEqual } from 'es-toolkit'

import sharp from 'sharp'

import { closeDatabase, getDatabase, migrationsFolder } from '../src/db/client'
import { runMigrations } from '../src/db/migrate'
import { createClient } from '@libsql/client'
import { drizzle as drizzleSqlite } from 'drizzle-orm/libsql'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { mapEmbedFrom, safeHref, validateHttpsUrl } from '../src/lib/links'
import { richTextExtensions } from '../src/components/admin/pets/form/rich-text-extensions'
import { richTextToPlain } from '../src/lib/rich-text'
import { forgetAuth, getAuth } from '../src/server/auth'
import { createFirstAdmin, ensureSetupLink, finishSetup, hasAccounts, isSetupDone, isSetupKeyValid } from '../src/server/setup'
import { addSampleAboutPage, addSamplePets, hasSampleContent, removeSampleContent } from '../src/server/sample-content'
import { deleteAuthProvider, disconnectProvider, listAuthProviders, providersVersion, saveAuthProvider } from '../src/server/auth-providers'
import { listMedia, mediaUsage, updateMediaDetails } from '../src/server/media'
import { cleanMediaName } from '../src/lib/media-name'
import { fillPetPlaceholders } from '../src/lib/pet-placeholders'
import {
  archivePage,
  deletePage,
  ensureHomePage,
  ensurePetPageTemplate,
  ensurePetsPage,
  getPageById,
  getPageVersionData,
  getPublishedPage,
  listPages,
  listPageVersions,
  publishPage,
  restoreAndPublishPageVersion,
  restorePage,
  restorePageVersion,
  saveDraft,
  savePageDetails,
  unknownBlocks,
  unpublishPage,
} from '../src/server/pages'
import { ageGroupOf, ageGroupRange, estimateBirthDate, formatAge, subtractDays, subtractMonths, todayISO } from '../src/lib/age'
import { deletePet, getLocationOptions, getPetById, getPetBySlug, getSpeciesOptions, listPetChoices, petsVersion, publishPet, queryPets, rankSimilarPets, savePet } from '../src/server/pets'
import { cityChoices, matchPlaces, PLACE_LIMIT } from '../src/lib/places'
import { displayLocation, listCountryTimeZones, listPlaceCountries, listPlaces } from '../src/server/places'
import { dayInZone, formatWhen, isTimeZone, startOfDayInZone, type Permission } from '@pet-adopt/plugin-sdk'
import { isAgentAccessEnabled, setAgentSwitchForChecks } from '../src/server/agents/access'
import { allTools, callTool, toolInventory, toolsFor } from '../src/server/agents/gateway'
import { defineTool, toolPermissions } from '../src/server/agents/tool'
import { describeBlocks } from '../src/server/agents/site-tools/blocks'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { z } from 'zod'
import { createAgentKey, listAgentKeys, toolsOf, verifyAgentKey } from '../src/server/agents/keys'
import { AGENT_CEILING, currentAgentCall, narrowToCeiling, runAsAgent } from '../src/server/agents/principal'
import { forgetAgentKeys } from '../src/server/agents/revoke'
import { getSessionUser, requirePermission, requireUser } from '../src/server/session'
import type { SessionUser } from '../src/server/types'
import { viaText } from '../src/lib/activity'
import { Fields, ValidationError, UserError, assertId, describeError, isUserError, isValidationError, toFailure } from '../src/server/result'
import { getStorage, s3Settings } from '../src/server/storage'
import { StripError, stripMetadata } from '../src/server/strip-metadata'
import { getSettings, updateSettings } from '../src/server/settings'
import { getPrivacyPolicy } from '../src/server/privacy'
import { sitemapEntries } from '../src/server/sitemap'
import { absoluteUrl, jsonLd, organizationLd, pageMetadata, petBreadcrumbsLd, searchIndexingAllowed, SITE_URL } from '../src/lib/seo'
import {
  PAIR_RULE,
  PASSWORD_CHANGE_RULE,
  clearAttempts,
  clientAddress,
  consumeAttempt,
  guardLinkUse,
  guardPasswordChange,
  guardSignIn,
  LINK_USE_RULE,
} from '../src/server/throttle'
import { removeUpload, saveUpload } from '../src/server/uploads'
import { getPetBySlug as getPublicPetBySlug, getPetPage, getPetPagePreview, oneBuilderPageSlug, onePetSlug, queryCatalog, siteIcons, type CatalogData } from '../src/lib/queries'
import { fallbackLife, publicLife, sitemapLife, tag, TAGS } from '../src/lib/cache'
import { safeRevalidate } from '../src/lib/revalidate'
import { TIMELINE_MAX_ENTRIES, TIMELINE_MAX_PHOTOS, TIMELINE_TEXT_MAX_CHARS, TIMELINE_TITLE_MAX } from '../src/lib/pet-timeline'
import { addTimelineEntry, deleteTimelineEntry, getTimelineEntry, listTimeline, publishTimelineEntry, updateTimelineEntry } from '../src/server/pet-timeline'
import { activateTheme, createTheme, deleteTheme, getTheme, listThemes, updateTheme } from '../src/server/themes'
import { contrast, PRESET_KEYS, resolveTheme, THEME_VARIABLES, themeCss } from '../src/lib/theme'
import { createResetLink, isResetTokenValid, prepareResetEmail, resetPasswordWithToken } from '../src/server/password-reset'
import { accessOf, accessPermission, asRole, can, host, pluginTablePrefix, provideHost, ROLES, type EmailMessage, type PluginEmail, type Role } from '@pet-adopt/plugin-sdk'
import { formBuilderStorage, openFormsDatabase } from '@pet-adopt/plugin-form-builder'
import * as forms from '@pet-adopt/plugin-form-builder/server'
import * as formFields from '@pet-adopt/plugin-form-builder/fields'
import * as formActions from '@pet-adopt/plugin-form-builder/actions'
import * as instagram from '@pet-adopt/plugin-instagram-feed/server'
import * as instagramActions from '@pet-adopt/plugin-instagram-feed/actions'
import { DEFAULT_POSTS, MAX_POSTS, MIN_POSTS, type FeedPost, type InstagramFeedData } from '@pet-adopt/plugin-instagram-feed/types'
import { classToken, richTextProblems, sanitizeLayout, withEmptySlots } from '../src/puck/sanitize'
import { definePluginBlock, type ActionResult, type Plugin as SdkPlugin, type PluginUser } from '@pet-adopt/plugin-sdk'
import * as ReactForChecks from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { stripTransient, assignHeadingLevels, isPuckData } from '../src/puck/data'
import { pluginBlockOptions, pluginBlockProblems, toPuckComponent, withPluginBlocks } from '../src/puck/plugin-blocks'
import { fetchPluginBlockData, plainBlockProps, runPluginBlockLoader } from '../src/puck/plugin-block-data'
import { collectBlockLoaders } from '../src/plugins/registry'
import siteBlocks from '../pet-adopt.blocks'
import { discoveryProblem, endpointProblem } from '../src/server/provider-endpoints'
import { guarded } from '../src/server/provider-guard'
import { DEFAULT_HOME_DATA, DEFAULT_PET_PAGE_DATA, DEFAULT_PETS_DATA } from '../src/puck/data'
import { config as pageBlocks } from '../src/puck/config'
import { petPageConfig as petPageBlocks } from '../src/puck/pet-page-config'
import { resolveAllData } from '@puckeditor/core/rsc'
import { BLOCK_RICH_TEXT_MAX_CHARS, isRichTextValueEmpty, richTextValueToDoc, richTextValueToPlain } from '../src/puck/rich-text-value'
import { COLUMN_SLOTS, PRIMITIVE_CATEGORY } from '../src/puck/primitives'
import { RichBody } from '../src/components/site/RichBody'
import { PetCatalog } from '../src/components/site/PetCatalog'
import { CATALOG_FILTER_KEYS, carriedCatalogFilters, catalogFilterVisibility, isCatalogFilterActive } from '../src/lib/catalog-filters'
import { CATALOG_CACHE_KEY, catalogCacheKey, catalogFetchPath, catalogFiltersQuery, catalogQuery, loadCatalogSearchParams } from '../src/lib/catalog-search-params'
import { buildSiteMetadata } from '../src/puck/server'
import * as captcha from '../../../plugins/form-builder/src/captcha'
// The services plugins reach through `host()` (sign-in, limits, phone, email), as the server registers them.
import '../src/plugins/host'
import { forgetPluginStorageStatus, getPluginStorageStatus, isPluginNotReadyError, PluginNotReadyError } from '../src/plugins/storage'
import { getEmailTemplateUsage } from '../src/plugins/registry'
import { storageProblems } from '../src/plugins/storage-rules'
import { applyPluginMigrations, pluginMigrationStates } from '../src/db/plugin-migrations'
import { archiveUser, createUser, deleteUser, DELETION_GRACE_DAYS, ensureOwner, listUsers, purgeDueDeletions, requestOwnDeletion, resetPassword, restoreUser, updateUser } from '../src/server/users'
import {
  activityRetentionDays,
  changedFields,
  exportActivityCsv,
  listActivity,
  listActivityActors,
  purgeOldActivity,
  recordActivity,
  recordedRecently,
  recordFailedSignIn,
} from '../src/server/activity'
import { getEmailSender, getEmailSettingsView, isLoopbackHost, parseFrom, resolveSmtp, saveEmailSettings, sendsToLocalServer, smtpTarget } from '../src/server/email'
import { open, seal } from '../src/server/secret-box'
import { acceptInvite, createInvite, isInviteTokenValid, sendInvite } from '../src/server/invites'
import { forgetEmailChange } from '../src/server/pending-links'
import { cancelEmailChange, confirmEmailChange, emailChangeFor, needsEmailConfirmation, pendingEmailChange, requestEmailChange, requestEmailVerification, sendEmailChangeNotice } from '../src/server/email-change'
import { adoptProviderPicture, AVATAR_SIZE, isPrivateAddress, pictureFromIdToken, removeAvatar, saveAvatar } from '../src/server/avatars'
import { backupCodesLeft, forgetTrustedDevices, needsTwoFactorSetup, resetTwoFactor, saveTwoFactorRoles } from '../src/server/two-factor'
import { BACKUP_CODE_ALPHABET, normalizeBackupCode, normalizeTotpCode } from '../src/server/two-factor-codes'
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign as signData } from 'node:crypto'
import { createServer } from 'node:http'
import { DEFAULT_TEMPLATES, EMAIL_PURPOSES, emailImageSrc, LOGO_DEFAULTS, renderEmail, validateTemplate, type EmailPurpose, type RenderContext, type TemplateData } from '../src/lib/email-template'
import {
  createEmailTemplate,
  deleteEmailTemplate,
  emailContext,
  listEmailTemplates,
  getEmailTemplate,
  getSystemEmail,
  pickTemplate,
  restoreSeededTemplate,
  renderPurposeEmail,
  restoreSystemEmail,
  saveEmailTemplate,
  saveSystemEmail,
} from '../src/server/email-templates'

let failures = 0
async function check(name: string, fn: () => Promise<unknown>) {
  try {
    await fn()
    console.log(`PASS  ${name}`)
  } catch (error) {
    failures++
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.message : String(error)}`)
  }
}
const ok = (cond: unknown, msg: string) => {
  if (!cond) throw new Error(msg)
}
async function fieldErrors(p: Promise<unknown>): Promise<Record<string, string>> {
  try {
    await p
  } catch (e) {
    if (e instanceof ValidationError) return e.fieldErrors
    throw e
  }
  throw new Error('expected a ValidationError')
}
async function userError(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (e) {
    if (e instanceof UserError) return e.message
    throw e
  }
  throw new Error('expected a UserError')
}

const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#f60' } }).png().toBuffer()
const ip = (n: number) => new Headers({ 'x-forwarded-for': `10.0.0.${n}` })
/** Accounts are removed in two steps (archive, then delete); the checks' own clean-up does both. */
const removeAccount = async (id: string) => {
  await archiveUser(id, { by: 'check-backend' })
  await deleteUser(id)
}

// Uploads have nowhere to go without the bucket settings: say so once instead of failing a dozen checks.
try {
  s3Settings()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}

const { dialect, db, t } = await getDatabase()
console.log(`Database dialect: ${dialect}`)

// --- first-time setup (needs a site with no accounts, so it runs first) -------------------
await check('first-time setup: a stable setup link while there are no accounts, only its key creates the first admin (once, even at the same moment), then the link is gone', async () => {
  ok(!(await hasAccounts()), 'a fresh database has no accounts')
  const link = await ensureSetupLink()
  ok(link && /\/setup\?key=[A-Za-z0-9_-]{43}$/.test(link), `a setup link: ${link}`)
  ok((await ensureSetupLink()) === link, 'the same link every time (every server instance prints the same one)')
  const key = new URL(link!).searchParams.get('key')!
  const [row] = await db.select({ sealed: t.siteSettings.setupKeyEncrypted }).from(t.siteSettings)
  ok(row.sealed && !row.sealed.includes(key), 'the key is stored sealed')
  ok(await isSetupKeyValid(key), 'its key works')
  ok(!(await isSetupKeyValid(`${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`)) && !(await isSetupKeyValid('nope')) && !(await isSetupKeyValid(undefined)), 'other keys do not')
  ok(/no longer works/.test(await userError(createFirstAdmin('x'.repeat(43), { name: 'Mal Lory', email: 'mallory@example.test', password: 'mallory-password-1' }))), 'a wrong key creates nothing')

  // Two people with the key at the same moment: exactly one account.
  const tries = await Promise.allSettled([
    createFirstAdmin(key, { name: 'First One', email: 'first@example.test', password: 'first-password-123' }),
    createFirstAdmin(key, { name: 'Second One', email: 'second@example.test', password: 'second-password-12' }),
  ])
  ok(tries.filter((r) => r.status === 'fulfilled').length === 1, 'only one first account')
  const users = await listUsers()
  ok(users.length === 1 && users[0].role === 'admin', 'an admin')
  ok(!(await isSetupKeyValid(key)) && (await ensureSetupLink()) === null, 'the link stops working once the account exists')
  const [after] = await db.select({ sealed: t.siteSettings.setupKeyEncrypted }).from(t.siteSettings)
  ok(after.sealed === null, 'and its key is deleted')

  ok(!(await isSetupDone()), 'the guided setup is not done yet')
  await finishSetup()
  ok(await isSetupDone(), 'finished (or skipped): it is not shown again')

  // Back to a site with no accounts for the checks that follow (they make their own owner).
  await db.delete(t.users)
  await db.update(t.siteSettings).set({ setupDoneAt: null })
})

// --- the public cache (Cache Components) outside Next.js ---------------------------------
// The cached reads and every save run here, in the seed and at server start too, where Next's
// cacheLife(), cacheTag(), revalidatePath() and revalidateTag() throw. The helpers must swallow that.
await check('cache helpers do nothing outside Next.js: tag(), publicLife(), fallbackLife(), sitemapLife() and safeRevalidate(paths, tags) neither throw nor print', async () => {
  const printed: string[] = []
  const { warn, error } = console
  console.warn = (...args: unknown[]) => void printed.push(args.map(String).join(' '))
  console.error = (...args: unknown[]) => void printed.push(args.map(String).join(' '))
  try {
    publicLife()
    fallbackLife()
    sitemapLife()
    tag(TAGS.settings, TAGS.pages, TAGS.page('about'), TAGS.pets, TAGS.pet(1), TAGS.pluginBlocks)
    tag(TAGS.page('x'.repeat(300)))
    tag()
    safeRevalidate(['/pets/mochi', ['/', 'layout'], ['/(frontend)/pets/[slug]', 'page']], [TAGS.pets, TAGS.pet(1)])
    safeRevalidate([], ['pets'])
  } finally {
    console.warn = warn
    console.error = error
  }
  ok(printed.length === 0, `nothing printed: ${printed.join(' | ')}`)
})

// --- the slugs the build prerenders (generateStaticParams of /pets/[slug] and /[slug]) ----
// Run while the site is still empty: no pets, no pages (the system pages come later).
await check('build slugs: onePetSlug and oneBuilderPageSlug are null on an empty site, never an unlisted pet, a draft or an archived page, and find a listed pet and a live page', async () => {
  ok((await onePetSlug()) === null && (await oneBuilderPageSlug()) === null, 'null on a site with no pets and no pages')
  const photo = await saveUpload({ data: png, alt: 'Build slug photo' })
  const pet = await savePet(null, { name: 'Build Slug Pet', species: 'cat', photoIds: [photo.id], unlisted: true })
  const page = await savePageDetails(null, { title: 'Build slug page', slug: 'build-slug-page' })
  try {
    await saveDraft(page.id, { root: { props: {} }, zones: {}, content: [] })
    ok((await onePetSlug()) === null, 'an unlisted pet is not one')
    ok((await oneBuilderPageSlug()) === null, 'a draft page is not one')
    await savePet(pet.id, { unlisted: false })
    ok((await onePetSlug()) === pet.slug, `a listed pet is: ${await onePetSlug()}`)
    await publishPage(page.id)
    ok((await oneBuilderPageSlug()) === 'build-slug-page', `a live page is: ${await oneBuilderPageSlug()}`)
    await archivePage(page.id)
    ok((await oneBuilderPageSlug()) === null, 'an archived page is not one')
  } finally {
    await deletePet(pet.id)
    await archivePage(page.id)
    await deletePage(page.id)
    await removeUpload(photo.id)
  }
})

// --- accounts and auth -------------------------------------------------------------------
await check('ensureOwner creates the first admin, then does nothing', async () => {
  ok((await ensureOwner()) === 'created', 'first call should create')
  ok((await ensureOwner()) === 'skipped', 'second call should skip')
  const users = await listUsers()
  ok(users.length === 1 && users[0].role === 'admin', 'one admin expected')
})

await check('ensureOwner repairs a lone owner left without a password', async () => {
  // An earlier start was interrupted between creating the user and its password.
  await db.delete(t.accounts)
  ok((await ensureOwner()) === 'repaired', 'should repair')
  ok((await ensureOwner()) === 'skipped', 'then there is nothing left to do')
})

await check('sign in works, wrong password is refused', async () => {
  const auth = await getAuth()
  const email = process.env.SEED_ADMIN_EMAIL as string
  const res = await auth.api.signInEmail({ body: { email, password: process.env.SEED_ADMIN_PASSWORD as string }, headers: ip(1) })
  ok((res.user as { role?: string }).role === 'admin', 'role should be admin')
  let refused = false
  try {
    await auth.api.signInEmail({ body: { email, password: 'wrong-password-123' }, headers: ip(2) })
  } catch (e) {
    refused = e instanceof APIError
  }
  ok(refused, 'wrong password should throw APIError')
})

await check('sign-in attempts are counted atomically: 12 parallel tries, exactly 5 get through', async () => {
  const key = 'login:email:someone@example.test'
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => consumeAttempt(key, PAIR_RULE)))
  const passed = results.filter((r) => r.status === 'fulfilled').length
  ok(passed === 5, `expected exactly 5 of 12 parallel attempts to pass, got ${passed}`)
  ok(/Too many attempts/.test(await userError(consumeAttempt(key, PAIR_RULE))), 'the next attempt is locked out')
  await consumeAttempt('login:email:other@example.test', PAIR_RULE) // other keys are unaffected
  await clearAttempts(key) // a successful sign-in clears the counter
  await consumeAttempt(key, PAIR_RULE)
  // an old lockout expires and the count restarts
  const { db, t } = await getDatabase()
  await db.update(t.rateLimits).set({ count: 9, lastRequest: Date.now() - 11 * 60 * 1000 }).where(eq(t.rateLimits.key, key))
  await consumeAttempt(key, PAIR_RULE)
  const [row] = await db.select().from(t.rateLimits).where(eq(t.rateLimits.key, key))
  ok(row.count === 1, `count should restart after the window, got ${row.count}`)
  await clearAttempts(key)
})

await check('lockout is per email AND client: one machine cannot lock the owner out; a lock does not extend; keys are hashed', async () => {
  const { db, t } = await getDatabase()
  const attacker = new Headers({ 'x-forwarded-for': '203.0.113.10' })
  const owner = new Headers({ 'x-forwarded-for': '203.0.113.11' })
  for (let i = 0; i < 5; i++) await guardSignIn('victim@example.test', attacker)
  ok(/Too many attempts/.test(await userError(guardSignIn('victim@example.test', attacker))), 'the attacker is locked out')
  const { keys } = await guardSignIn('victim@example.test', owner) // the real owner, elsewhere, is not
  const pairRows = () => db.select().from(t.rateLimits).where(eq(t.rateLimits.key, keys[0].replace('203.0.113.11', '203.0.113.10')))
  const [before] = await pairRows()
  for (let i = 0; i < 3; i++) await userError(guardSignIn('victim@example.test', attacker))
  const [after] = await pairRows()
  ok(before.lastRequest === after.lastRequest && after.count > before.count, 'hammering a locked key must not extend the lock')
  await clearAttempts(keys) // the owner signs in: their counters clear
  ok(!(await db.select().from(t.rateLimits)).some((r) => r.key.includes('victim')), 'the email must never appear in a key')
  const huge = await guardSignIn('x'.repeat(200_000), owner)
  ok(huge.keys.every((k) => k.length < 200), 'a huge "email" must become a short key')
  await db.delete(t.rateLimits)
})

await check('client address: trusted hop, bad values and a missing header', async () => {
  ok(clientAddress(new Headers({ 'x-forwarded-for': '6.6.6.6, 10.1.1.1' })) === '10.1.1.1', 'the last entry, which a client cannot forge')
  ok(clientAddress(new Headers({ 'x-forwarded-for': 'not-an-ip' })) === null, 'not an IP address')
  ok(clientAddress(new Headers()) === null, 'no header')
  const addr = (value: string) => clientAddress(new Headers({ 'x-forwarded-for': value }))
  ok(addr('203.0.113.5') === '203.0.113.5', 'IPv4 is counted individually')
  ok(addr('2001:db8::1') === '2001:db8:0:0::/64', `IPv6 is counted by /64, got ${addr('2001:db8::1')}`)
  ok(addr('2001:0DB8:0000:0000:ffff::2') === '2001:db8:0:0::/64', 'another host in the same /64, written differently')
  ok(addr('2001:db8:0:1::1') === '2001:db8:0:1::/64', 'a different /64 is a different client')
  ok(addr('::1') === '0:0:0:0::/64', 'loopback')
  ok(addr('fe80::1%eth0') === 'fe80:0:0:0::/64', 'a zone id is ignored')
  ok(addr('::ffff:203.0.113.5') === '203.0.113.5', 'IPv4 written as IPv6 counts as that IPv4 address')
  // Without an address there is no per-client bucket, so unidentifiable clients cannot lock each other out.
  for (let i = 0; i < 8; i++) await guardSignIn(`nobody${i}@example.test`, new Headers())
  const { db, t } = await getDatabase()
  await db.delete(t.rateLimits)
})

await check('addresses in one IPv6 /64 share one lockout, so hopping addresses does not help', async () => {
  const from = (address: string) => new Headers({ 'x-forwarded-for': address })
  for (const address of ['2001:db8::1', '2001:db8::2', '2001:db8::3', '2001:db8:0:0:aaaa::4', '2001:db8::5']) {
    await guardSignIn('hop@example.test', from(address))
  }
  ok(/Too many attempts/.test(await userError(guardSignIn('hop@example.test', from('2001:db8::6')))), 'the sixth address in the same /64 is locked')
  await guardSignIn('hop@example.test', from('2001:db8:0:9::1')) // a different /64 is a different client
  const { db, t } = await getDatabase()
  await db.delete(t.rateLimits)
})

await check('password change attempts are limited per user and clear on success', async () => {
  for (let i = 0; i < PASSWORD_CHANGE_RULE.max; i++) await guardPasswordChange('user-1')
  ok(/Too many attempts/.test(await userError(guardPasswordChange('user-1'))), 'sixth guess is refused')
  await guardPasswordChange('user-2') // another user is unaffected
  await clearAttempts(['chpw:user-1', 'chpw:user-2'])
  await guardPasswordChange('user-1')
  await clearAttempts('chpw:user-1')
})

await check('error logs drop the bound parameters of a failed query', async () => {
  const text = describeError(new Error('Failed query: insert into "accounts" values ($1)\nparams: secret-hash-123,owner@example.test'))
  ok(!text.includes('secret-hash') && !text.includes('owner@'), `leaked: ${text}`)
  ok(text.includes('Failed query'), 'still says what failed')
})

await check('a transaction started inside another one joins it instead of deadlocking', async () => {
  const { withTransaction, t } = await getDatabase()
  await withTransaction(async (tx) => {
    await withTransaction(async (inner) => {
      await inner.select().from(t.users).limit(1)
    })
    await tx.select().from(t.users).limit(1)
  })
})

// The transaction guarantees the repositories rely on, on a scratch table. The gate checks are for a
// local SQLite file, where client.ts makes other requests wait for an open transaction.
await check('transactions: nested work rolls back together, locked read-modify-writes lose nothing, local SQLite waits safely', async () => {
  const { withTransaction, migratesOnOpen } = await getDatabase()
  // Postgres query builders run raw SQL with execute() (rows in .rows); SQLite's with run() and all().
  type Raw = { execute?(q: unknown): Promise<{ rows: unknown[] }>; run?(q: unknown): Promise<unknown>; all?(q: unknown): Promise<unknown[]> }
  const run = (target: unknown, q: SQL) => (dialect === 'pg' ? (target as Raw).execute!(q) : (target as Raw).run!(q))
  const all = async (target: unknown, q: SQL) => (dialect === 'pg' ? (await (target as Raw).execute!(q)).rows : await (target as Raw).all!(q)) as Array<{ n: number | string }>
  const exec = (q: string) => run(db, sql.raw(q))
  const count = async () => (await all(db, sql.raw('select n from check_tx order by n'))).map((r) => Number(r.n))
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const codeOf = (e: unknown) => {
    for (let c = e as { code?: unknown; cause?: unknown } | undefined, i = 0; c && i < 4; c = c.cause as typeof c, i++) if (typeof c.code === 'string') return c.code
  }
  await exec('drop table if exists check_tx')
  await exec('create table check_tx (n integer not null)')
  try {
    // A failure undoes the outer and the nested call's writes.
    const failed = await withTransaction(async (tx) => {
      await run(tx, sql`insert into check_tx values (1)`)
      await withTransaction(async (inner) => run(inner, sql`insert into check_tx values (2)`))
      throw new Error('boom')
    }).catch((e: Error) => e.message)
    ok(failed === 'boom', 'the error comes back')
    ok((await count()).length === 0, `nested work must roll back with the outer: ${JSON.stringify(await count())}`)

    // A nested call taking the lock its outer call holds joins instead of waiting for itself.
    await withTransaction(async (tx) => {
      await run(tx, sql`insert into check_tx values (9)`)
      await withTransaction(async (inner) => run(inner, sql`delete from check_tx where n = 9`), { lock: 'check:tx' })
    }, { lock: 'check:tx' })
    ok((await count()).length === 0, 'a nested call under the same lock joins the outer transaction')

    // Same lock: one after the other, so neither reads a value the other is about to change.
    await exec('insert into check_tx values (0)')
    const bump = () =>
      withTransaction(
        async (tx) => {
          const [row] = await all(tx, sql`select n from check_tx`)
          await sleep(30)
          await run(tx, sql`update check_tx set n = ${Number(row.n) + 1}`)
        },
        { lock: 'check:tx' },
      )
    await Promise.all([bump(), bump(), bump()])
    ok((await count())[0] === 3, `three locked increments must give 3, got ${JSON.stringify(await count())}`)
    await exec('delete from check_tx')

    if (dialect !== 'sqlite' || !migratesOnOpen) {
      console.log('      (gate checks are for a local SQLite file; skipped)')
      return
    }

    // The outer db used inside a transaction joins it, so it rolls back too.
    await withTransaction(async () => {
      await run(db, sql`insert into check_tx values (3)`)
      throw new Error('boom')
    }).catch(() => undefined)
    ok((await count()).length === 0, 'a statement through the outer db inside a transaction must roll back with it')

    // Another request's statements wait for the open transaction instead of running inside it (and
    // being rolled back with it) or reading its uncommitted rows.
    const order: string[] = []
    const open = withTransaction(async (tx) => {
      await run(tx, sql`insert into check_tx values (4)`)
      await sleep(150)
      order.push('commit')
    })
    await sleep(30) // a different async context: like another request
    const reader = all(db, sql`select n from check_tx`).then((rows) => order.push(`read ${rows.length}`))
    const writer = run(db, sql`insert into check_tx values (5)`).then(() => order.push('write'))
    await Promise.all([open, reader, writer])
    ok(order[0] === 'commit', `other requests must wait for the commit: ${order.join(', ')}`)
    // Both waited for the commit (above); which of the two then runs first is up to the gate.
    ok(order.some((o) => o === 'read 1' || o === 'read 2'), `the read must see the committed row: ${order.join(', ')}`)
    ok(JSON.stringify(await count()) === '[4,5]', `both rows kept: ${JSON.stringify(await count())}`)

    // A transaction that awaits a promise another request started (a shared cache) cannot wait for
    // it forever: the gate gives up with SQLITE_BUSY, and the database keeps working.
    let shared: Promise<unknown> | undefined
    const cached = () => (shared ??= db.all(sql`select 1 as v`).then((rows) => rows))
    const started = Date.now()
    const stuck = withTransaction(async () => {
      await sleep(20)
      return cached()
    })
    setTimeout(() => void cached().catch(() => undefined), 5)
    const outcome = await stuck.then(() => 'finished', (e: unknown) => codeOf(e))
    const waited = Date.now() - started
    ok(outcome === 'SQLITE_BUSY', `expected SQLITE_BUSY, got ${String(outcome)}`)
    ok(waited >= 4500 && waited < 8000, `gave up after ${waited} ms, expected about 5000`)
    ok((await count()).length === 2, 'the database still answers afterwards')

    // Migrations need a transaction of their own.
    const { runMigrations } = await import('../src/db/migrate')
    const refused = await withTransaction(async () => runMigrations(await getDatabase())).then(() => 'ran', (e: Error) => e.message)
    ok(/cannot run inside a transaction/.test(refused), `migrate inside a transaction: ${refused}`)
  } finally {
    await exec('drop table if exists check_tx')
  }
})

await check('create an editor; duplicate email refused; sign in as editor', async () => {
  const created = await createUser({ email: 'editor@example.test', name: 'Ed', password: 'editor-password-1', role: 'editor' })
  ok(created.id, 'id expected')
  const errs = await fieldErrors(createUser({ email: 'EDITOR@example.test', name: 'Ed2', password: 'editor-password-1' }))
  ok(errs.email, 'duplicate email should error on email')
  const errs2 = await fieldErrors(createUser({ email: 'short@example.test', name: 'S', password: 'x' }))
  ok(errs2.password, 'short password should error')
  const auth = await getAuth()
  const res = await auth.api.signInEmail({ body: { email: 'editor@example.test', password: 'editor-password-1' }, headers: ip(3) })
  ok((res.user as { role?: string }).role === 'editor', 'role should be editor')
})

await check('last admin cannot be demoted or archived; can once there are two', async () => {
  const users = await listUsers()
  const admin = users.find((u) => u.role === 'admin')!
  const editor = users.find((u) => u.role === 'editor')!
  await userError(updateUser(admin.id, { name: admin.name, role: 'editor' }, { canChangeRole: true }))
  ok(/last admin/.test(await userError(archiveUser(admin.id, { by: editor.id }))), 'the last admin cannot be archived')
  ok(/Archive the account/.test(await userError(deleteUser(admin.id))), 'an active account cannot be deleted')
  await updateUser(editor.id, { name: 'Ed', role: 'admin' }, { canChangeRole: true })
  await updateUser(admin.id, { name: admin.name, role: 'editor' }, { canChangeRole: true })
  await updateUser(admin.id, { name: admin.name, role: 'admin' }, { canChangeRole: true })
  await updateUser(editor.id, { name: 'Ed', role: 'editor' }, { canChangeRole: true })
})

await check('two admins demoting each other at once never leave zero admins', async () => {
  const users = await listUsers()
  const first = users.find((u) => u.role === 'admin')!
  const second = users.find((u) => u.role === 'editor')!
  await updateUser(second.id, { name: second.name, role: 'admin' }, { canChangeRole: true }) // two admins now
  const results = await Promise.allSettled([
    updateUser(first.id, { name: first.name, role: 'editor' }, { canChangeRole: true }),
    updateUser(second.id, { name: second.name, role: 'editor' }, { canChangeRole: true }),
  ])
  ok(results.filter((r) => r.status === 'fulfilled').length === 1, 'exactly one demotion may succeed')
  ok((await listUsers()).filter((u) => u.role === 'admin').length === 1, 'one admin must remain')
  // The same race with archiving: two admins archiving each other.
  await updateUser(first.id, { name: first.name, role: 'admin' }, { canChangeRole: true })
  await updateUser(second.id, { name: second.name, role: 'admin' }, { canChangeRole: true })
  const archives = await Promise.allSettled([archiveUser(first.id, { by: second.id }), archiveUser(second.id, { by: first.id })])
  ok(archives.filter((r) => r.status === 'fulfilled').length === 1, 'exactly one archive may succeed')
  ok((await listUsers()).filter((u) => u.role === 'admin' && !u.archivedAt).length === 1, 'one active admin must remain after the archives too')
  // Put the accounts back the way later checks expect them.
  for (const user of await listUsers()) if (user.archivedAt) await restoreUser(user.id)
  await updateUser(first.id, { name: first.name, role: 'admin' }, { canChangeRole: true })
  await updateUser(second.id, { name: second.name, role: 'editor' }, { canChangeRole: true })
})

await check('editors cannot change roles through updateUser', async () => {
  const editor = (await listUsers()).find((u) => u.role === 'editor')!
  await updateUser(editor.id, { name: 'Ed Two', role: 'admin' }, { canChangeRole: false })
  const after = (await listUsers()).find((u) => u.id === editor.id)!
  ok(after.role === 'editor' && after.name === 'Ed Two', 'role must stay editor, name changes')
})

await check('reset password signs the person out and the new password works', async () => {
  const editor = (await listUsers()).find((u) => u.role === 'editor')!
  await resetPassword(editor.id, { password: 'brand-new-password-9' })
  const auth = await getAuth()
  await auth.api.signInEmail({ body: { email: 'editor@example.test', password: 'brand-new-password-9' }, headers: ip(4) })
})

// --- media --------------------------------------------------------------------------------
let mediaA = 0
await check('resetPassword creates a missing credential and ends every session', async () => {
  const editor = (await listUsers()).find((u) => u.role === 'editor')!
  const { db, t } = await getDatabase()
  await db.delete(t.accounts).where(eq(t.accounts.userId, editor.id)) // an account left without a password
  await resetPassword(editor.id, { password: 'another-password-77' })
  const auth = await getAuth()
  await auth.api.signInEmail({ body: { email: 'editor@example.test', password: 'another-password-77' }, headers: ip(5) })
  ok((await db.select().from(t.sessions).where(eq(t.sessions.userId, editor.id))).length >= 1, 'signed in')
  await resetPassword(editor.id, { password: 'yet-another-password-88' })
  ok((await db.select().from(t.sessions).where(eq(t.sessions.userId, editor.id))).length === 0, 'every session must be gone')
  ok(/not found/i.test(await userError(resetPassword('no-such-user', { password: 'whatever-password-1' }))), 'unknown user')
})

await check('upload accepts a PNG and rejects SVG, junk and missing alt', async () => {
  const media = await saveUpload({ data: png, alt: 'Orange square' })
  mediaA = media.id
  ok(media.url.startsWith('/media/') && media.url.endsWith('.png'), `bad url ${media.url}`)
  ok(media.width === 40 && media.height === 30, 'dimensions expected')
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>')
  ok((await fieldErrors(saveUpload({ data: svg, alt: 'x' }))).file, 'SVG must be refused')
  ok((await fieldErrors(saveUpload({ data: Buffer.from('not an image'), alt: 'x' }))).file, 'junk must be refused')
  ok((await fieldErrors(saveUpload({ data: png, alt: '  ' }))).alt, 'alt required')
})

// --- pets ---------------------------------------------------------------------------------
let mochi = { id: 0, slug: '' }
await check('savePet validates required fields with per-field errors', async () => {
  const errs = await fieldErrors(savePet(null, { species: '!!!', videoUrl: 'javascript:alert(1)', adoptionFee: -5 }))
  ok(errs.name && errs.photoIds && errs.species && errs.videoUrl && errs.adoptionFee, `got ${JSON.stringify(errs)}`)
})

await check('savePet creates a pet: slug, location from city/state, defaults', async () => {
  mochi = await savePet(null, { name: 'Mochi', species: 'cat', city: ' Petaling  Jaya ', state: 'Selangor', photoIds: [mediaA], description: 'Hello\n\nWorld', temperament: ['playful'] })
  ok(mochi.slug === 'mochi', `slug ${mochi.slug}`)
  const pet = (await getPetById(mochi.id))!
  ok(pet.location === 'Petaling Jaya, Selangor', `location ${pet.location}`)
  ok(pet.photos.length === 1 && pet.status === 'available' && pet.temperament[0] === 'playful', 'defaults')
})

await check('same name gets a numbered slug; explicit duplicate slug is a field error', async () => {
  const second = await savePet(null, { name: 'Mochi', photoIds: [mediaA] })
  ok(second.slug === 'mochi-2', `slug ${second.slug}`)
  ok((await fieldErrors(savePet(second.id, { slug: 'mochi' }))).slug, 'duplicate slug should error')
  await deletePet(second.id)
})

await check('adopted stamps adoptedAt; reopening clears it; slug survives partial update', async () => {
  await savePet(mochi.id, { status: 'adopted' })
  ok((await getPetById(mochi.id))!.adoptedAt instanceof Date, 'adoptedAt set')
  await savePet(mochi.id, { status: 'available', breed: 'Domestic shorthair' })
  const pet = (await getPetById(mochi.id))!
  ok(pet.adoptedAt === null && pet.slug === 'mochi' && pet.breed === 'Domestic shorthair', 'cleared, slug kept')
})

await check('unlisted pets are hidden from listings but open by link', async () => {
  const hidden = await savePet(null, { name: 'Secret', species: 'dog', unlisted: true, photoIds: [mediaA], city: 'Ipoh', state: 'Perak' })
  const listed = await queryPets({})
  ok(!listed.docs.some((p) => p.slug === 'secret'), 'must not be listed')
  ok(listed.docs.some((p) => p.slug === 'mochi'), 'mochi listed')
  ok((await getPetBySlug('secret'))?.unlisted === true, 'opens by link')
  ok((await queryPets({ includeUnlisted: true })).docs.some((p) => p.slug === 'secret'), 'admin sees it')
  const options = await getLocationOptions()
  ok(!options.cities.includes('Ipoh') && options.cities.includes('Petaling Jaya'), `options ${JSON.stringify(options)}`)
  await deletePet(hidden.id)
})

await check('draft pets: hidden from every list, the sitemap, the species and place options, similar pets and the pet\'s page until a person publishes them; only the caller\'s option makes one, never the data; a draft-only save is refused once the pet is live', async () => {
  const draft = await savePet(null, { name: 'Draft Dora', species: 'tapir', photoIds: [mediaA], city: 'Kuching', state: 'Sarawak' }, { draft: true })
  const sneaky = await savePet(null, { name: 'Draft Sneaky', species: 'tapir', photoIds: [mediaA], draft: true } as Record<string, unknown>)
  try {
    ok((await getPetById(draft.id))?.draft === true, 'made as a draft')
    ok((await getPetById(sneaky.id))?.draft === false, 'a "draft" key in the data is ignored: only the option makes a draft')
    const slugs = async (filters: Parameters<typeof queryPets>[0]) => (await queryPets(filters)).docs.map((p) => p.slug)
    ok(!(await slugs({})).includes(draft.slug), 'not in the public list')
    ok(!(await slugs({ includeUnlisted: true })).includes(draft.slug), 'not in the unlisted-inclusive list either')
    ok((await slugs({ includeUnlisted: true, includeDrafts: true })).includes(draft.slug), 'the admin list shows it')
    const options = await getLocationOptions()
    ok(!options.cities.includes('Kuching') && !options.states.includes('Sarawak'), `place options leave it out: ${JSON.stringify(options)}`)
    ok((await getSpeciesOptions()).some((o) => o.value === 'tapir'), 'the live tapir keeps the species public')
    await deletePet(sneaky.id)
    ok(!(await getSpeciesOptions()).some((o) => o.value === 'tapir'), 'the public species options leave it out')
    ok((await getSpeciesOptions({ includeUnlisted: true })).some((o) => o.value === 'tapir'), 'the admin species options include it')
    ok(!(await sitemapEntries()).some((e) => e.url === absoluteUrl(`/pets/${draft.slug}`)), 'not in the sitemap')
    ok(!(await listPetChoices()).some((c) => c.id === draft.id), 'not in the form builder\'s pet list')
    const other = await savePet(null, { name: 'Draft Friend', species: 'tapir', photoIds: [mediaA] })
    ok(!(await rankSimilarPets({ id: other.id, species: 'tapir', state: null }, 12)).some((p) => p.id === draft.id), 'not among similar pets')
    await deletePet(other.id)
    ok((await getPetPage(draft.slug)) === null, 'its page is not found')
    ok((await getPublicPetBySlug(draft.slug)) === null, 'nor is it found by the lookup the page\'s metadata uses')
    ok((await getPetPagePreview(draft.id))?.name === 'Draft Dora', 'the editor can still preview it')

    // A draft-only save changes a draft and is refused once the pet is live (the database decides).
    await savePet(draft.id, { name: 'Draft Dora Two' }, { onlyDraft: true })
    ok((await getPetById(draft.id))?.name === 'Draft Dora Two', 'a draft can be changed')
    await publishPet(draft.id)
    ok((await getPetById(draft.id))?.draft === false && (await slugs({})).includes(draft.slug), 'published: in the public list')
    ok((await getPetPage(draft.slug))?.name === 'Draft Dora Two', 'published: its page opens')
    ok((await getPublicPetBySlug(draft.slug))?.id === draft.id, 'published: the metadata lookup finds it')
    ok(/live now/i.test(await userError(savePet(draft.id, { name: 'Changed by an agent' }, { onlyDraft: true }))), 'a live pet is refused')
    ok((await getPetById(draft.id))?.name === 'Draft Dora Two', 'and left as it was')
    await savePet(draft.id, { name: 'Draft Dora Three' })
    ok((await getPetById(draft.id))?.name === 'Draft Dora Three', 'a person can still edit a live pet')
    ok(/already live/i.test(await userError(publishPet(draft.id))), 'publishing twice says so')
    ok(/not found/i.test(await userError(publishPet(2_000_000_000))), 'publishing a missing pet says so')
  } finally {
    await deletePet(draft.id)
    await deletePet(sneaky.id).catch(() => undefined)
  }
})

await check('place suggestions: countries, one country\'s states and cities, accent-free search, the typed state first', async () => {
  const countries = await listPlaceCountries()
  ok(countries.length > 200 && countries.some((c) => c.code === 'MY' && c.name === 'Malaysia'), 'the country list')
  const my = await listPlaces('my')
  ok(my.code === 'MY' && my.states.includes('Selangor') && my.states.includes('Kuala Lumpur'), `states ${my.states.length}`)
  ok(my.cities.length > 100 && my.cities.every(([name, state]) => name.length <= 60 && state >= -1 && state < my.states.length), 'cities point at states')
  ok(new Set(my.cities.map(([name, state]) => `${name}|${state}`)).size === my.cities.length, 'no city is listed twice in a state')
  const empty = await listPlaces('XX')
  ok(empty.states.length === 0 && empty.cities.length === 0, 'an unknown country has nothing to suggest')
  ok((await listPlaces('../etc')).cities.length === 0, 'a code that is not two letters reads no file')

  const choices = cityChoices(my)
  const found = matchPlaces(choices, (c) => c.city, 'ipoh')
  ok(found[0]?.city === 'Ipoh' && found[0].state === 'Perak', `ipoh -> ${JSON.stringify(found[0])}`)
  ok(matchPlaces(choices, (c) => c.city, '').length === PLACE_LIMIT, 'an empty box draws a capped list')
  ok(cityChoices(my, 'perak')[0]?.state === 'Perak' && cityChoices(my, 'Nowhere').length === choices.length, 'the typed state comes first; an unknown one changes nothing')
  const es = cityChoices(await listPlaces('ES'))
  ok(matchPlaces(es, (c) => c.city, 'malaga')[0]?.city === 'Málaga', 'accents are ignored in the search')
  const names = ['Port Dickson', 'Dickson', 'Dicksonia']
  ok(matchPlaces(names, (n) => n, 'dick').join() === 'Dickson,Dicksonia,Port Dickson', 'names that start with the text come first')
})

await check('country and time zone: site settings check both, a pet keeps its own country, its page names a country other than the site\'s', async () => {
  const before = await getSettings()
  ok(before.country === null && before.timeZone === null, 'both start unset')
  const saved = await updateSettings({ country: 'my', timeZone: 'Asia/Kuala_Lumpur' })
  ok(saved.country === 'MY' && saved.timeZone === 'Asia/Kuala_Lumpur', `saved ${saved.country} ${saved.timeZone}`)
  for (const [input, key] of [[{ country: 'ZZ' }, 'country'], [{ country: 'Malaysia' }, 'country'], [{ timeZone: 'Mars/Olympus' }, 'timeZone'], [{ timeZone: '../etc' }, 'timeZone']] as const) {
    const error = await updateSettings(input).catch((e) => e)
    ok(error instanceof ValidationError && key in error.fieldErrors, `${JSON.stringify(input)} must be refused`)
  }
  ok((await listCountryTimeZones('MY')).includes('Asia/Kuala_Lumpur') && (await listCountryTimeZones('US')).length > 1, 'a country\'s time zones')

  const abroad = await savePet(null, { name: 'Paella', species: 'cat', photoIds: [mediaA], city: 'Málaga', state: 'Málaga', country: 'es' })
  const pet = await getPetById(abroad.id)
  ok(pet?.country === 'ES' && pet.location === 'Málaga', `stored ${pet?.country} ${pet?.location}`)
  ok((await displayLocation(pet!, 'MY')) === 'Málaga, Spain', 'another country is named')
  ok((await displayLocation(pet!, 'ES')) === 'Málaga', 'the site\'s own country is not')
  ok((await displayLocation({ location: 'Somewhere nice', city: null, state: null, country: 'ES' }, 'MY')) === 'Somewhere nice', 'a typed location is left alone')
  ok((await displayLocation({ ...pet!, country: null }, 'MY')) === 'Málaga', 'a pet without a country counts as the site\'s')
  const bad = await savePet(abroad.id, { country: 'ZZ' }).catch((e) => e)
  ok(bad instanceof ValidationError && 'country' in bad.fieldErrors, 'an unknown pet country is refused')
  await savePet(abroad.id, { name: 'Paella 2' })
  ok((await getPetById(abroad.id))?.country === 'ES', 'a partial update keeps the country')
  await deletePet(abroad.id)

  // Times: one instant, shown in the site's zone; days start at the zone's midnight, clock changes included.
  const at = new Date('2026-03-08T16:30:00Z')
  ok(formatWhen(at, 'Asia/Kuala_Lumpur') === '9 Mar 2026, 00:30' && formatWhen(at, 'UTC', 'date') === '8 Mar 2026' && formatWhen(at, 'UTC', 'longDate') === '8 March 2026', formatWhen(at, 'Asia/Kuala_Lumpur'))
  ok(isTimeZone('Europe/London') && isTimeZone('UTC') && !isTimeZone('Nope/Nowhere') && !isTimeZone(''), 'isTimeZone')
  ok(dayInZone(at, 'Asia/Kuala_Lumpur') === '2026-03-09' && dayInZone(at, 'America/New_York') === '2026-03-08', 'dayInZone')
  ok(startOfDayInZone('2026-03-09', 'Asia/Kuala_Lumpur')?.toISOString() === '2026-03-08T16:00:00.000Z', 'midnight in Kuala Lumpur')
  ok(startOfDayInZone('2026-03-08', 'America/New_York')?.toISOString() === '2026-03-08T05:00:00.000Z', 'the day the clocks go forward starts on winter time')
  ok(startOfDayInZone('2026-03-08', 'America/New_York', 1)?.toISOString() === '2026-03-09T04:00:00.000Z', 'and the next day on summer time')
  ok(startOfDayInZone('2026-02-30', 'UTC') === null && startOfDayInZone('soon', 'UTC') === null, 'only real dates')
  await updateSettings({ country: null, timeZone: null })
})

await check('filters, location search (wildcards stripped) and paging', async () => {
  await savePet(null, { name: 'Biscuit', species: 'dog', photoIds: [mediaA], location: 'Kuala Lumpur' })
  ok((await queryPets({ species: 'dog' })).docs.length === 1, 'species filter')
  ok((await queryPets({ location: 'petaling' })).docs.length === 1, 'location contains, case-insensitive')
  ok((await queryPets({ location: '%' })).docs.length === 2, 'a lone % must not become a wildcard')
  const page = await queryPets({ limit: 1 })
  ok(page.totalDocs === 2 && page.totalPages === 2 && page.hasNextPage && page.docs[0].photos.length === 1, 'paging and cover photo')
})

await check('health notes: rich text is rebuilt from allowed parts, links are vetted, old plain text still reads', async () => {
  const para = (text: string, marks?: unknown[]) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] })
  const doc = (...content: unknown[]) => ({ type: 'doc', content })

  const good = await savePet(null, {
    name: 'Notey',
    species: 'cat',
    photoIds: [mediaA],
    location: 'Penang',
    healthNotes: doc(
      para('Takes a tablet', [{ type: 'bold' }, { type: 'bold' }, { type: 'link', attrs: { href: '/pets/mochi', target: '_blank' } }]),
      { type: 'bulletList', content: [{ type: 'listItem', content: [para('Soft food')] }] },
    ),
  })
  const stored = (await getPetById(good.id))!.healthNotes!
  const first = stored.content[0] as { content: Array<{ marks: unknown[] }> }
  ok(JSON.stringify(first.content[0]!.marks) === JSON.stringify([{ type: 'bold' }, { type: 'link', attrs: { href: '/pets/mochi' } }]), 'duplicate marks dropped, extra link attributes removed')
  ok(richTextToPlain(stored) === 'Takes a tablet\nSoft food', 'plain text of a list')

  const nested = Array.from({ length: 8 }).reduce<unknown>(
    (inner) => ({ type: 'bulletList', content: [{ type: 'listItem', content: [para('x'), ...(inner ? [inner] : [])] }] }),
    null,
  )
  for (const [label, value] of [
    ['a heading', doc({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'x' }] })],
    ['an image', doc({ type: 'paragraph', content: [{ type: 'image', attrs: { src: '/media/a.png' } }] })],
    ['an unknown mark', doc(para('x', [{ type: 'highlight' }]))],
    ['a javascript: link', doc(para('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]))],
    ['a //host link', doc(para('x', [{ type: 'link', attrs: { href: '//evil.test' } }]))],
    ['a link with a password', doc(para('x', [{ type: 'link', attrs: { href: 'https://a:b@evil.test' } }]))],
    ['an empty list', doc({ type: 'bulletList', content: [] })],
    ['more than 2000 characters', doc(para('x'.repeat(2001)))],
    ['lists nested too deeply', doc(nested)],
  ] as const) {
    ok((await fieldErrors(savePet(good.id, { healthNotes: value }))).healthNotes, `${label} is a field error`)
  }

  await savePet(good.id, { healthNotes: doc(para('x'.repeat(2000))) }) // exactly the limit is fine
  await savePet(good.id, { healthNotes: doc(para('   ')) })
  ok((await getPetById(good.id))!.healthNotes === null, 'a document with nothing visible clears the notes')

  const plain = await savePet(null, { name: 'Plainy', species: 'cat', photoIds: [mediaA], location: 'Penang', healthNotes: 'Line one\n\nLine two' })
  ok(richTextToPlain((await getPetById(plain.id))!.healthNotes!) === 'Line one\nLine two', 'plain text becomes one paragraph per line')

  // An old row (plain text column only) still reads, without a data migration.
  await db.update(t.pets).set({ healthNotes: 'Old note', healthNotesDoc: null }).where(eq(t.pets.id, plain.id))
  ok(richTextToPlain((await getPetById(plain.id))!.healthNotes!) === 'Old note', 'legacy plain-text notes are shown as a document')

  // The description is the same kind of field with a 5000-character limit.
  const long = await savePet(good.id, { description: doc(para('d'.repeat(5000))) })
  ok(richTextToPlain((await getPetById(long.id))!.description!) === 'd'.repeat(5000), 'a 5000-character description is accepted')
  ok((await fieldErrors(savePet(good.id, { description: doc(para('d'.repeat(5001))) }))).description, 'more than 5000 characters is a field error')
  ok((await fieldErrors(savePet(good.id, { description: doc({ type: 'heading', content: [] }) }))).description, 'a heading in the description is a field error')
  await savePet(good.id, { description: 'First\n\nSecond' })
  const asDoc = (await getPetById(good.id))!.description!
  ok(richTextToPlain(asDoc) === 'First\nSecond', 'a plain-text description becomes paragraphs')
  const [row] = await db.select().from(t.pets).where(eq(t.pets.id, good.id))
  ok(row!.description === null && row!.descriptionDoc !== null, 'saving writes the document column and clears the legacy text')
  await db.update(t.pets).set({ description: 'Old story', descriptionDoc: null }).where(eq(t.pets.id, good.id))
  ok(richTextToPlain((await getPetById(good.id))!.description!) === 'Old story', 'a legacy plain-text description still reads')
  await savePet(good.id, { description: '' })
  ok((await getPetById(good.id))!.description === null, 'a blank description clears it')

  // Personality notes: the same kind of field as the health notes (2000 characters), no legacy column.
  await savePet(good.id, { personalityNotes: doc(para('Loves chin scratches', [{ type: 'italic' }])) })
  ok(richTextToPlain((await getPetById(good.id))!.personalityNotes!) === 'Loves chin scratches', 'personality notes are saved as a document')
  ok((await fieldErrors(savePet(good.id, { personalityNotes: doc(para('p'.repeat(2001))) }))).personalityNotes, 'more than 2000 characters is a field error')
  ok((await fieldErrors(savePet(good.id, { personalityNotes: doc({ type: 'heading', content: [] }) }))).personalityNotes, 'a heading in personality notes is a field error')
  await savePet(good.id, { name: 'Notey' })
  ok((await getPetById(good.id))!.personalityNotes !== null, 'kept when another field is saved')
  await savePet(good.id, { personalityNotes: '' })
  ok((await getPetById(good.id))!.personalityNotes === null, 'a blank value clears them')

  // The editor can produce exactly what the validator accepts, no more.
  const names = richTextExtensions.map((e) => e.name).sort()
  ok(
    JSON.stringify(names) === JSON.stringify(['bold', 'bulletList', 'doc', 'italic', 'link', 'listItem', 'orderedList', 'paragraph', 'text', 'underline', 'undoRedo']),
    `editor extensions ${names.join(',')}`,
  )

  await deletePet(good.id)
  await deletePet(plain.id)
})

await check('species is free text: stored normalised, filterable, offered as an option', async () => {
  const custom = await savePet(null, { name: 'Nibbles', species: '  Guinea  Pig ', photoIds: [mediaA], location: 'Penang' })
  const hidden = await savePet(null, { name: 'Axel', species: 'Axolotl', unlisted: true, photoIds: [mediaA], location: 'Ipoh' })
  ok((await getPetById(custom.id))!.species === 'guinea-pig', 'stored normalised')
  ok((await queryPets({ species: 'Guinea Pig' })).docs.length === 1, 'the filter is normalised too')
  ok((await queryPets({ species: 'GUINEA-PIG' })).docs[0]?.slug === 'nibbles', 'another spelling of the same species')
  const options = await getSpeciesOptions()
  ok(options.some((o) => o.value === 'guinea-pig' && o.label === 'Guinea pig'), `custom label ${JSON.stringify(options)}`)
  ok(options.some((o) => o.value === 'dog' && o.label === 'Dog'), 'built-ins keep their labels')
  ok(!options.some((o) => o.value === 'rabbit'), 'a species nobody has is not offered')
  ok(!options.some((o) => o.value === 'axolotl'), 'unlisted pets do not leak their species')
  ok((await getSpeciesOptions({ includeUnlisted: true })).some((o) => o.value === 'axolotl'), 'the admin sees every species')
  ok((await fieldErrors(savePet(custom.id, { species: '***' }))).species, 'no letters or digits is an error')
  ok((await fieldErrors(savePet(custom.id, { species: 'x'.repeat(41) }))).species, 'too long is an error')
  await savePet(custom.id, { species: '' })
  ok((await getPetById(custom.id))!.species === 'guinea-pig', 'blank keeps the current species')
  await deletePet(custom.id)
  await deletePet(hidden.id)
})

await check('age: worked out from a birth date, so it moves with the calendar', async () => {
  // Pure functions, with `today` moved around.
  ok(estimateBirthDate(8, 'months', '2026-11-23') === '2026-03-23', 'months')
  ok(estimateBirthDate(2, 'years', '2026-11-23') === '2024-11-23', 'years')
  ok(estimateBirthDate(3, 'weeks', '2026-11-23') === '2026-11-02', 'weeks')
  ok(subtractMonths('2026-03-31', 1) === '2026-02-28', 'a shorter month clamps the day')
  ok(formatAge('2026-03-23', { estimated: true, today: '2026-11-23' }) === 'About 8 months', 'estimate label')
  ok(formatAge('2026-03-23', { estimated: true, today: '2026-12-23' }) === 'About 9 months', 'a month later it says 9')
  ok(formatAge('2024-07-23', { today: '2026-11-23' }) === '2 years 4 months', 'young animals show months too')
  ok(formatAge('2021-11-23', { today: '2026-11-23' }) === '5 years', 'older ones show years')
  ok(formatAge('2026-11-16', { today: '2026-11-23' }) === '1 week', 'one week')
  ok(formatAge('2026-11-20', { today: '2026-11-23' }) === 'Under 1 week', 'newborn')
  ok(formatAge('2027-01-01', { today: '2026-11-23' }) === null, 'a date in the future has no age')

  const today = '2026-11-23'
  ok(ageGroupOf('2026-05-24', today) === 'baby' && ageGroupOf('2026-05-23', today) === 'young', 'baby ends at 6 months')
  ok(ageGroupOf('2018-11-24', today) === 'adult' && ageGroupOf('2018-11-23', today) === 'senior', 'senior starts at 8 years')
  ok(ageGroupRange('robot', today) === null, 'an unknown group has no range')
  // The label and the SQL filter must agree on every date.
  for (let days = 0; days < 4000; days += 37) {
    const birth = subtractDays(today, days)
    const range = ageGroupRange(ageGroupOf(birth, today), today)
    ok(range && (!range.after || birth > range.after) && (!range.onOrBefore || birth <= range.onOrBefore), `range disagrees at ${birth}`)
  }
})

await check('age: saved as an estimate or an exact date, shown live, and filtered by group', async () => {
  const today = todayISO()
  const pup = await savePet(null, { name: 'Pip Squeak', species: 'dog', photoIds: [mediaA], location: 'Penang', ageValue: 3, ageUnit: 'months' })
  let pet = (await getPetById(pup.id))!
  ok(pet.birthDate === estimateBirthDate(3, 'months', today) && pet.birthDateEstimated === true, 'stored as an estimated birth date')
  ok(pet.ageDescription === 'About 3 months' && pet.ageGroup === 'baby', `live age ${pet.ageDescription} / ${pet.ageGroup}`)
  const babies = await queryPets({ ageGroup: 'baby' })
  ok(babies.docs.some((p) => p.slug === pup.slug && p.ageDescription === 'About 3 months'), 'the filter and the list use the live age')
  ok(!(await queryPets({ ageGroup: 'senior' })).docs.some((p) => p.slug === pup.slug), 'not senior')

  const before = pet.birthDate
  await savePet(pup.id, { breed: 'Beagle', birthDate: before })
  pet = (await getPetById(pup.id))!
  ok(pet.birthDate === before && pet.birthDateEstimated === true, 'saving the same date again keeps it an estimate')

  await savePet(pup.id, { birthDate: estimateBirthDate(7, 'years', today) })
  pet = (await getPetById(pup.id))!
  ok(!pet.birthDateEstimated && pet.ageGroup === 'adult' && pet.ageDescription === '7 years', `exact date ${pet.ageDescription}`)

  await savePet(pup.id, { birthDate: '', ageValue: 2, ageUnit: 'years' })
  pet = (await getPetById(pup.id))!
  ok(pet.birthDateEstimated && pet.ageDescription === 'About 2 years', 'a blank date next to an age means use the age')

  ok((await fieldErrors(savePet(pup.id, { ageValue: 3 }))).ageUnit, 'a number needs a unit')
  ok((await fieldErrors(savePet(pup.id, { ageUnit: 'years' }))).ageValue, 'a unit needs a number')
  ok((await fieldErrors(savePet(pup.id, { birthDate: '2020-01-01', ageValue: 2, ageUnit: 'years' }))).ageValue, 'a date and an age together')
  ok((await fieldErrors(savePet(pup.id, { birthDate: '2999-01-01' }))).birthDate, 'a birth date in the future')
  ok((await fieldErrors(savePet(pup.id, { ageValue: 1.5, ageUnit: 'years' }))).ageValue, 'a whole number')

  await savePet(pup.id, { ageDescription: 'young adult', ageGroup: 'young' })
  await savePet(pup.id, { birthDate: null })
  pet = (await getPetById(pup.id))!
  ok(pet.birthDate === null && !pet.birthDateEstimated && pet.ageDescription === 'young adult' && pet.ageGroup === 'young', 'cleared: back to the typed text')
  ok((await queryPets({ ageGroup: 'young' })).docs.some((p) => p.slug === pup.slug), 'a pet without a birth date is filtered by its picked group')
  await deletePet(pup.id)
})

await check('an image in use cannot be deleted; it can once nothing uses it', async () => {
  const msg = await userError(removeUpload(mediaA))
  ok(/still used/.test(msg), msg)
  for (const p of (await queryPets({ includeUnlisted: true })).docs) await deletePet(p.id)
  await removeUpload(mediaA)
})

// --- pages --------------------------------------------------------------------------------
await check('pages: reserved slug refused; draft stays private until published', async () => {
  ok((await fieldErrors(savePageDetails(null, { title: 'X', slug: 'pets' }))).slug, 'reserved')
  ok((await fieldErrors(savePageDetails(null, { title: 'X', slug: 'media' }))).slug, 'media reserved')
  const page = await savePageDetails(null, { title: 'About', slug: 'about' })
  const layout = { root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'a', heading: 'Hi' } }, { type: 'PetGrid', props: { id: 'g', pets: [{ id: 1 }] } }] }
  await saveDraft(page.id, layout)
  ok((await getPublishedPage('about')) === null, 'a draft must not be public')
  await publishPage(page.id)
  const live = (await getPublishedPage('about'))!
  const grid = (live.puckData as { content: Array<{ props: Record<string, unknown> }> }).content[1]
  ok(!('pets' in grid.props), 'transient pets prop must be stripped')
  await saveDraft(page.id, { ...layout, content: [] })
  ok(((await getPublishedPage('about'))!.puckData as { content: unknown[] }).content.length === 2, 'editing a draft must not change the live page')
  ok((await listPages())[0].hasUnpublishedChanges, 'unpublished changes flagged')
  await unpublishPage(page.id)
  ok((await getPublishedPage('about')) === null, 'unpublished')
  ok((await fieldErrors(savePageDetails(null, { title: 'Dup', slug: 'about' }))).slug, 'duplicate page slug')
})

await check('pages: archive first, then restore or delete; archived pages are off the site and read-only', async () => {
  const page = await savePageDetails(null, { title: 'Old news', slug: 'old-news' })
  const layout = { root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'a', heading: 'News' } }] }
  await publishPage(page.id, layout)
  ok(/Archive the page before deleting/.test(await userError(deletePage(page.id))), 'a page in use cannot be deleted')

  await archivePage(page.id)
  await archivePage(page.id) // twice is fine
  ok((await getPublishedPage('old-news')) === null, 'an archived page is off the site')
  ok((await listPages()).find((p) => p.id === page.id)!.state === 'archived', 'listed as archived')
  ok(/archived/.test(await userError(saveDraft(page.id, layout))), 'no draft saves while archived')
  ok(/archived/.test(await userError(publishPage(page.id))), 'no publishing while archived')
  ok(/archived/.test(await userError(savePageDetails(page.id, { title: 'New' }))), 'no detail edits while archived')
  ok(/archived/.test(await userError(restorePageVersion(page.id, 1))), 'no version restores while archived')
  ok((await fieldErrors(savePageDetails(null, { title: 'Taken', slug: 'old-news' }))).slug, 'an archived page keeps its address')

  await restorePage(page.id)
  ok((await getPublishedPage('old-news')) !== null, 'restoring brings a published page back as it was')
  const restoredVersion = (await getPageById(page.id))!.updatedAt.getTime()
  ok(/not archived/.test(await userError(restorePage(page.id))) && (await getPageById(page.id))!.updatedAt.getTime() === restoredVersion, 'restoring a page that is not archived is refused and changes nothing')
  await archivePage(page.id)
  await deletePage(page.id)
  ok((await getPageById(page.id)) === null, 'deleted once archived')
  ok(/not found/i.test(await userError(deletePage(page.id))), 'a missing page')
})

await check('pages: one version per publish cycle; drafts update the open version; a restore is always a new version (also with publish); the latest 50 kept', async () => {
  const [admin] = await listUsers()
  const page = await savePageDetails(null, { title: 'History', slug: 'history' })
  const layout = (heading: string) => ({ root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'a', heading } }] })
  const heading = (data: unknown) => (data as { content: Array<{ props: { heading: string } }> }).content[0].props.heading
  const shape = async () => (await listPageVersions(page.id)).map((v) => `${v.number}:${v.kind}`).join(',')

  // Version 1 collects every draft save until it is published.
  await saveDraft(page.id, layout('one'), undefined, admin.id)
  await saveDraft(page.id, layout('one-b'), undefined, admin.id)
  ok((await shape()) === '1:draft', `drafts update version 1 in place: ${await shape()}`)
  ok(heading(await getPageVersionData(page.id, 1)) === 'one-b', 'version 1 holds the latest draft')
  await publishPage(page.id, undefined, undefined, admin.id)
  ok((await shape()) === '1:published', `publishing closes version 1: ${await shape()}`)
  ok((await listPageVersions(page.id))[0].createdBy === admin.name, 'records who saved it')

  // Nothing opens while the draft is still what was published; the first real change opens version 2.
  await saveDraft(page.id, layout('one-b'))
  ok((await shape()) === '1:published', 'saving the published layout again opens nothing')
  await saveDraft(page.id, layout('two'))
  await saveDraft(page.id, layout('two-b'))
  ok((await shape()) === '2:draft,1:published', `changes after a publish are version 2: ${await shape()}`)
  await publishPage(page.id)
  await publishPage(page.id)
  ok((await shape()) === '2:published,1:published', `a re-publish adds nothing: ${await shape()}`)
  ok(heading(await getPageVersionData(page.id, 2)) === 'two-b', 'version 2 is what went live')

  // Restore: a new version holding the old layout, which remembers its source.
  const opened = (await getPageById(page.id))!.updatedAt.getTime()
  const restored = await restorePageVersion(page.id, 1, { baseVersion: opened, by: admin.id })
  ok(restored.number === 3, `version 1 goes into the open version 3: ${restored.number}`)
  let versions = await listPageVersions(page.id)
  ok(versions[0].kind === 'draft' && versions[0].restoredFrom === 1, 'version 3 is open and came from version 1')
  ok(heading((await getPageById(page.id))!.puckDraft) === 'one-b', 'the draft is version 1 again')
  ok(heading((await getPublishedPage('history'))!.puckData) === 'two-b', 'the live page is unchanged until published')
  // A save without a base version stamps Date.now(), which can share a millisecond with `opened`
  // and make the stale check below pass by accident. (The builder and the table always send one.)
  await new Promise((resolve) => setTimeout(resolve, 2))
  await saveDraft(page.id, layout('three'))
  versions = await listPageVersions(page.id)
  ok(versions[0].number === 3 && versions[0].restoredFrom === 1, 'later saves stay in version 3 and keep the mark')
  ok(/already the draft/.test(await userError(restorePageVersion(page.id, 3))), 'the open version cannot be restored onto itself')
  ok(/changed somewhere else/.test(await userError(restorePageVersion(page.id, 2, { baseVersion: opened }))), 'a stale restore is refused')
  ok(/no longer exists/.test(await userError(restorePageVersion(page.id, 99))), 'a missing version')

  // Restoring over unpublished work keeps that work: version 3 (an open draft) stays as it was and
  // version 1 comes back as a new version 4. Nothing is overwritten or renumbered.
  const before = (await getPageById(page.id))!.updatedAt.getTime()
  const again = await restorePageVersion(page.id, 1, { baseVersion: before, by: admin.id })
  ok(again.number === 4, `restoring over an open draft starts version 4: ${again.number}`)
  ok(heading(await getPageVersionData(page.id, 3)) === 'three', 'the unpublished work in version 3 is kept')
  ok(heading(await getPageVersionData(page.id, 4)) === 'one-b', 'version 4 holds version 1')
  ok((await shape()) === '4:draft,3:draft,2:published,1:published', `history: ${await shape()}`)
  await saveDraft(page.id, layout('four'))
  ok((await shape()).startsWith('4:draft,3:draft'), 'later saves go into version 4, the new open one')

  // Restore and publish: one step, the restored version goes live, the history only grows.
  const base = (await getPageById(page.id))!.updatedAt.getTime()
  const rolled = await restoreAndPublishPageVersion(page.id, 2, { baseVersion: base, by: admin.id })
  ok(rolled.number === 5, `restore and publish makes version 5: ${rolled.number}`)
  ok(heading((await getPublishedPage('history'))!.puckData) === 'two-b', 'version 2 is live again')
  ok((await shape()) === '5:published,4:draft,3:draft,2:published,1:published', `history after the rollback: ${await shape()}`)
  ok((await listPageVersions(page.id))[0].restoredFrom === 2, 'version 5 says where it came from')
  ok(/changed somewhere else/.test(await userError(restoreAndPublishPageVersion(page.id, 1, { baseVersion: base }))), 'a stale restore and publish is refused, nothing goes live')
  ok(heading((await getPublishedPage('history'))!.puckData) === 'two-b', 'and the live page is untouched by the refused one')

  // Only the latest 50 versions are kept.
  for (let i = 0; i < 55; i++) {
    await saveDraft(page.id, layout(`v${i}`))
    await publishPage(page.id)
  }
  versions = await listPageVersions(page.id)
  ok(versions.length === 50 && versions[0].number === 60 && versions.at(-1)!.number === 11, `trimmed to 50: ${versions.length}, ${versions[0].number}..${versions.at(-1)!.number}`)

  // Deleting the page removes its history.
  await archivePage(page.id)
  await deletePage(page.id)
  const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(t.pageVersions).where(eq(t.pageVersions.pageId, page.id))
  ok(Number(n) === 0, 'versions go with the page')
})

await check('pages: on a live page, settings wait for publish and make versions; addresses cannot clash, even as drafts', async () => {
  const [admin] = await listUsers()
  const layout = { root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'a', heading: 'Hello' } }] }
  const page = await savePageDetails(null, { title: 'About us', slug: 'about-us' })
  await saveDraft(page.id, layout, undefined, admin.id)
  await publishPage(page.id, undefined, undefined, admin.id)
  const shape = async () => (await listPageVersions(page.id)).map((v) => `${v.number}:${v.kind}`).join(',')
  ok((await shape()) === '1:published', `published as version 1: ${await shape()}`)

  // A title and address change on the live page: a draft, visitors keep the old ones.
  await savePageDetails(page.id, { title: 'Who we are', slug: 'who-we-are', seoDescription: 'Our team.' }, { by: admin.id })
  let p = (await getPageById(page.id))!
  ok(p.title === 'About us' && p.slug === 'about-us', 'the live title and address are unchanged')
  ok(p.draftDetails?.title === 'Who we are' && p.draftDetails.slug === 'who-we-are' && p.draftDetails.seo.description === 'Our team.', 'the draft holds the new settings')
  ok((await getPublishedPage('about-us')) !== null && (await getPublishedPage('who-we-are')) === null, 'visitors still find it at the old address')
  ok((await listPages()).find((x) => x.id === page.id)?.hasUnpublishedChanges === true, 'it shows as having unpublished changes')
  ok((await shape()) === '2:draft,1:published', `a settings change opens version 2: ${await shape()}`)

  // Another page cannot take an address that is waiting to be published.
  ok((await fieldErrors(savePageDetails(null, { title: 'Clash', slug: 'who-we-are' }))).slug, 'a new page cannot take a pending address either')
  const other = await savePageDetails(null, { title: 'Other', slug: 'other' })
  ok((await fieldErrors(savePageDetails(other.id, { title: 'Other', slug: 'who-we-are' }))).slug, 'a pending address is taken')

  // Publishing applies the settings with the layout, in the same version.
  await publishPage(page.id, undefined, undefined, admin.id)
  p = (await getPageById(page.id))!
  ok(p.title === 'Who we are' && p.slug === 'who-we-are' && p.draftDetails === null, 'publishing applies the settings')
  ok((await getPublishedPage('who-we-are')) !== null && (await getPublishedPage('about-us')) === null, 'visitors now find it at the new address')
  ok((await shape()) === '2:published,1:published', `version 2 is what went live: ${await shape()}`)

  // Changing a setting back to what is live clears the draft.
  await savePageDetails(page.id, { title: 'Temporary', slug: 'who-we-are' })
  await savePageDetails(page.id, { title: 'Who we are', slug: 'who-we-are' })
  ok((await getPageById(page.id))!.draftDetails === null, 'settings back to the live ones leave no draft')

  // Restoring version 1 brings its title and address back, as a draft of a new version.
  const base = (await getPageById(page.id))!.updatedAt.getTime()
  const restored = await restorePageVersion(page.id, 1, { baseVersion: base, by: admin.id })
  p = (await getPageById(page.id))!
  ok(p.draftDetails?.title === 'About us' && p.draftDetails.slug === 'about-us' && p.title === 'Who we are', `the restore is a draft of the old settings (version ${restored.number})`)
  await publishPage(page.id)
  ok((await getPageById(page.id))!.slug === 'about-us', 'publishing the restore brings the old address back')

  // A page that is not live has nothing to protect: settings are written straight away.
  await unpublishPage(other.id)
  await savePageDetails(other.id, { title: 'Other page', slug: 'other' })
  ok((await getPageById(other.id))!.title === 'Other page', 'on a page that is not live, settings apply at once')

  for (const id of [page.id, other.id]) {
    await archivePage(id)
    await deletePage(id)
  }
})

await check('pages: the homepage always exists, starts from the built-in layout, keeps its address, cannot be archived or deleted', async () => {
  // Earlier checks created pages, so id 1 may already be taken by another page.
  const before = await listPages()
  const occupant = before.find((p) => p.id === 1)
  const occupantVersions = occupant ? (await listPageVersions(occupant.id)).length : 0
  ok((await ensureHomePage()) === 'created', 'created when missing')
  ok((await listPages()).find((p) => p.slug === 'home')!.id === 1, 'the homepage is id 1')
  if (occupant) {
    const moved = (await listPages()).find((p) => p.slug === occupant.slug)!
    ok(moved.id !== 1, 'the page that had id 1 moved')
    ok((await listPageVersions(moved.id)).length === occupantVersions, 'and its versions moved with it')
  }
  const fresh = await savePageDetails(null, { title: 'After home', slug: 'after-home' })
  ok(fresh.id > 1, `a new page gets a new id, no collision: ${fresh.id}`)
  // A homepage found under another id is moved back to 1, with its history.
  // A homepage found under another id swaps ids with the page on id 1, histories included.
  await db.update(t.pages).set({ id: 9999 }).where(eq(t.pages.slug, 'home'))
  await db.update(t.pages).set({ id: 1 }).where(eq(t.pages.id, fresh.id))
  ok((await ensureHomePage()) === 'moved', 'moved back')
  ok((await getPageById(1))!.slug === 'home' && (await listPageVersions(1)).length === 1, 'id 1 again, version 1 kept')
  ok((await getPageById(9999))!.slug === 'after-home', 'the other page took the homepage\'s old id (a swap)')
  fresh.id = 9999
  await archivePage(fresh.id)
  await deletePage(fresh.id)
  ok((await ensureHomePage()) === 'exists', 'not twice')
  const results = await Promise.all([ensureHomePage(), ensureHomePage()])
  ok(results.every((r) => r === 'exists'), 'parallel calls do not duplicate it')
  const home = (await listPages()).find((p) => p.slug === 'home')!
  ok(home.title === 'Home' && home.state === 'published' && !home.hasUnpublishedChanges, 'published, as the built-in layout')
  ok(home.latestVersion === 1, 'the built-in layout is version 1')
  const { DEFAULT_HOME_DATA } = await import('../src/puck/data')
  ok(JSON.stringify((await getPublishedPage('home'))!.puckData).length > 0 && (await listPageVersions(home.id))[0].kind === 'published', 'live and versioned')
  ok(Array.isArray(DEFAULT_HOME_DATA.content), 'built-in layout loaded')

  ok((await fieldErrors(savePageDetails(home.id, { slug: 'start' }))).slug, 'its address cannot change')
  await savePageDetails(home.id, { title: 'Welcome', slug: 'home' })
  ok((await getPageById(home.id))!.draftDetails?.title === 'Welcome', 'its title can change (as a draft: the homepage is live)')
  await publishPage(home.id)
  ok((await getPageById(home.id))!.title === 'Welcome', 'and goes live when published')
  ok(/cannot be archived/.test(await userError(archivePage(home.id))), 'cannot be archived')
  ok(/cannot be deleted/.test(await userError(deletePage(home.id))), 'cannot be deleted')
  await unpublishPage(home.id)
  ok((await getPublishedPage('home')) === null, 'can be unpublished (the built-in homepage shows instead)')
  ok((await ensureHomePage()) === 'exists', 'an unpublished homepage is not replaced')
  await publishPage(home.id)
})

await check('themes: created from a preset or duplicated, unique names, readable text enforced, active theme drives the settings', async () => {
  const before = await getSettings()
  const { id } = await createTheme({ name: 'Forest', preset: 'meadow' })
  ok((await getTheme(id))!.base === 'meadow', 'starts from the chosen preset')
  ok((await fieldErrors(createTheme({ name: 'forest', preset: 'ocean' }))).name, 'names are unique, ignoring case')
  ok((await fieldErrors(createTheme({ name: 'X', preset: 'nope' }))).preset, 'only real presets')

  // Unreadable text is refused, with the error on the colour set that causes it.
  const unreadable = await fieldErrors(updateTheme(id, { customTheme: { light: { text: '#f5f5f5', background: '#ffffff' } } }))
  ok(unreadable['customTheme.light.text'], `light text must be readable: ${JSON.stringify(unreadable)}`)
  ok((await fieldErrors(updateTheme(id, { customTheme: { radius: 'huge' } })))['customTheme.radius'], 'only known shapes')

  const saved = await updateTheme(id, { name: 'Forest floor', base: 'meadow', customTheme: { headingFont: 'lora', light: { primary: '#2f6b3a', tint: null }, dark: {} } })
  ok(saved.name === 'Forest floor' && saved.settings.headingFont === 'lora', 'name and fonts saved')
  // isEqual ignores key order: PostgreSQL's jsonb returns keys in its own order.
  ok(isEqual(saved.settings, { headingFont: 'lora', light: { primary: '#2f6b3a' } }), `cleared values are dropped: ${JSON.stringify(saved.settings)}`)

  const copy = await createTheme({ name: 'Forest floor copy', fromThemeId: id })
  ok(isEqual((await getTheme(copy.id))!.settings, saved.settings), 'a duplicate copies the customisations')

  // Using a theme lays it over the settings everything reads.
  await activateTheme({ themeId: id })
  let settings = await getSettings()
  ok(settings.activeThemeId === id && settings.theme === 'meadow' && settings.customize && settings.customTheme?.headingFont === 'lora', 'the active theme drives the settings')
  ok(settings.primaryColor === null, 'an old brand colour does not override the theme')
  ok((await listThemes()).activeThemeId === id, 'listed as in use')
  ok(/in use/.test(await userError(deleteTheme(id))), 'the theme in use cannot be deleted')

  // Back to a built-in preset as designed.
  await activateTheme({ preset: 'ocean' })
  settings = await getSettings()
  ok(settings.activeThemeId === null && settings.theme === 'ocean' && !settings.customize, 'a preset is used as it is')

  await deleteTheme(id)
  await deleteTheme(copy.id)
  ok((await getTheme(id)) === null, 'deleted')
  ok(/no longer exists/.test(await userError(activateTheme({ themeId: id }))), 'a deleted theme cannot be used')
  await activateTheme({ preset: before.theme })
})

await check('theme variables for plugin authors: every documented one is in the theme CSS of every preset, light and dark, keeps its contrast pairs, is in the stylesheet fallback and on the theming page of the docs site', async () => {
  const { readFileSync } = await import('node:fs')
  const declared = (rule: string | undefined) => new Set([...(rule ?? '').matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]))
  ok(THEME_VARIABLES.length > 0 && new Set(THEME_VARIABLES.map((v) => v.name)).size === THEME_VARIABLES.length, 'the list has no duplicates')
  for (const preset of PRESET_KEYS) {
    const theme = resolveTheme({ theme: preset })
    const css = themeCss(theme)
    // The light rule holds every variable; both dark rules (system setting, and the visitor's toggle) redeclare the colours.
    const light = declared(css.match(/^html:root\{([^}]*)\}/m)?.[1])
    const darkToggle = declared(css.match(/html:root\[data-mode="dark"\]\{([^}]*)\}/)?.[1])
    const darkSystem = declared(css.match(/@media \(prefers-color-scheme: dark\)\{html:root:not\(\[data-mode="light"\]\)\{([^}]*)\}\}/)?.[1])
    for (const v of THEME_VARIABLES) {
      ok(light.has(v.name), `${preset}: ${v.name} is missing from the light theme CSS`)
      if (v.changesWithMode) {
        ok(darkToggle.has(v.name) && darkSystem.has(v.name), `${preset}: ${v.name} is missing from the dark theme CSS`)
      } else {
        ok(!(v.name in theme.dark), `${preset}: ${v.name} changes in dark mode, so changesWithMode should be true`)
      }
      for (const mode of ['light', 'dark'] as const) {
        const tokens = { ...theme.shared, ...theme[mode] }
        for (const background of v.readableOn ?? []) {
          const ratio = contrast(tokens[v.name], tokens[background])
          ok(ratio >= 4.5, `${preset} ${mode}: ${v.name} on ${background} is ${ratio.toFixed(2)}:1, below the documented 4.5:1`)
        }
      }
    }
  }
  const fallback = declared(readFileSync('src/app/(frontend)/styles.css', 'utf8').match(/:root\s*\{([^}]*)\}/)?.[1])
  const docs = readFileSync('../docs/content/docs/developers/plugins/theming.mdx', 'utf8')
  for (const v of THEME_VARIABLES) {
    ok(fallback.has(v.name), `${v.name} is missing from the :root fallback in styles.css`)
    ok(docs.includes(`\`${v.name}\``), `${v.name} is not described in apps/docs/content/docs/developers/plugins/theming.mdx`)
  }
})

await check('pages: the Pets page is a system page at id 2, keeps /pets, cannot be archived or deleted', async () => {
  await ensureHomePage()
  // A page may already sit on id 2: it moves out of the way, keeping its history.
  const other = (await listPages()).find((p) => p.id === 2)
  const otherVersions = other ? (await listPageVersions(other.id)).length : 0
  ok(['created', 'moved', 'exists'].includes(await ensurePetsPage()), 'ensured')
  const pets = (await getPageById(2))!
  ok(pets.slug === 'pets' && pets.status === 'published', 'the Pets page is id 2, published')
  ok((await getPageById(1))!.slug === 'home', 'the homepage stays at id 1')
  if (other && other.slug !== 'pets') {
    const moved = (await listPages()).find((p) => p.slug === other.slug)!
    ok(moved.id !== 2 && (await listPageVersions(moved.id)).length === otherVersions, 'the page on id 2 moved with its history')
  }
  ok((await ensurePetsPage()) === 'exists', 'not twice')
  const layout = (await getPublishedPage('pets'))!.puckData as { content: Array<{ type: string }> }
  ok(layout.content[0].type === 'PetCatalog', 'starts as the catalogue')

  // Its own reserved address is fine for it, and for nobody else.
  await savePageDetails(2, { title: 'Meet the pets', slug: 'pets' })
  ok((await getPageById(2))!.draftDetails?.title === 'Meet the pets', 'its title can change (as a draft: the Pets page is live)')
  await publishPage(2)
  ok((await getPageById(2))!.title === 'Meet the pets', 'and goes live when published')
  ok((await fieldErrors(savePageDetails(2, { slug: 'animals' }))).slug, 'its address cannot change')
  ok((await fieldErrors(savePageDetails(null, { title: 'Copy', slug: 'pets' }))).slug, 'no other page can take /pets')
  ok(/cannot be archived/.test(await userError(archivePage(2))), 'cannot be archived')
  ok(/cannot be deleted/.test(await userError(deletePage(2))), 'cannot be deleted')
  await savePageDetails(2, { title: 'Adoptable pets', slug: 'pets' })
})

await check('pages: the Pet page template is a system page at id 3 with the pet blocks; /pet-page is reserved; it cannot be archived or deleted', async () => {
  await ensurePetsPage()
  ok(['created', 'moved', 'exists'].includes(await ensurePetPageTemplate()), 'ensured')
  ok((await ensurePetPageTemplate()) === 'exists', 'not twice')
  const template = (await getPageById(3))!
  ok(template.slug === 'pet-page' && template.status === 'published', 'the template is id 3, published')
  ok((await getPageById(1))!.slug === 'home' && (await getPageById(2))!.slug === 'pets', 'the homepage and the Pets page keep ids 1 and 2')
  const layout = (await getPublishedPage('pet-page'))!.puckData as { content: Array<{ type: string }> }
  ok(layout.content.map((block) => block.type).join() === 'PetGallery,PetSummary,PetDescription,PetHealth,PetPersonality,PetTimeline,MorePets', 'starts with the pet blocks')
  ok((await fieldErrors(savePageDetails(3, { slug: 'pet-layout' }))).slug, 'its address cannot change')
  ok((await fieldErrors(savePageDetails(null, { title: 'Copy', slug: 'pet-page' }))).slug, 'no other page can take /pet-page')
  ok(/cannot be archived/.test(await userError(archivePage(3))), 'cannot be archived')
  ok(/cannot be deleted/.test(await userError(deletePage(3))), 'cannot be deleted')
})

await check('pet placeholders: {pet} and friends are filled, missing values leave no gaps, unknown words stay', async () => {
  const pet = { name: 'Maple', speciesLabel: 'Cat', breed: null, ageLabel: 'About 3 years', sexLabel: 'Female', location: 'Ipoh, Perak' }
  ok(fillPetPlaceholders('Ask about {pet} on WhatsApp', pet) === 'Ask about Maple on WhatsApp', 'the name')
  ok(fillPetPlaceholders('Meet {pet}, a {breed} {species} in {location}', pet) === 'Meet Maple, a Cat in Ipoh, Perak', 'a missing breed leaves no double space')
  ok(fillPetPlaceholders('{pet} ({age}, {sex}) {price}', pet) === 'Maple (About 3 years, Female) {price}', 'unknown placeholders stay as typed')
  ok(fillPetPlaceholders('Hi {pet}', { ...pet, name: '{species} $& $1' }) === 'Hi {species} $& $1', 'a name is inserted as is, never filled again')
})

await check('more pets like this: available, listed pets of the same species first, then the same state, never the pet itself', async () => {
  // Its own photo: earlier checks delete the shared one.
  const photo = await saveUpload({ data: png, alt: 'Similar pets' })
  const make = (name: string, species: string, state: string, extra: Record<string, unknown> = {}) =>
    savePet(null, { name, species, city: 'Town', state, photoIds: [photo.id], ...extra })
  const pet = await make('Axo One', 'axolotl', 'Zedland')
  const sameSpecies = await make('Axo Two', 'axolotl', 'Elsewhere')
  const adopted = await make('Axo Adopted', 'axolotl', 'Zedland', { status: 'adopted' })
  const unlisted = await make('Axo Hidden', 'axolotl', 'Zedland', { unlisted: true })
  const sameState = await make('Quokka Near', 'quokka', 'Zedland')
  try {
    const top = await rankSimilarPets({ id: pet.id, species: 'axolotl', state: 'Zedland' }, 2)
    ok(top.map((p) => p.id).join() === `${sameSpecies.id},${sameState.id}`, `same species, then same state: ${top.map((p) => p.name)}`)
    const all = await rankSimilarPets({ id: pet.id, species: 'axolotl', state: 'Zedland' }, 12)
    const ids = new Set(all.map((p) => p.id))
    ok(!ids.has(pet.id) && !ids.has(adopted.id) && !ids.has(unlisted.id), 'never itself, adopted or unlisted pets')
    ok(ids.size === all.length && all.length <= 12, 'no pet twice, at most the limit')
    ok((await rankSimilarPets({ id: pet.id, species: 'axolotl', state: null }, 99)).length <= 12, 'the limit is clamped')
  } finally {
    for (const p of [pet, sameSpecies, adopted, unlisted, sameState]) await deletePet(p.id)
    await removeUpload(photo.id)
  }
})

await check('pet timeline: entries checked (day, time, title, rich text, photos), newest first, edited field by field, capped per pet even in parallel, photos in use, on the pet page, gone with the pet', async () => {
  const photo = await saveUpload({ data: png, alt: 'Timeline photo' })
  const spare = await saveUpload({ data: png, alt: 'Spare photo' })
  const pet = await savePet(null, { name: 'Timmy Line', species: 'dog', photoIds: [photo.id], unlisted: true })
  const writer = await createUser({ email: 'timeline-writer@example.test', name: 'Tia Writer', password: 'timeline-password-1', role: 'editor' })
  const para = (text: string, marks?: unknown[]) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] })
  let petGone = false
  try {
    // Checks, one error per field.
    const missing = await fieldErrors(addTimelineEntry(pet.id, {}, null))
    ok(missing.date && missing.title, `day and title are required: ${JSON.stringify(missing)}`)
    for (const [label, input, key] of [
      ['a day that does not exist', { date: '2026-02-30', title: 'x' }, 'date'],
      ['a day in the wrong format', { date: '30/01/2026', title: 'x' }, 'date'],
      ['a blank day', { date: '', title: 'x' }, 'date'],
      ['a time past 23:59', { date: '2026-01-02', time: '24:00', title: 'x' }, 'time'],
      ['a time without the leading zero', { date: '2026-01-02', time: '9:30', title: 'x' }, 'time'],
      ['a blank title', { date: '2026-01-02', title: '   ' }, 'title'],
      ['a title too long', { date: '2026-01-02', title: 'x'.repeat(TIMELINE_TITLE_MAX + 1) }, 'title'],
      ['text too long', { date: '2026-01-02', title: 'x', body: 'y'.repeat(TIMELINE_TEXT_MAX_CHARS + 1) }, 'body'],
      ['a heading in the text', { date: '2026-01-02', title: 'x', body: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'x' }] }] } }, 'body'],
      ['a javascript: link', { date: '2026-01-02', title: 'x', body: { type: 'doc', content: [para('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])] } }, 'body'],
      ['too many photos', { date: '2026-01-02', title: 'x', photoIds: Array.from({ length: TIMELINE_MAX_PHOTOS + 1 }, (_, i) => i + 1) }, 'photoIds'],
      ['a photo id that is not one', { date: '2026-01-02', title: 'x', photoIds: ['1e3'] }, 'photoIds'],
      ['a photo that does not exist', { date: '2026-01-02', title: 'x', photoIds: [2_000_000_000] }, 'photoIds'],
    ] as const) {
      ok((await fieldErrors(addTimelineEntry(pet.id, input, null)))[key], `${label} is a field error on ${key}`)
    }
    ok(/not found/i.test(await userError(addTimelineEntry(2_000_000_000, { date: '2026-01-02', title: 'x' }, null))), 'the pet must exist')

    // Added: text rebuilt from allowed parts, a plain string taken as paragraphs, photos resolved, the creator named.
    const first = await addTimelineEntry(
      pet.id,
      { date: '2026-01-05', title: '  Arrived   at the shelter ', body: { type: 'doc', content: [para('Shy', [{ type: 'bold' }, { type: 'bold' }, { type: 'link', attrs: { href: '/pets', target: '_blank' } }])] }, photoIds: [photo.id, photo.id] },
      writer.id,
    )
    ok(first.title === 'Arrived at the shelter' && first.time === null, `title tidied: ${first.title}`)
    const marks = (first.body!.content[0] as { content: Array<{ marks: unknown[] }> }).content[0]!.marks
    ok(JSON.stringify(marks) === JSON.stringify([{ type: 'bold' }, { type: 'link', attrs: { href: '/pets' } }]), `text rebuilt: ${JSON.stringify(marks)}`)
    ok(first.photoIds.join() === String(photo.id) && first.photos.length === 1 && first.photos[0]!.url === photo.url && first.photos[0]!.alt === 'Timeline photo' && first.photos[0]!.thumbnailUrl, 'photos deduplicated and resolved')
    ok(first.createdByName === 'Tia Writer' && typeof first.createdAt === 'string', 'the creator is named, times are strings')
    const plain = await addTimelineEntry(pet.id, { date: '2026-01-05', time: '14:30', title: 'Vet visit', body: 'Line one\nLine two' }, null)
    ok(richTextToPlain(plain.body!) === 'Line one\nLine two' && plain.time === '14:30', 'plain text becomes paragraphs')
    const morning = await addTimelineEntry(pet.id, { date: '2026-01-05', time: '08:00', title: 'Breakfast' }, null)
    const older = await addTimelineEntry(pet.id, { date: '2025-12-31', title: 'Found' }, null)
    const later = await addTimelineEntry(pet.id, { date: '2026-03-01', title: 'Foster home' }, null)

    // Newest first: by day, then time (no time = start of the day), then id.
    const order = (await listTimeline(pet.id)).map((e) => e.id)
    ok(order.join() === [later.id, plain.id, morning.id, first.id, older.id].join(), `newest first: ${order}`)

    // Edited: only the fields sent change; changedFields names them (and nothing derived).
    const updated = await updateTimelineEntry(first.id, { time: '07:15', photoIds: [spare.id, photo.id] })
    ok(updated.title === 'Arrived at the shelter' && updated.date === '2026-01-05' && updated.time === '07:15' && updated.body !== null, 'other fields kept')
    ok(updated.photos.map((p) => p.url).join() === [spare.url, photo.url].join(), 'photo order kept')
    const fields = changedFields(first, updated, ['id', 'petId', 'photos', 'createdByName']).sort()
    ok(fields.join() === 'photoIds,time', `changed fields: ${fields}`)
    const cleared = await updateTimelineEntry(first.id, { time: null, body: null, photoIds: [] })
    ok(cleared.time === null && cleared.body === null && cleared.photoIds.length === 0, 'time, text and photos can be cleared')
    ok((await fieldErrors(updateTimelineEntry(first.id, { title: '' }))).title, 'the title cannot be cleared')
    ok((await fieldErrors(updateTimelineEntry(first.id, { date: null }))).date, 'the day cannot be cleared')
    ok(/not found/i.test(await userError(updateTimelineEntry(2_000_000_000, { title: 'x' }))), 'editing a missing entry')

    // A photo in a timeline is in use; the message says where.
    await updateTimelineEntry(first.id, { photoIds: [spare.id] })
    ok(/timeline/.test(await userError(removeUpload(spare.id))), 'a timeline photo cannot be deleted')

    // The pet page (public and editor preview) carries the entries, newest first; an unlisted pet's too.
    const page = await getPetPage(pet.slug)
    ok(page?.timeline.map((e) => e.id).join() === order.join(), 'the pet page has the timeline, newest first')
    ok((await getPetPagePreview(pet.id))?.timeline.length === 5, 'the editor preview too')

    // Deleted one by one.
    const gone = await deleteTimelineEntry(morning.id)
    ok(gone.petId === pet.id && (await getTimelineEntry(morning.id)) === null, 'deleted')
    ok(/not found/i.test(await userError(deleteTimelineEntry(morning.id))), 'deleting twice')

    // The creator's account goes: the entry stays, unnamed.
    await removeAccount(writer.id)
    ok((await getTimelineEntry(first.id))?.createdByName === null, 'a deleted account leaves the entry without a name')

    // At most TIMELINE_MAX_ENTRIES per pet, counted under a lock: parallel adds stop exactly at the cap.
    const have = (await listTimeline(pet.id)).length
    const room = 3
    const { db: cdb, t: ct } = await getDatabase()
    const filler = TIMELINE_MAX_ENTRIES - have - room
    for (let i = 0; i < filler; i += 50) {
      await cdb.insert(ct.petTimelineEntries).values(Array.from({ length: Math.min(50, filler - i) }, (_, j) => ({ petId: pet.id, date: '2020-01-01', title: `Filler ${i + j}`, photoIds: [] })))
    }
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => addTimelineEntry(pet.id, { date: '2026-04-01', title: `Parallel ${i}` }, null)))
    const passed = results.filter((r) => r.status === 'fulfilled').length
    ok(passed === room, `expected exactly ${room} of 8 parallel adds to pass, got ${passed}`)
    ok((await listTimeline(pet.id)).length === TIMELINE_MAX_ENTRIES, 'the cap holds')
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
    ok(refused?.reason instanceof UserError && /at most/.test(refused.reason.message), 'the others are told why')

    // Permissions: viewing is pets:view, every change pets:edit and logged; audit cannot change it.
    const { readFileSync } = await import('node:fs')
    const source = readFileSync('src/server/actions/pet-timeline.ts', 'utf8')
    for (const name of ['addPetTimelineEntryAction', 'updatePetTimelineEntryAction', 'deletePetTimelineEntryAction']) {
      const body = source.split(`export async function ${name}`)[1]?.split(/^export /m)[0] ?? ''
      ok(/requirePermission\('pets:edit'\)/.test(body) && /recordActivity\(/.test(body) && /assertId\(/.test(body), `${name} needs pets:edit, checks the id and is logged`)
    }
    ok(/requirePermission\('pets:view'\)/.test(source.split('export async function listPetTimelineAction')[1]!.split(/^export /m)[0]!), 'listing needs pets:view')
    ok(!can('audit', 'pets:edit') && can('audit', 'pets:view') && can('editor', 'pets:edit'), 'audit views the timeline but cannot change it')

    // Deleting the pet takes its entries with it, and the photo is free again.
    await deletePet(pet.id)
    petGone = true
    const [{ n }] = await cdb.select({ n: sql<number>`count(*)` }).from(ct.petTimelineEntries).where(eq(ct.petTimelineEntries.petId, pet.id))
    ok(Number(n) === 0, 'entries are deleted with the pet')
    await removeUpload(spare.id)
  } finally {
    if (!petGone) await deletePet(pet.id).catch(() => undefined)
    await removeAccount(writer.id).catch(() => undefined)
    await removeUpload(spare.id).catch(() => undefined)
    await removeUpload(photo.id).catch(() => undefined)
  }
})

// --- settings -----------------------------------------------------------------------------
await check('draft timeline entries: hidden from the pet\'s page and from any caller that does not ask for them; only the option makes one; a draft-only change is refused once live', async () => {
  const photo = await saveUpload({ data: png, alt: 'Draft timeline photo' })
  const pet = await savePet(null, { name: 'Draft Timeline Pet', species: 'dog', photoIds: [photo.id] })
  try {
    const draft = await addTimelineEntry(pet.id, { date: '2026-03-01', title: 'Agent draft' }, null, { draft: true })
    const sneaky = await addTimelineEntry(pet.id, { date: '2026-03-02', title: 'Sneaky', draft: true }, null)
    ok(draft.draft === true && sneaky.draft === false, 'only the option makes a draft')
    ok(!(await listTimeline(pet.id)).some((e) => e.id === draft.id), 'a plain read leaves drafts out')
    ok((await listTimeline(pet.id, { includeDrafts: true })).some((e) => e.id === draft.id), 'the admin read includes them')
    ok(!(await getPetPagePreview(pet.id))?.timeline.some((e) => e.id === draft.id), 'the pet\'s page data holds none')
    ok(((await getTimelineEntry(draft.id))?.draft) === true, 'a single read says it is a draft')

    const edited = await updateTimelineEntry(draft.id, { title: 'Agent draft edited' }, { onlyDraft: true })
    ok(edited.title === 'Agent draft edited' && edited.draft === true, 'a draft can be changed')
    const live = await publishTimelineEntry(draft.id)
    ok(live.petId === pet.id && (await listTimeline(pet.id)).some((e) => e.id === draft.id), 'published: a plain read has it now')
    ok(/live now/i.test(await userError(updateTimelineEntry(draft.id, { title: 'Too late' }, { onlyDraft: true }))), 'a live entry is refused')
    ok((await getTimelineEntry(draft.id))?.title === 'Agent draft edited', 'and left as it was')
    ok((await updateTimelineEntry(draft.id, { title: 'A person edits' })).title === 'A person edits', 'a person can still edit a live entry')
    ok(/already live/i.test(await userError(publishTimelineEntry(draft.id))), 'publishing twice says so')
    ok(/not found/i.test(await userError(publishTimelineEntry(2_000_000_000))), 'publishing a missing entry says so')
  } finally {
    await deletePet(pet.id)
  }
})

await check('privacy policy: one of your own pages, linked only while live; built-in, archived and missing pages refused; deleting the page clears it', async () => {
  const page = await savePageDetails(null, { title: 'Privacy policy', slug: 'privacy-check' })
  await saveDraft(page.id, { root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'p', heading: 'Your data' } }] })
  ok((await fieldErrors(updateSettings({ privacyPageId: 1 }))).privacyPageId, 'the homepage is refused')
  ok((await fieldErrors(updateSettings({ privacyPageId: 2_000_000 }))).privacyPageId, 'a missing page is refused')
  await updateSettings({ privacyPageId: page.id })
  ok((await getSettings()).privacyPageId === page.id, 'a draft page can be chosen')
  ok((await getPrivacyPolicy()) === null, 'but it is not linked until it is live')
  await publishPage(page.id)
  const live = await getPrivacyPolicy()
  ok(live?.id === page.id && live.href === '/privacy-check' && live.title === 'Privacy policy', `linked once live: ${JSON.stringify(live)}`)
  await unpublishPage(page.id)
  ok((await getPrivacyPolicy()) === null, 'unpublished: not linked')
  await archivePage(page.id)
  ok((await getPrivacyPolicy()) === null, 'archived: not linked')
  ok((await fieldErrors(updateSettings({ privacyPageId: page.id }))).privacyPageId, 'an archived page cannot be chosen again')
  await deletePage(page.id)
  ok((await getSettings()).privacyPageId === null, 'deleting the page clears the setting')
  await updateSettings({ privacyPageId: null })
})

await check('search: the sitemap lists live pages and listed, not adopted pets (with photos); previews are never indexed; canonical, share cards and structured data', async () => {
  const photo = await saveUpload({ data: png, alt: 'Sitemap photo' })
  const listed = await savePet(null, { name: 'Sitemap Listed', species: 'cat', photoIds: [photo.id], location: 'Ipoh' })
  const adopted = await savePet(null, { name: 'Sitemap Adopted', species: 'cat', photoIds: [photo.id], location: 'Ipoh', status: 'adopted' })
  const hidden = await savePet(null, { name: 'Sitemap Hidden', species: 'cat', photoIds: [photo.id], location: 'Ipoh', unlisted: true })
  const live = await savePageDetails(null, { title: 'Sitemap live', slug: 'sitemap-live' })
  await saveDraft(live.id, { root: { props: {} }, zones: {}, content: [] })
  await publishPage(live.id)
  const draft = await savePageDetails(null, { title: 'Sitemap draft', slug: 'sitemap-draft' })
  try {
    const entries = await sitemapEntries()
    const urls = entries.map((entry) => entry.url)
    ok(urls[0] === absoluteUrl('/') && urls[1] === absoluteUrl('/pets'), `homepage and Pets page first: ${urls.slice(0, 2)}`)
    ok(urls.includes(absoluteUrl('/sitemap-live')) && !urls.includes(absoluteUrl('/sitemap-draft')), 'live pages in, drafts out')
    ok(!urls.includes(absoluteUrl('/pet-page')) && urls.filter((url) => url === absoluteUrl('/')).length === 1, 'never the Pet page template, the homepage once')
    const pet = entries.find((entry) => entry.url === absoluteUrl(`/pets/${listed.slug}`))
    ok(pet !== undefined && pet.images?.[0]?.startsWith(SITE_URL + '/media/') === true, `a listed pet with its main photo: ${JSON.stringify(pet)}`)
    ok(!urls.includes(absoluteUrl(`/pets/${adopted.slug}`)) && !urls.includes(absoluteUrl(`/pets/${hidden.slug}`)), 'adopted and unlisted pets left out')
    await archivePage(live.id)
    ok(!(await sitemapEntries()).some((entry) => entry.url === absoluteUrl('/sitemap-live')), 'archived pages left out')
  } finally {
    for (const id of [listed.id, adopted.id, hidden.id]) await deletePet(id)
    await deletePage(live.id)
    await archivePage(draft.id)
    await deletePage(draft.id)
    await removeUpload(photo.id)
  }

  // Previews and staging copies are never indexed.
  ok(searchIndexingAllowed({}) && searchIndexingAllowed({ VERCEL_ENV: 'production' }), 'production is indexed')
  ok(!searchIndexingAllowed({ VERCEL_ENV: 'preview' }) && !searchIndexingAllowed({ SEARCH_INDEXING: 'OFF' }), 'previews and SEARCH_INDEXING=off are not')

  // Canonical address, share card, and the robots rule kept on pages with their own metadata.
  const meta = pageMetadata({ path: '/about', siteName: 'Paws', title: 'About', description: 'Who we are', image: { url: '/media/a.webp', alt: 'Team', width: 1200, height: 630 } })
  ok((meta.alternates as { canonical: string }).canonical === '/about', 'canonical address')
  const og = meta.openGraph as { siteName: string; url: string; images: Array<{ width: number; alt: string }> }
  ok(og.siteName === 'Paws' && og.url === '/about' && og.images[0].width === 1200 && og.images[0].alt === 'Team', 'share card with the site name, address and image size')
  ok((meta.twitter as { card: string }).card === 'summary_large_image', 'a large card when there is an image')
  ok(JSON.stringify(pageMetadata({ path: '/x', siteName: 'Paws', robots: 'noindex-follow' }).robots) === JSON.stringify({ index: false, follow: true }), 'filtered catalogue: not indexed, links followed')

  // Structured data cannot end its <script> early, whatever an owner types.
  const ld = jsonLd(organizationLd({ siteName: 'Paws </script><script>alert(1)</script>', socials: [{ url: 'https://instagram.com/paws' }], whatsappNumber: '+60123456789' }))
  ok(!ld.includes('</script>') && JSON.parse(ld)['@graph'][0].name.includes('</script>'), 'the < is escaped, the text intact')
  ok(JSON.parse(ld)['@graph'][0].contactPoint.telephone === '+60123456789' && JSON.parse(ld)['@graph'][0].sameAs[0] === 'https://instagram.com/paws', 'contact and social profiles')
  const crumbs = petBreadcrumbsLd('Adoptable pets', { name: 'Mochi', slug: 'mochi' })
  ok(crumbs.itemListElement.map((item) => item.name).join(' › ') === 'Home › Adoptable pets › Mochi' && crumbs.itemListElement[2].item === absoluteUrl('/pets/mochi'), 'breadcrumbs')
})

await check('build slugs: oneBuilderPageSlug never gives the homepage, the Pets page or the Pet page template (the oldest live pages), and onePetSlug only a listed pet', async () => {
  ok((await getPublishedPage('home')) !== null, 'the homepage is live, so it would be found first if it were not left out')
  const page = await savePageDetails(null, { title: 'Build slug later', slug: 'build-slug-later' })
  try {
    await publishPage(page.id, { root: { props: {} }, zones: {}, content: [] })
    const slug = await oneBuilderPageSlug()
    ok(slug !== null && !['home', 'pets', 'pet-page'].includes(slug), `a page of the owners' own: ${slug}`)
    ok((await getPublishedPage(slug!)) !== null, `and it is live: ${slug}`)
    const petSlug = await onePetSlug()
    ok(petSlug === null || (await getPetBySlug(petSlug))?.unlisted === false, `a listed pet, or none: ${petSlug}`)
  } finally {
    await archivePage(page.id)
    await deletePage(page.id)
  }
})

await check('settings: invalid values give nested field errors; valid update is saved', async () => {
  const errs = await fieldErrors(
    updateSettings({
      siteName: '',
      primaryColor: 'orange',
      whatsappNumber: 'abc',
      theme: 'neon',
      nav: [{ label: 'Pets', href: 'javascript:alert(1)' }],
      socials: [{ platform: 'instagram', url: 'ftp://x' }],
      customTheme: { light: { background: '#ffffff', text: '#fafafa' } },
    }),
  )
  for (const key of ['siteName', 'primaryColor', 'whatsappNumber', 'theme', 'nav.0.href', 'socials.0.url']) ok(errs[key], `missing error for ${key}: ${JSON.stringify(errs)}`)
  const saved = await updateSettings({
    siteName: 'Happy Tails',
    theme: 'meadow',
    whatsappNumber: '012-345 6789',
    nav: [{ label: 'Pets', href: '/pets' }],
    socials: [{ platform: 'instagram', url: 'https://instagram.com/x' }],
    customize: true,
    customTheme: { radius: 'lg', light: { primary: '#0a7d3c' } },
  })
  ok(saved.siteName === 'Happy Tails' && saved.theme === 'meadow' && saved.nav.length === 1, 'saved')
  ok(saved.whatsappNumber === '+60123456789', `a local number is stored in E.164: ${saved.whatsappNumber}`)
  ok(/too short/.test((await fieldErrors(updateSettings({ whatsappNumber: '+60 12' }))).whatsappNumber ?? ''), 'a short number says why')
  ok((await updateSettings({ whatsappNumber: '+65 9123 4567' })).whatsappNumber === '+6591234567', 'another country keeps its code')
  await updateSettings({ whatsappNumber: '012-345 6789' })
  const again = await getSettings()
  ok(again.customTheme?.radius === 'lg' && again.customTheme?.light?.primary === '#0a7d3c', `customTheme ${JSON.stringify(again.customTheme)}`)
  ok(again.whatsappMessage?.includes('{pet}'), 'default message kept')
})

await check('settings: the site icon must be square and at least 32 px; it is served to every layout and cannot be deleted while used', async () => {
  const square = (size: number) => sharp({ create: { width: size, height: size, channels: 3, background: '#0a7d3c' } }).png().toBuffer()
  const wide = await saveUpload({ data: png, alt: 'Wide' })
  const tiny = await saveUpload({ data: await square(16), alt: 'Tiny' })
  const icon = await saveUpload({ data: await square(64), alt: 'Paw mark' })
  ok(/square/.test((await fieldErrors(updateSettings({ faviconId: wide.id }))).faviconId ?? ''), 'a 40 × 30 image is refused')
  ok(/at least 32/.test((await fieldErrors(updateSettings({ faviconId: tiny.id }))).faviconId ?? ''), 'a 16 px image is refused')
  ok((await fieldErrors(updateSettings({ faviconId: 2_000_000 }))).faviconId, 'a missing image is refused')
  const saved = await updateSettings({ faviconId: icon.id, logoId: wide.id })
  ok(saved.favicon?.id === icon.id && saved.logo?.id === wide.id, 'icon and logo are separate')
  const icons = siteIcons(saved) as { icon: Array<{ url: string; type?: string }> }
  ok(icons.icon[0].url === icon.url && icons.icon[0].type === 'image/png', `icon metadata ${JSON.stringify(icons)}`)
  ok(/site icon/.test(await userError(removeUpload(icon.id))), 'an image used as the site icon cannot be deleted')
  ok((await updateSettings({ faviconId: null, logoId: null })).favicon === null, 'the icon can be cleared')
  ok(siteIcons(await getSettings()) === undefined, 'no icon, no metadata')
  for (const media of [wide, tiny, icon]) await removeUpload(media.id)
})

await check('settings: partial theme updates merge; contrast is checked on the effective theme; bad shapes are errors', async () => {
  await updateSettings({ customTheme: { shadow: 'soft' } })
  const merged = (await getSettings()).customTheme
  ok(merged?.radius === 'lg' && merged?.shadow === 'soft' && merged?.light?.primary === '#0a7d3c', `not merged: ${JSON.stringify(merged)}`)
  ok((await fieldErrors(updateSettings({ customTheme: 'garbage' }))).customTheme, 'a string is not a theme')
  ok((await fieldErrors(updateSettings({ customTheme: { light: 5 } })))['customTheme.light'], 'light must be an object')
  // Light text on a dark page is fine...
  await updateSettings({ customTheme: { light: { background: '#101010', surface: '#1a1a1a', text: '#f5f5f5' } } })
  // ...but changing ONLY the background to near-white makes the text that is already stored unreadable.
  const errors = await fieldErrors(updateSettings({ customTheme: { light: { background: '#fafafa', surface: '#ffffff' } } }))
  ok(errors['customTheme.light.text'], `expected a contrast error, got ${JSON.stringify(errors)}`)
  await updateSettings({ customTheme: { light: { background: null, surface: null, text: null } } })
  ok(!(await getSettings()).customTheme?.light?.text, 'colours can be cleared one by one')
})

await check('HTTP route: change-password shares the per-user limit; sign-in needs JSON with an email', async () => {
  const { POST } = await import('../src/app/api/auth/[...all]/route')
  await createUser({ email: 'http@example.test', name: 'Http', password: 'http-password-123456', role: 'editor' })
  const auth = await getAuth()
  const signed = await auth.api.signInEmail({
    body: { email: 'http@example.test', password: 'http-password-123456' },
    headers: ip(60),
    returnHeaders: true,
  })
  const cookie = signed.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  const call = (path: string, body: unknown, headers: Record<string, string> = {}, type = 'application/json') =>
    POST(
      new Request(`http://localhost:3000/api/auth/${path}`, {
        method: 'POST',
        headers: { 'content-type': type, origin: 'http://localhost:3000', 'x-forwarded-for': '192.0.2.60', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    )

  // Guessing the current password over HTTP is limited like the server action: 5, then refused.
  const wrong = { currentPassword: 'definitely-wrong-password', newPassword: 'a-totally-new-password-1' }
  const codes: number[] = []
  for (let i = 0; i < 7; i++) codes.push((await call('change-password', wrong, { cookie })).status)
  ok(codes.slice(0, 5).every((c) => c !== 429), `the first five guesses reach Better Auth: ${codes}`)
  ok(codes.slice(5).every((c) => c === 429), `the sixth and seventh are refused: ${codes}`)
  ok((await call('change-password', wrong)).status === 401, 'without a session Better Auth answers 401')

  // Sign-in over HTTP: JSON with an email only.
  ok((await call('sign-in/email', 'email=a%40b.c&password=x', {}, 'application/x-www-form-urlencoded')).status === 415, 'form body')
  ok((await call('sign-in/email', '{nope')).status === 400, 'invalid JSON')
  ok((await call('sign-in/email', { password: 'x' })).status === 400, 'missing email')
  ok((await call('sign-in/social', {})).status === 404, 'other sign-in methods are closed')
  // Only the endpoints the app uses are open; everything else Better Auth ships is closed, including
  // ones that would skip this app's validation (update-user) or the last-admin rule (admin/*).
  for (const path of ['update-user', 'list-sessions', 'revoke-sessions', 'sign-up/email', 'request-password-reset', 'admin/set-role', 'change-email']) {
    ok((await call(path, {}, { cookie })).status === 404, `${path} must be closed`)
  }
  const { GET } = await import('../src/app/api/auth/[...all]/route')
  const session = await GET(new Request('http://localhost:3000/api/auth/get-session', { headers: { cookie } }))
  ok(session.status === 200, 'get-session stays open')
  const { db, t } = await getDatabase()
  await db.delete(t.rateLimits)
})

await check('input parsing: numbers, ids, flags, dates and control characters are strict', async () => {
  const num = (value: unknown) => {
    const f = new Fields({ n: value })
    return { value: f.number('n', { min: 0 }), error: f.errors.n }
  }
  ok(num(' ').value === null && !num(' ').error, 'whitespace-only is blank, not zero')
  ok(num('12.50').value === 12.5 && num(7).value === 7, 'plain numbers')
  for (const bad of ['0x10', '1e3', '--1', [5], true, {}, NaN, Infinity, -1, 1e12]) ok(num(bad).error, `should reject ${String(bad)}`)
  ok(Object.is(num(-0).value, 0), 'negative zero is stored as 0')

  const id = (value: unknown) => {
    const f = new Fields({ i: value })
    return { value: f.id('i'), error: f.errors.i }
  }
  ok(id('12').value === 12 && id(12).value === 12, 'ids')
  for (const bad of [true, [1], '1e2', '0', 0, -3, 1.5, 99_999_999_999, 'abc', {}]) ok(id(bad).error, `should reject id ${String(bad)}`)
  const list = new Fields({ x: [1, '2', 2] }).ids('x', { min: 1, max: 3 })
  ok(JSON.stringify(list) === '[1,2]', `ids dedupe and coerce: ${JSON.stringify(list)}`)

  const flag = (value: unknown) => {
    const f = new Fields({ b: value })
    return { value: f.flag('b'), error: f.errors.b }
  }
  ok(flag(true).value === true && flag('false').value === false && flag('true').value === true, 'booleans and the words')
  for (const bad of [0, 1, 'yes', [], {}, 'False ']) ok(flag(bad).error, `"${String(bad)}" must not become a boolean`)

  const date = (value: unknown) => {
    const f = new Fields({ d: value })
    return { value: f.date('d'), error: f.errors.d }
  }
  ok(date('2026-02-28').value === '2026-02-28' && date('2024-02-29').value === '2024-02-29', 'real dates, leap day included')
  for (const bad of ['2026-02-31', '2025-02-29', '2026-13-01', '26-1-1', 5]) ok(date(bad).error, `${String(bad)} is not a date`)

  const text = new Fields({ t: 'a\u0000b\u0007c\td\ne' }).text('t', 50)
  ok(text === 'abc\td\ne', `control characters go, tabs and line breaks stay: ${JSON.stringify(text)}`)

  ok(assertId('5') === 5, 'a digit string is an id')
  for (const bad of ['x', 0, 2 ** 40, null, {}, '1e2']) {
    ok(/not found/i.test(await userError((async () => assertId(bad))())), `assertId must refuse ${String(bad)}`)
  }
})

await check('links: a path cannot hide a host behind control characters; video links must be https', async () => {
  ok(safeHref('/pets') === '/pets' && safeHref('/pets?x=1#y') === '/pets?x=1#y', 'normal paths')
  for (const bad of ['/\t/evil.example', '/\n/evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/a\u0000b']) {
    ok(safeHref(bad) === '#', `${JSON.stringify(bad)} must be refused`)
  }
  ok(validateHttpsUrl('https://youtu.be/x') === true && validateHttpsUrl('') === true, 'https and blank are fine')
  ok(validateHttpsUrl('http://youtu.be/x') !== true, 'http is refused')
})

await check('uploads: the display name is cleaned and searchable; the stored file keeps a random name', async () => {
  const named = await saveUpload({ data: png, alt: 'A cat', name: '  ../Barn\u0000 cats  final.JPG ' })
  ok(named.name === '.. Barn cats final', `cleaned name: ${JSON.stringify(named.name)}`)
  ok(/^[0-9a-f]{32}\.png$/.test(named.filename), `the file keeps a random name: ${named.filename}`)
  ok((await listMedia({ search: 'barn cats' })).docs.some((x) => x.id === named.id), 'search finds the name')
  const blank = await saveUpload({ data: png, alt: 'No name' })
  ok(blank.name === null, 'no name stays null')
  ok(cleanMediaName('x'.repeat(500))?.length === 120 && cleanMediaName(' .png ') === null, 'long names are cut, empty ones are null')
  // Renaming on the image page: cleaned, both fields required, the stored file is untouched.
  const renamed = await updateMediaDetails(named.id, { name: ' Kittens / spring.png ', alt: ' Two kittens ' })
  ok(renamed.name === 'Kittens spring' && renamed.alt === 'Two kittens' && renamed.filename === named.filename, `renamed: ${JSON.stringify(renamed.name)}`)
  const bad = await fieldErrors(updateMediaDetails(named.id, { name: ' ', alt: '' }))
  ok(bad.name && bad.alt, `both fields are required: ${JSON.stringify(bad)}`)
  await removeUpload(named.id)
  await removeUpload(blank.id)
})

await check('search is case-insensitive and Unicode-aware; hostile page numbers are clamped', async () => {
  const m = await saveUpload({ data: png, alt: 'Orange Square on Sofa' })
  ok((await listMedia({ search: 'orange square' })).docs.some((x) => x.id === m.id), 'a lower-case term finds mixed-case alt text')
  ok((await listMedia({ search: 'SOFA' })).docs.some((x) => x.id === m.id), 'an upper-case term does too')
  const paris = await savePet(null, { name: 'Café Parisienne', breed: 'Bâtard', photoIds: [m.id], location: 'Île-de-France' })
  // Folding is done by the app (foldText into stored search columns), so it is the same on every
  // database and every locale: case and accents both fold, in both directions.
  ok((await queryPets({ location: 'île' })).docs.some((p) => p.id === paris.id), 'accented lower-case search')
  ok((await queryPets({ location: 'ÎLE-DE' })).docs.some((p) => p.id === paris.id), 'accented upper-case search')
  ok((await queryPets({ location: 'ile-de' })).docs.some((p) => p.id === paris.id), 'unaccented search finds the accented location')
  // Control characters are dropped, not bound: a NUL fails the query on PostgreSQL and cuts the
  // pattern short on libSQL (which then matched every pet). The catalogue echoes the cleaned value.
  ok((await queryPets({ location: '\u0000île\u0007' })).docs.some((p) => p.id === paris.id), 'a NUL in the location filter is dropped, the rest still matches')
  ok(!(await queryPets({ location: '\u0000zzzz' })).docs.some((p) => p.id === paris.id), 'a NUL does not turn the location filter into match-everything')
  ok((await queryPets({ search: 'caf\u0000e', includeUnlisted: true })).docs.some((p) => p.id === paris.id), 'a NUL in the admin search is dropped, "cafe" still finds "Café"')
  ok((await queryCatalog({ location: '\u0000ile\u001f' })).filters.location === 'ile', 'the catalogue shows the cleaned location back')
  ok((await queryPets({ search: 'cafe', includeUnlisted: true })).docs.some((p) => p.id === paris.id), '"cafe" finds "Café"')
  ok((await queryPets({ search: 'BATARD', includeUnlisted: true })).docs.some((p) => p.id === paris.id), 'breed is searched, folded')
  ok(!(await queryPets({ search: 'cafx', includeUnlisted: true })).docs.some((p) => p.id === paris.id), 'a different word does not match')
  const accented = await saveUpload({ data: png, alt: 'Chat sur le canapé' })
  ok((await listMedia({ search: 'CANAPE' })).docs.some((x) => x.id === accented.id), 'media search folds accents too')
  ok((await listMedia({ search: '\u0000CANAPE\u007f' })).docs.some((x) => x.id === accented.id), 'a NUL in the media search is dropped')
  await savePet(paris.id, { name: 'Zoë' })
  ok((await queryPets({ search: 'zoe', includeUnlisted: true })).docs.some((p) => p.id === paris.id), 'a renamed pet is found by its new name')
  ok(!(await queryPets({ search: 'cafe', includeUnlisted: true })).docs.some((p) => p.id === paris.id), 'and no longer by its old one')
  for (const page of [1e20, NaN, -5, Infinity, '9'.repeat(30) as unknown as number]) {
    const result = await queryPets({ page })
    ok(result.page >= 1 && result.page <= 10_000, `page ${String(page)} must be clamped, got ${result.page}`)
  }
  ok((await listMedia({ page: NaN })).page === 1, 'a NaN media page becomes 1')
  await deletePet(paris.id)
  await removeUpload(m.id)
  await removeUpload(accented.id)
})

await check('pets: clearing city and state clears the derived location; http videos refused; same-name creates race safely', async () => {
  const m = await saveUpload({ data: png, alt: 'Pet photo' })
  const derived = await savePet(null, { name: 'Ipoh Cat', photoIds: [m.id], city: 'Ipoh', state: 'Perak' })
  ok((await getPetById(derived.id))!.location === 'Ipoh, Perak', 'location built from city and state')
  await savePet(derived.id, { city: '', state: '' })
  ok((await getPetById(derived.id))!.location === null, 'the derived location goes when both are cleared')
  const legacy = await savePet(null, { name: 'Legacy Cat', photoIds: [m.id], location: 'Somewhere typed' })
  await savePet(legacy.id, { city: '', state: '' })
  ok((await getPetById(legacy.id))!.location === 'Somewhere typed', 'a location typed by hand is its own')
  ok((await fieldErrors(savePet(legacy.id, { videoUrl: 'http://video.example/x' }))).videoUrl, 'an http video link is refused')
  await savePet(legacy.id, { videoUrl: 'https://video.example/x' })
  // Two owners saving the same name at the same moment: both must succeed, with different addresses.
  const [a, b] = await Promise.all([
    savePet(null, { name: 'Racer', photoIds: [m.id] }),
    savePet(null, { name: 'Racer', photoIds: [m.id] }),
  ])
  ok(a.slug !== b.slug && a.slug.startsWith('racer') && b.slug.startsWith('racer'), `slugs ${a.slug} and ${b.slug}`)
  for (const pet of [derived, legacy, a, b]) await deletePet(pet.id)
  await removeUpload(m.id)
})

await check('uploads: AVIF and HEIC are refused, EXIF is stripped from the stored file, oversized images are refused', async () => {
  const base = { create: { width: 64, height: 48, channels: 3 as const, background: '#f60' } }
  // Their metadata, extra images and thumbnails are items woven into the file's offset tables and
  // cannot be cut out, so they are refused outright (with or without metadata).
  const avifErrors = await fieldErrors(saveUpload({ data: await sharp(base).avif().toBuffer(), alt: 'An AVIF image' }))
  ok(/AVIF and HEIC/.test(avifErrors.file), `AVIF must be refused with an explanation, got: ${avifErrors.file}`)

  const photo = await sharp(base).withExif({ IFD0: { Copyright: 'secret-owner', Software: 'camera-app' } }).jpeg().toBuffer()
  ok((await sharp(photo).metadata()).exif, 'the test photo really carries EXIF')
  const jpeg = await saveUpload({ data: photo, alt: 'A photo' })
  const stored = await (await getStorage()).get(jpeg.filename)
  ok(stored, 'the file was stored')
  ok(!(await sharp(stored!.body).metadata()).exif, 'the stored file has no EXIF block')
  ok(!stored!.body.includes(Buffer.from('secret-owner')), 'and none of its text')

  const wide = await sharp({ create: { width: 13_000, height: 10, channels: 3, background: '#000' } }).png().toBuffer()
  ok((await fieldErrors(saveUpload({ data: wide, alt: 'wide' }))).file, 'a 13000 pixel side is refused')
  const huge = await sharp({ create: { width: 6_500, height: 6_500, channels: 3, background: '#000' } }).png().toBuffer()
  ok((await fieldErrors(saveUpload({ data: huge, alt: 'huge' }))).file, 'more than 40 megapixels is refused')
  await removeUpload(jpeg.id)
})

await check('metadata is cut out WITHOUT touching the pixels (JPEG, PNG, WebP, GIF); orientation is kept; bad files are refused', async () => {
  const storage = await getStorage()
  const put = async (data: Buffer, alt: string) => {
    const media = await saveUpload({ data, alt })
    const file = await storage.get(media.filename)
    ok(file, 'the file was stored')
    return { media, body: file!.body }
  }
  // Decoded pixels, with no rotation applied: equal buffers mean not one pixel changed.
  const pixels = async (data: Buffer) => sharp(data, { animated: true }).raw().toBuffer()
  const noise = { create: { width: 160, height: 120, channels: 3 as const, background: '#888', noise: { type: 'gaussian' as const, mean: 128, sigma: 40 } } }
  const secrets = (body: Buffer, words: string[]) => words.filter((word) => body.includes(Buffer.from(word)))
  const made: number[] = []

  // JPEG: EXIF with text, orientation 6 (a phone photo taken upright is stored sideways), a comment
  // segment, and a payload hidden after the end of the image.
  const exifJpeg = await sharp(noise)
    .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: 'secret-owner', Software: 'camera-app' } } })
    .jpeg({ quality: 92 })
    .toBuffer()
  ok((await sharp(exifJpeg).metadata()).exif, 'the test photo really carries EXIF')
  const text = Buffer.from('comment-secret')
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, (text.length + 2) >> 8, (text.length + 2) & 255]), text])
  const jpegFile = Buffer.concat([exifJpeg.subarray(0, 2), comment, exifJpeg.subarray(2), Buffer.from('TRAILING-SECRET-PAYLOAD')])
  ok(secrets(jpegFile, ['secret-owner', 'camera-app', 'comment-secret', 'TRAILING-SECRET']).length === 4, 'precondition: the JPEG upload really contains all four secrets')
  const jpeg = await put(jpegFile, 'A sideways phone photo')
  made.push(jpeg.media.id)
  ok(secrets(jpeg.body, ['secret-owner', 'camera-app', 'comment-secret', 'TRAILING-SECRET']).length === 0, 'no metadata text survives in the JPEG')
  ok((await pixels(jpegFile)).equals(await pixels(jpeg.body)), 'JPEG pixels are identical to the upload')
  const jpegMeta = await sharp(jpeg.body).metadata()
  ok(jpegMeta.orientation === 6, `the orientation is kept so the photo stays upright, got ${jpegMeta.orientation}`)
  ok((jpegMeta.exif?.length ?? 0) < 60, `the EXIF block holds only the orientation (${jpegMeta.exif?.length} bytes)`)
  ok(jpeg.body.length < jpegFile.length, 'and the file got smaller, not bigger')
  ok(jpeg.media.width === 120 && jpeg.media.height === 160, `stored size is the upright size, got ${jpeg.media.width}x${jpeg.media.height}`)

  // PNG: a text chunk with a "comment", and bytes after the end chunk.
  const crc = (data: Buffer) => {
    const out = Buffer.alloc(4)
    out.writeUInt32BE(zlib.crc32(data) >>> 0)
    return out
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    return Buffer.concat([length, body, crc(body)])
  }
  const png0 = await sharp(noise).png().toBuffer()
  const pngFile = Buffer.concat([png0.subarray(0, 33), chunk('tEXt', Buffer.from('Comment\0png-secret')), png0.subarray(33), Buffer.from('PNG-TRAILING-SECRET')])
  ok(secrets(pngFile, ['png-secret', 'PNG-TRAILING']).length === 2, 'precondition: the PNG upload really contains both secrets')
  const png = await put(pngFile, 'A PNG with a text chunk')
  made.push(png.media.id)
  ok(secrets(png.body, ['png-secret', 'PNG-TRAILING']).length === 0, 'no metadata text survives in the PNG')
  ok((await pixels(pngFile)).equals(await pixels(png.body)), 'PNG pixels are identical to the upload')

  // GIF: a comment block and bytes after the trailer.
  const gif0 = await sharp(noise).gif().toBuffer()
  const at = 13 + (gif0[10] & 0x80 ? 3 * (1 << ((gif0[10] & 7) + 1)) : 0)
  const note = Buffer.from('gif-secret')
  const gifFile = Buffer.concat([gif0.subarray(0, at), Buffer.from([0x21, 0xfe, note.length]), note, Buffer.from([0]), gif0.subarray(at), Buffer.from('GIF-TRAILING-SECRET')])
  ok(secrets(gifFile, ['gif-secret', 'GIF-TRAILING']).length === 2, 'precondition: the GIF upload really contains both secrets')
  const gif = await put(gifFile, 'A GIF with a comment')
  made.push(gif.media.id)
  ok(secrets(gif.body, ['gif-secret', 'GIF-TRAILING']).length === 0, 'no metadata text survives in the GIF')
  ok((await pixels(gifFile)).equals(await pixels(gif.body)), 'GIF pixels are identical to the upload')

  // WebP with EXIF text.
  const webpFile = await sharp(noise).withMetadata({ exif: { IFD0: { Copyright: 'webp-secret' } } }).webp({ quality: 90 }).toBuffer()
  if ((await sharp(webpFile).metadata()).exif) {
    ok(secrets(webpFile, ['webp-secret']).length === 1, 'precondition: the WebP upload really contains the secret')
    const webp = await put(webpFile, 'A WebP with EXIF')
    made.push(webp.media.id)
    ok(secrets(webp.body, ['webp-secret']).length === 0, 'no metadata text survives in the WebP')
    ok((await pixels(webpFile)).equals(await pixels(webp.body)), 'WebP pixels are identical to the upload')
    ok(!(await sharp(webp.body).metadata()).exif, 'and it has no EXIF block (orientation 1 needs none)')
  } else {
    console.log('      (this sharp build did not write EXIF into the test WebP; skipped)')
  }

  // A JFIF header can carry a thumbnail after its fixed fields (a copy of the original, perhaps
  // uncropped). The header must be rebuilt without it, not copied.
  const plain = await sharp(noise).jpeg({ quality: 90 }).toBuffer() // sharp writes no JFIF header, so one is built here
  const jfifFields = Buffer.concat([Buffer.from('JFIF\0', 'latin1'), Buffer.from([1, 2, 1, 0, 72, 0, 72])]) // "JFIF\0", version 1.02, dots per inch, 72 x 72
  const jfifPayload = Buffer.concat([jfifFields, Buffer.from([2, 2]), Buffer.from('THUMBSECRET!')]) // then a 2 x 2 thumbnail and its 12 bytes
  const thumbJpeg = Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe0, 0, jfifPayload.length + 2]), jfifPayload, plain.subarray(2)])
  await sharp(thumbJpeg).metadata() // precondition: sharp reads a JPEG with a JFIF thumbnail
  ok(secrets(thumbJpeg, ['THUMBSECRET!']).length === 1, 'precondition: the JPEG upload really carries a JFIF thumbnail')
  const thumb = await put(thumbJpeg, 'A JPEG with a JFIF thumbnail')
  made.push(thumb.media.id)
  ok(secrets(thumb.body, ['THUMBSECRET!']).length === 0, 'the JFIF thumbnail is not copied')
  ok(thumb.body[2] === 0xff && thumb.body[3] === 0xe0 && thumb.body.readUInt16BE(4) === 16, 'the JFIF header is the 16-byte one with no thumbnail')
  ok((await pixels(thumbJpeg)).equals(await pixels(thumb.body)), 'and the pixels are identical')

  // A marker the stripper does not know is not copied and not guessed at: the file is refused.
  const oddJpeg = Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xf3, 0x00, 14]), Buffer.from('jpegn-secret'), plain.subarray(2)])
  ok(secrets(oddJpeg, ['jpegn-secret']).length === 1, 'precondition: the extension segment really holds the bytes')
  let stripperRefused = false
  try {
    stripMetadata('jpg', oddJpeg)
  } catch (error) {
    stripperRefused = error instanceof StripError
  }
  ok(stripperRefused, 'the stripper itself refuses a JPEG with an unexpected marker')
  // (libjpeg, which sharp uses to read the file, also rejects such a marker, so the upload fails
  // before reaching the stripper: two independent layers.)
  ok((await fieldErrors(saveUpload({ data: oddJpeg, alt: 'A JPEG with an extension marker' }))).file, 'and an upload of it is refused')

  // A GIF loop block can carry extra sub-blocks after the loop count. It is rewritten with the count only.
  const loopWithExtra = Buffer.concat([
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from('NETSCAPE2.0', 'latin1'),
    Buffer.from([0x03, 0x01, 0x00, 0x00]),
    Buffer.from([0x10]),
    Buffer.from('gif-extra-secret'),
    Buffer.from([0x00]),
  ])
  const gifExtraFile = Buffer.concat([gif0.subarray(0, at), loopWithExtra, gif0.subarray(at)])
  ok(secrets(gifExtraFile, ['gif-extra-secret']).length === 1, 'precondition: the GIF upload really has hidden bytes in its loop block')
  const gifExtra = await put(gifExtraFile, 'A GIF with a loaded loop block')
  made.push(gifExtra.media.id)
  ok(secrets(gifExtra.body, ['gif-extra-secret']).length === 0, 'the extra bytes in the loop block are not copied')
  ok(gifExtra.body.includes(Buffer.from('NETSCAPE2.0')), 'but the loop block itself is rewritten')
  ok((await pixels(gifExtraFile)).equals(await pixels(gifExtra.body)), 'and the pixels are identical')

  // AVIF is refused even when it carries metadata.
  const avifFile = await sharp(noise).withMetadata({ exif: { IFD0: { Copyright: 'avif-secret' } } }).avif().toBuffer()
  ok((await fieldErrors(saveUpload({ data: avifFile, alt: 'AVIF with EXIF' }))).file, 'an AVIF with metadata is refused')

  // A file the stripper cannot walk to the end is refused, never stored with its metadata.
  const broken = exifJpeg.subarray(0, exifJpeg.length - 30)
  ok((await fieldErrors(saveUpload({ data: broken, alt: 'Truncated JPEG' }))).file, 'a truncated JPEG is refused')
  for (const id of made) await removeUpload(id)
})

await check('an image placed inside a page layout counts as in use', async () => {
  const m = await saveUpload({ data: png, alt: 'In a hero block' })
  const page = await savePageDetails(null, { title: 'Layout use', slug: 'layout-use' })
  const layout = { root: { props: {} }, zones: {}, content: [{ type: 'Hero', props: { id: 'h', image: { id: m.id, url: m.url, alt: 'In a hero block' } } }] }
  await publishPage(page.id, layout)
  ok(/page layout/.test(await userError(removeUpload(m.id))), 'refused while a layout uses it')
  await archivePage(page.id)
  await deletePage(page.id)
  await removeUpload(m.id)
})

await check('pages: stale saves are refused, publish copies the stored draft, bad layouts and NULs are handled', async () => {
  const page = await savePageDetails(null, { title: 'Versions', slug: 'versions' })
  const layout = (heading: string) => ({ root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'a', heading } }] })
  const opened = (await getPageById(page.id))!.updatedAt.getTime()
  const saved = await saveDraft(page.id, layout('one'), opened)
  ok(/changed somewhere else/.test(await userError(saveDraft(page.id, layout('stale'), opened))), 'a stale base is refused')
  const second = await saveDraft(page.id, layout('two'), saved.version)
  ok(/changed somewhere else/.test(await userError(publishPage(page.id, undefined, saved.version))), 'publishing from a stale base is refused')
  await publishPage(page.id, undefined, second.version)
  const live = (await getPublishedPage('versions'))!.puckData as { content: Array<{ props: { heading: string } }> }
  ok(live.content[0].props.heading === 'two', 'publishing copied the stored draft')
  ok(/not found/i.test(await userError(saveDraft(999_999, layout('x')))), 'a missing page')
  const empty = await savePageDetails(null, { title: 'Empty', slug: 'empty-page' })
  ok(/no layout/i.test(await userError(publishPage(empty.id))), 'nothing to publish yet')

  const bad: unknown[] = [
    { content: [{ type: 'Hero', props: 'x' }] },
    { content: [{ type: 'Hero' }] },
    { content: [], root: 5 },
    { content: [], zones: { a: 'nope' } },
    layout('x'.repeat(1_100_000)),
  ]
  for (const data of bad) ok(/invalid/.test(await userError(saveDraft(page.id, data))), 'a malformed or oversized layout is refused')

  await saveDraft(page.id, layout('a\u0000b'))
  const draft = (await getPageById(page.id))!.puckDraft as { content: Array<{ props: { heading: string } }> }
  ok(draft.content[0].props.heading === 'ab', 'a NUL is removed before it can break the save')
  await archivePage(page.id)
  await archivePage(empty.id)
  await deletePage(page.id)
  await deletePage(empty.id)
})

// --- password reset links ------------------------------------------------------------------
await check('reset links: one use, hashed at rest, expire, cancel older ones, end sessions, lift lockouts', async () => {
  const email = 'reset@example.test'
  const { id } = await createUser({ email, name: 'Reset', password: 'old-password-123456', role: 'editor' })
  const auth = await getAuth()
  const signIn = (password: string) => auth.api.signInEmail({ body: { email, password }, headers: ip(70) })
  await signIn('old-password-123456')

  const first = await createResetLink(id)
  const tokenOf = (url: string) => new URL(url).searchParams.get('token')!
  const token = tokenOf(first.url)
  ok(/^[A-Za-z0-9_-]{43}$/.test(token), 'the token is 32 random bytes in base64url')
  const stored = await db.select().from(t.verifications).where(eq(t.verifications.value, id))
  ok(stored.length === 1 && !stored[0].identifier.includes(token), 'only a hash of the token is stored')
  ok(await isResetTokenValid(token), 'a fresh link is valid')
  ok(!(await isResetTokenValid('x'.repeat(43))) && !(await isResetTokenValid(['a'])), 'made-up tokens are not')

  // A newer link cancels the older one.
  const second = await createResetLink(id)
  ok(!(await isResetTokenValid(token)), 'the older link stops working')
  const token2 = tokenOf(second.url)

  // A password that breaks the rules is a field error, and does not use up the link.
  ok((await fieldErrors(resetPasswordWithToken({ token: token2, password: 'short' }))).password, 'short password is a field error')
  ok(await isResetTokenValid(token2), 'the link survives a refused password')

  // Locked out by wrong guesses, then the reset lets them back in.
  for (let i = 0; i < 5; i++) await guardSignIn(email, ip(70)).catch(() => undefined)
  ok(/Too many attempts/.test(await userError(guardSignIn(email, ip(70)))), 'locked out before the reset')

  // Two requests with the same link at once: exactly one gets it.
  const results = await Promise.allSettled([
    resetPasswordWithToken({ token: token2, password: 'new-password-123456' }),
    resetPasswordWithToken({ token: token2, password: 'other-password-123456' }),
  ])
  ok(results.filter((r) => r.status === 'fulfilled').length === 1, `one of two parallel uses succeeds: ${results.map((r) => r.status)}`)
  ok(/expired or was already used/.test(await userError(resetPasswordWithToken({ token: token2, password: 'again-password-123456' }))), 'a used link is refused')
  // Using links (signed out) is limited per client, since each try may hash a password.
  for (let i = 0; i < LINK_USE_RULE.max; i++) await guardLinkUse(ip(71))
  ok(/Too many attempts/.test(await userError(guardLinkUse(ip(71)))), 'too many link uses from one client are refused')
  await guardLinkUse(ip(72))
  await clearAttempts(['linkuse:ip:10.0.0.71', 'linkuse:ip:10.0.0.72'])

  const [{ n: sessions }] = await db.select({ n: sql<number>`count(*)` }).from(t.sessions).where(eq(t.sessions.userId, id))
  ok(Number(sessions) === 0, 'every session of that person ended')
  await guardSignIn(email, ip(70))
  const winner = results.findIndex((r) => r.status === 'fulfilled') === 0 ? 'new-password-123456' : 'other-password-123456'
  await signIn(winner)
  let oldWorks = true
  await signIn('old-password-123456').catch(() => (oldWorks = false))
  ok(!oldWorks, 'the old password no longer works')

  // Expired links are refused.
  const third = await createResetLink(id)
  await db.update(t.verifications).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(t.verifications.value, id))
  ok(!(await isResetTokenValid(tokenOf(third.url))), 'an expired link is not valid')
  ok(/expired/.test(await userError(resetPasswordWithToken({ token: tokenOf(third.url), password: 'late-password-123456' }))), 'and cannot be used')

  ok(/not found/.test(await userError(createResetLink('no-such-user'))), 'no link for a missing account')
  await removeAccount(id)
})

await check('reset emails: same answer for unknown addresses, sent only to real accounts, limited per email without an error', async () => {
  const sent: EmailMessage[] = []
  const sender = { send: async (m: EmailMessage) => void sent.push(m) }
  const email = 'mailme@example.test'
  const { id } = await createUser({ email, name: 'Mail <Me>', password: 'mail-password-123456', role: 'editor' })

  await (await prepareResetEmail('MailMe@Example.test', ip(71), sender))()
  ok(sent.length === 1 && sent[0].to === email, 'one email, to the lower-cased address')
  const url = sent[0].text.match(/https?:\/\/\S+/)?.[0] ?? ''
  ok(url.startsWith(`${process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000'}/admin/reset-password?token=`), `the link uses the configured site URL: ${url}`)
  ok(await isResetTokenValid(new URL(url).searchParams.get('token')), 'the emailed link works')
  ok(sent[0].html?.includes('Mail &lt;Me&gt;') && !sent[0].html.includes('<Me>'), 'names are escaped in the HTML')

  await (await prepareResetEmail('nobody-here@example.test', ip(71), sender))()
  ok(sent.length === 1, 'nothing is sent for an address without an account')
  ok((await fieldErrors(prepareResetEmail('not-an-email', ip(71), sender))).email, 'a malformed address is a field error')

  // A failing sender is logged, never thrown at the person.
  await (await prepareResetEmail(email, ip(72), { send: async () => { throw new Error('down') } }))()
  await (await prepareResetEmail(email, ip(73), sender))()
  // Past three an hour for one address: no error (anyone could cause it), nothing sent, and the
  // link already in the inbox keeps working.
  const before = sent.length
  const lastToken = new URL(sent.at(-1)!.text.match(/https?:\/\/\S+/)?.[0] ?? '').searchParams.get('token')
  await (await prepareResetEmail(email, ip(74), sender))()
  await (await prepareResetEmail(email, ip(75), sender))()
  ok(sent.length === before, 'the fourth request for one email within the hour sends nothing, without an error')
  ok(await isResetTokenValid(lastToken), 'and the last emailed link still works')
  for (let i = 0; i < 10; i++) await prepareResetEmail(`flood-${i}@example.test`, ip(76), sender)
  ok(/Too many attempts/.test(await userError(prepareResetEmail('flood-10@example.test', ip(76), sender))), 'one client asking for many addresses is still refused')

  await removeAccount(id)
})

// --- plugins with their own tables -------------------------------------------------------

await check('plugin storage: names must carry the plugin prefix, schemas must be twins, migrations in order and only on its own tables', async () => {
  ok(storageProblems('form-builder', formBuilderStorage).length === 0, `the form builder passes: ${storageProblems('form-builder', formBuilderStorage).join(' ')}`)
  ok(pluginTablePrefix('form-builder') === 'plugin_form_builder_', 'dashes become underscores in the prefix')

  const wrongOwner = storageProblems('other-plugin', formBuilderStorage)
  ok(wrongOwner.some((p) => /must start with "plugin_other_plugin_"/.test(p)), 'tables of another plugin are refused')
  ok(wrongOwner.some((p) => /touches/.test(p)), 'and so is SQL on them')

  const sqlOn = (sqlite: string, pg = sqlite) => storageProblems('form-builder', { ...formBuilderStorage, migrations: [{ id: '0000_x', sqlite, pg }] })
  ok(sqlOn('CREATE TABLE "plugin_form_builder_x" ("id" integer)').length === 0, 'its own table is fine')
  ok(sqlOn('ALTER TABLE `pets` ADD `x` text').some((p) => p.includes('"pets"')), 'altering a site table is refused')
  ok(sqlOn('CREATE TABLE "plugin_form_builder_x" ("m" integer REFERENCES "public"."media"("id"))').some((p) => p.includes('"media"')), 'a foreign key into a site table is refused')
  ok(sqlOn('CREATE INDEX "media_idx" ON "plugin_form_builder_x" ("id")').some((p) => p.includes('"media_idx"')), 'an index name without the prefix is refused')
  ok(sqlOn('DELETE FROM users').some((p) => p.includes('"users"')), 'deleting from a site table is refused')
  ok(sqlOn('CREATE TABLE `__new_plugin_form_builder_x` (`id` integer);\n--> statement-breakpoint\nALTER TABLE `__new_plugin_form_builder_x` RENAME TO `plugin_form_builder_x`').length === 0, "drizzle-kit's table rebuild is allowed")

  const order = storageProblems('form-builder', {
    ...formBuilderStorage,
    migrations: [{ id: '0001_b', sqlite: 'select 1', pg: 'select 1' }, { id: '0000_a', sqlite: 'select 1', pg: '' }, { id: 'bad id', sqlite: 'x', pg: 'x' }],
  })
  ok(order.some((p) => /must sort after/.test(p)) && order.some((p) => /no pg SQL/.test(p)) && order.some((p) => /must look like/.test(p)), `order, missing SQL and bad ids are reported: ${order.join(' | ')}`)

  const notTwins = storageProblems('form-builder', { ...formBuilderStorage, tables: { sqlite: formBuilderStorage.tables.sqlite, pg: {} } })
  ok(notTwins.some((p) => /not twins/.test(p)), 'a table missing from one dialect is reported')
})

await check('migrations: two processes opening a new SQLite file at once both finish, and each migration is recorded once', async () => {
  // Drizzle's migrator reads what has run, then sends everything that has not as one batch, so two
  // connections to a new file both send every migration and the second fails with "already exists".
  // Its own file and two connections of its own, whatever database the rest of this script uses.
  const folder = mkdtempSync(path.join(tmpdir(), 'pet-adopt-check-migrate-'))
  const clients = [0, 1].map(() => createClient({ url: `file:${path.join(folder, 'site.db')}`, timeout: 5000 }))
  try {
    const opened = clients.map((client) => ({ dialect: 'sqlite', db: drizzleSqlite(client) }) as unknown as Parameters<typeof runMigrations>[0])
    const results = await Promise.allSettled(opened.map((database) => runMigrations(database)))
    const failed = results.filter((result) => result.status === 'rejected').map((result) => describeError((result as PromiseRejectedResult).reason))
    ok(!failed.length, `both finish: ${failed.join(' | ')}`)
    const shipped = readdirSync(migrationsFolder('sqlite')).filter((name) => name.endsWith('.sql')).length
    const recorded = Number((await clients[0].execute('select count(*) as n from __drizzle_migrations')).rows[0].n)
    ok(shipped > 0 && recorded === shipped, `each of the ${shipped} migrations is recorded once, found ${recorded}`)
    ok((await clients[1].execute('select count(*) as n from accounts')).rows.length === 1, 'and the tables are there')
  } finally {
    for (const client of clients) client.close()
    rmSync(folder, { recursive: true, force: true })
  }
})

await check('opening: two processes creating one new SQLite file at the same moment both open it', async () => {
  // Switching a new file to WAL needs the file alone, and SQLite refuses the second process at once
  // (SQLITE_BUSY) without waiting out the busy timeout. Two connections in this process cannot show
  // it (the local driver runs one call at a time), so two real processes open a new file through
  // getDatabase() at the same millisecond, six files one after another. The two stay running for
  // all six: once warm they reach the switch together, and without the wait in openSqlite about
  // five rounds in six fail (measured: 63 of 72). Their own files, whatever database this script uses.
  const child = `
    await Promise.all([import('@libsql/client'), import('drizzle-orm/libsql')])
    const { getDatabase, closeDatabase } = await import(process.env.CHECK_CLIENT_URL)
    const { createInterface } = await import('node:readline')
    process.stdout.write('ready\\n')
    for await (const line of createInterface({ input: process.stdin })) {
      const [at, file] = line.split(' ')
      process.env.DATABASE_URL = 'file:' + file
      while (Date.now() < Number(at)) {}
      try {
        await getDatabase()
        process.stdout.write('opened\\n')
      } catch (error) {
        process.stdout.write('failed ' + String(error?.code ?? '') + ' ' + String(error?.message ?? error).split('\\n')[0].slice(0, 200) + '\\n')
      }
      await closeDatabase().catch(() => undefined)
    }
    process.exit(0)
  `
  const GONE = 'ended without an answer'
  const opener = (folder: string) => {
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: `file:${path.join(folder, 'unused.db')}`, CHECK_CLIENT_URL: new URL('../src/db/client.ts', import.meta.url).href }
    // Blank, not deleted, and no --env-file passed on: a .env file must not bring them back.
    for (const name of ['DATABASE_AUTH_TOKEN', 'PET_ADOPT_DEMO', 'NEXT_PHASE', 'SEED_ADMIN_EMAIL', 'SEED_ADMIN_PASSWORD']) env[name] = ''
    // The same loader this script runs under (tsx), so the child reads the TypeScript source.
    const args = [...process.execArgv.filter((arg) => !arg.startsWith('--env-file')), '--input-type=module', '-e', child]
    const opened = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
    const lines: string[] = []
    const waiting: Array<(line: string) => void> = []
    let ended = false
    createInterface({ input: opened.stdout }).on('line', (line) => {
      const next = waiting.shift()
      if (next) next(line)
      else lines.push(line)
    })
    const end = () => {
      ended = true
      for (const next of waiting.splice(0)) next(GONE)
    }
    opened.on('close', end)
    opened.on('error', end)
    opened.stdin.on('error', () => undefined)
    /** The child's next line. */
    const answer = () =>
      new Promise<string>((resolve) => {
        const line = lines.shift()
        if (line !== undefined) resolve(line)
        else if (ended) resolve(GONE)
        else waiting.push(resolve)
      })
    return { answer, open: (at: number, file: string) => opened.stdin.write(`${at} ${file}\n`), stop: () => opened.stdin.end() }
  }
  const folder = mkdtempSync(path.join(tmpdir(), 'pet-adopt-check-open-'))
  const pair = [opener(folder), opener(folder)]
  try {
    const started = await Promise.all(pair.map((one) => one.answer()))
    ok(started.every((line) => line === 'ready'), `both processes start: ${started.join(' | ')}`)
    for (let round = 0; round < 6; round++) {
      const file = path.join(folder, `site-${round}.db`)
      const at = Date.now() + 50
      for (const one of pair) one.open(at, file)
      const answers = await Promise.all(pair.map((one) => one.answer()))
      ok(answers.every((answer) => answer === 'opened'), `round ${round + 1}: both open it: ${answers.join(' | ')}`)
      const client = createClient({ url: `file:${file}` })
      try {
        ok(String(Object.values((await client.execute('PRAGMA journal_mode')).rows[0] ?? {})[0]) === 'wal', 'and the file is in WAL mode')
      } finally {
        client.close()
      }
    }
  } finally {
    for (const one of pair) one.stop()
    rmSync(folder, { recursive: true, force: true })
  }
})

await check('plugin migrations: run once in order, recorded with a checksum, a changed or out-of-order migration is refused, a failure rolls back, and a table rebuild keeps the rows that point at the table', async () => {
  const database = await getDatabase()
  const table = 'plugin_check_notes'
  const exec = async (q: string) => (dialect === 'pg' ? (db as unknown as { execute(q: unknown): Promise<unknown> }).execute(sql.raw(q)) : db.run(sql.raw(q)))
  const create = { id: '0000_init', sqlite: `CREATE TABLE "${table}" ("id" integer PRIMARY KEY, "body" text NOT NULL)`, pg: `CREATE TABLE "${table}" ("id" serial PRIMARY KEY, "body" text NOT NULL)` }
  const addColumn = { id: '0001_pinned', sqlite: `ALTER TABLE "${table}" ADD "pinned" integer`, pg: `ALTER TABLE "${table}" ADD "pinned" integer` }
  // What drizzle-kit writes on SQLite for a changed column: a new table, the rows copied, the old one dropped.
  const replies = 'plugin_check_replies'
  const rebuild = {
    id: '0003_rebuild',
    sqlite: [
      `CREATE TABLE "__new_${table}" ("id" integer PRIMARY KEY, "body" text NOT NULL, "pinned" integer DEFAULT 0)`,
      `INSERT INTO "__new_${table}" ("id", "body", "pinned") SELECT "id", "body", "pinned" FROM "${table}"`,
      `DROP TABLE "${table}"`,
      `ALTER TABLE "__new_${table}" RENAME TO "${table}"`,
    ].join(';\n--> statement-breakpoint\n'),
    pg: `ALTER TABLE "${table}" ALTER COLUMN "pinned" SET DEFAULT 0`,
  }
  const drop = async () => {
    await exec(`DROP TABLE IF EXISTS "${replies}"`)
    await exec(`DROP TABLE IF EXISTS "__new_${table}"`)
    await exec(`DROP TABLE IF EXISTS "${table}"`)
    await db.delete(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'check'))
  }
  await drop()
  try {
    let [state] = await pluginMigrationStates(database, [{ plugin: 'check', migrations: [create] }])
    ok(state.pending.join() === '0000_init' && !state.applied.length, 'a new plugin has everything pending')

    // Two servers starting at once: the migration runs exactly once.
    const runs = await Promise.all([applyPluginMigrations(database, { plugin: 'check', migrations: [create] }), applyPluginMigrations(database, { plugin: 'check', migrations: [create] })])
    ok(runs.flat().length === 1, `ran once, not twice: ${JSON.stringify(runs)}`)
    await exec(`INSERT INTO "${table}" ("body") VALUES ('hello')`)

    ok((await applyPluginMigrations(database, { plugin: 'check', migrations: [create, addColumn] })).join() === '0001_pinned', 'a later migration runs on its own')
    ;[state] = await pluginMigrationStates(database, [{ plugin: 'check', migrations: [create, addColumn] }])
    ok(!state.pending.length && state.applied.length === 2, 'both recorded')

    const edited = { ...create, sqlite: `${create.sqlite} -- edited`, pg: `${create.pg} -- edited` }
    ;[state] = await pluginMigrationStates(database, [{ plugin: 'check', migrations: [edited, addColumn] }])
    ok(state.changed.join() === '0000_init', 'an edited migration is reported as changed')
    ok(/changed after it ran/.test(await applyPluginMigrations(database, { plugin: 'check', migrations: [edited, addColumn] }).then(() => '', (e: Error) => e.message)), 'and is refused')

    const sneaked = { id: '0000_b_sneaked', sqlite: 'select 1', pg: 'select 1' }
    ok(/sorts before/.test(await applyPluginMigrations(database, { plugin: 'check', migrations: [create, sneaked, addColumn] }).then(() => '', (e: Error) => e.message)), 'a migration slipped in before one that ran is refused')

    // Second statement fails: the first one is rolled back and nothing is recorded.
    const broken = { id: '0002_broken', sqlite: `ALTER TABLE "${table}" ADD "x" integer;\n--> statement-breakpoint\nALTER TABLE "no_such_table" ADD "y" integer`, pg: `ALTER TABLE "${table}" ADD "x" integer;\n--> statement-breakpoint\nALTER TABLE "no_such_table" ADD "y" integer` }
    let failed = false
    await applyPluginMigrations(database, { plugin: 'check', migrations: [create, addColumn, broken] }).catch(() => (failed = true))
    ;[state] = await pluginMigrationStates(database, [{ plugin: 'check', migrations: [create, addColumn, broken] }])
    ok(failed && state.pending.join() === '0002_broken', 'the failed migration is still pending')
    ok(/no such column|does not exist/.test(await exec(`SELECT "x" FROM "${table}"`).then(() => '', (e: Error) => `${e.message} ${String(e.cause ?? '')}`)), 'and its first statement did not stick')

    // A migration that rebuilds a table other rows point at: on SQLite it runs with foreign keys off,
    // so dropping the old table does not delete them (ON DELETE CASCADE), and they hold afterwards.
    await exec(`CREATE TABLE "${replies}" ("id" integer PRIMARY KEY, "note_id" integer NOT NULL REFERENCES "${table}"("id") ON DELETE CASCADE)`)
    await exec(`INSERT INTO "${replies}" ("id", "note_id") VALUES (1, 1)`)
    const count = async (q: string) => Number((Object.values(((await exec(q)) as { rows: Record<string, unknown>[] }).rows[0] ?? {})[0]) ?? -1)
    ok((await applyPluginMigrations(database, { plugin: 'check', migrations: [create, addColumn, rebuild] })).join() === '0003_rebuild', 'the rebuild runs')
    ok((await count(`SELECT count(*) FROM "${replies}"`)) === 1 && (await count(`SELECT count(*) FROM "${table}"`)) === 1, 'a table rebuild keeps the rows that point at the table')
    await exec(`DELETE FROM "${table}"`)
    ok((await count(`SELECT count(*) FROM "${replies}"`)) === 0, 'and the foreign key still works afterwards (deleting the note deletes its reply)')
  } finally {
    await drop()
  }
})

await check('plugin storage: the form builder is set up by migrate, cascades responses, and is flagged (not queried) while its tables are missing', async () => {
  forgetPluginStorageStatus()
  const [status] = (await getPluginStorageStatus()).filter((s) => s.plugin === 'form-builder')
  ok(status?.ready, `the form builder is ready after migrate: ${status?.problem}`)

  const forms = await openFormsDatabase()
  const [form] = await forms.db.insert(forms.t.forms).values({ name: 'Check form', fields: [] }).returning()
  await forms.db.insert(forms.t.responses).values({ formId: form.id, answers: [{ id: 'a', label: 'A', type: 'text', value: 'x' }] })
  ok(form.isOpen === true && Array.isArray(form.fields), 'defaults and JSON columns round-trip')
  await forms.db.delete(forms.t.forms).where(eq(forms.t.forms.id, form.id))
  const left = await forms.db.select().from(forms.t.responses).where(eq(forms.t.responses.formId, form.id))
  ok(left.length === 0, 'deleting a form deletes its responses')

  // As if the plugin had just been added to a site where `pnpm migrate` has not run since.
  const saved = await db.select().from(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'form-builder'))
  await db.delete(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'form-builder'))
  try {
    forgetPluginStorageStatus()
    const [flagged] = (await getPluginStorageStatus()).filter((s) => s.plugin === 'form-builder')
    ok(!flagged.ready && /pnpm migrate/.test(flagged.problem ?? '') && flagged.pending.join() === '0000_init,0001_captcha_settings,0002_form_drafts', `flagged with what to do: ${flagged.problem}`)
    ok(/not set up yet/.test(await userError(openFormsDatabase())), 'opening its tables is refused with a message an owner can act on')
  } finally {
    await db.insert(t.pluginMigrations).values(saved)
    forgetPluginStorageStatus()
  }
  ok((await getPluginStorageStatus()).every((s) => s.ready), 'ready again once recorded')
})

await check('bundle copies: an error thrown by another copy of the SDK or of the plugin storage module is recognised, a look-alike is not, and every copy knows why a plugin\'s tables failed to set up', async () => {
  // Next compiles pages, route handlers and server actions apart, so there are several copies of
  // these modules, and `instanceof` fails between them. Loaded a second time here, as another
  // bundle would have them: the same code, other classes.
  const sdk2 = (await import(new URL('../../../packages/plugin-sdk/src/index.ts?copy=2', import.meta.url).href)) as typeof import('@pet-adopt/plugin-sdk')
  const storage2 = (await import(new URL('../src/plugins/storage.ts?copy=2', import.meta.url).href)) as typeof import('../src/plugins/storage')
  ok(sdk2.UserError !== UserError && sdk2.ValidationError !== ValidationError && storage2.PluginNotReadyError !== PluginNotReadyError, 'the second copies are other classes')
  // A copy from an SDK released before the guards: the same name and fields, no mark.
  class OldUserError extends Error {
    constructor(message: string) {
      super(message)
      this.name = 'UserError'
    }
  }
  class OldValidationError extends Error {
    constructor(public fieldErrors: Record<string, string>, message = 'Please fix the highlighted fields.') {
      super(message)
      this.name = 'ValidationError'
    }
  }
  // A plugin's own kind of UserError that names itself.
  class NamedError extends sdk2.UserError {
    constructor() {
      super('That feed is gone.')
      this.name = 'FeedError'
    }
  }

  const logged: unknown[][] = []
  const realConsole = console.error
  const mode = process.env.NODE_ENV
  console.error = (...args: unknown[]) => { logged.push(args) }
  ;(process.env as Record<string, string>).NODE_ENV = 'production'
  try {
    const user = toFailure(new UserError('That pet no longer exists.'))
    ok(isEqual(user, { ok: false, error: 'That pet no longer exists.' }), 'the usual answer for a UserError')
    for (const [label, error] of [['another copy', new sdk2.UserError('That pet no longer exists.')], ['an older SDK', new OldUserError('That pet no longer exists.')]] as const) {
      ok(!(error instanceof UserError) && isUserError(error) && !isValidationError(error) && isEqual(toFailure(error), user), `a UserError from ${label} gets the same answer`)
    }
    ok(isEqual(toFailure(new NamedError()), { ok: false, error: 'That feed is gone.' }), 'a subclass with a name of its own is still a UserError')

    const fields = { name: 'Give it a name.', 'nav.0.href': 'Not a link.' }
    const invalid = toFailure(new ValidationError(fields))
    ok(isEqual(invalid, { ok: false, error: 'Please fix the highlighted fields.', fieldErrors: fields }), 'the usual answer for a ValidationError')
    for (const [label, error] of [['another copy', new sdk2.ValidationError(fields)], ['an older SDK', new OldValidationError(fields)]] as const) {
      ok(!(error instanceof ValidationError) && isValidationError(error) && !isUserError(error) && isEqual(toFailure(error), invalid), `a ValidationError from ${label} gets the same answer, field errors included`)
    }
    ok(!isUserError(new ValidationError(fields)) && !isValidationError(new UserError('x')), 'neither kind passes for the other')

    const notReady = new storage2.PluginNotReadyError('Forms')
    ok(!(notReady instanceof PluginNotReadyError) && isPluginNotReadyError(notReady) && storage2.isPluginNotReadyError(new PluginNotReadyError('Forms')), 'a PluginNotReadyError from another copy is recognised, both ways')
    ok(isEqual(toFailure(notReady), toFailure(new PluginNotReadyError('Forms'))) && /Forms is not set up yet/.test(toFailure(notReady).error), 'and its message reaches the owner as before')
    ok(!isPluginNotReadyError(new UserError('Forms is not set up yet.')) && !isPluginNotReadyError(new sdk2.UserError('x')), 'another UserError is not a PluginNotReadyError')
    ok(logged.length === 0, `none of those is logged: ${JSON.stringify(logged).slice(0, 200)}`)

    // Look-alikes stay hidden behind the generic message, and are logged.
    const generic = 'Something went wrong. Please try again.'
    const lookAlikes: unknown[] = [
      new Error('That pet no longer exists.'),
      Object.assign(new Error('Failed query: select 1\nparams: hunter2-secret'), { fieldErrors: { name: 'hunter2-secret' } }),
      { name: 'UserError', message: 'hunter2-secret' },
      { name: 'ValidationError', message: 'hunter2-secret', fieldErrors: { name: 'hunter2-secret' } },
      Object.assign(new Error('hunter2-secret'), { name: 'ValidationError' }),
      Object.assign(new Error('hunter2-secret'), { name: 'ValidationError', fieldErrors: ['hunter2-secret'] }),
      Object.assign(new Error('hunter2-secret'), { name: 'ValidationError', fieldErrors: { name: { nested: 'hunter2-secret' } } }),
      'UserError',
      null,
    ]
    for (const [i, error] of lookAlikes.entries()) {
      const answer = toFailure(error)
      ok(answer.error === generic && !('fieldErrors' in answer) && !isUserError(error) && !isValidationError(error) && !isPluginNotReadyError(error), `look-alike ${i} is not shown: ${JSON.stringify(answer).slice(0, 200)}`)
    }
    ok(logged.length === lookAlikes.length && logged.every((args) => args.every((arg) => typeof arg === 'string')), 'each is logged, as text')

    // The plugin block loader: "not set up yet" is quiet whichever copy threw it; anything else is logged.
    logged.length = 0
    const load = (error: unknown) => runPluginBlockLoader('CheckGreeting', async () => { throw error }, {})
    ok((await load(new PluginNotReadyError('Forms'))) === null && (await load(notReady)) === null && logged.length === 0, `a block of a plugin that is not set up gives null and logs nothing, from either copy: ${JSON.stringify(logged).slice(0, 200)}`)
    ok((await load(new Error(notReady.message))) === null && (await load(new sdk2.UserError(notReady.message))) === null && logged.length === 2, 'a plain Error or another UserError with the same words is still logged')

    ;(process.env as Record<string, string | undefined>).NODE_ENV = mode

    // Why a plugin's tables failed to set up: recorded by the copy that opened the database, shown by every copy.
    logged.length = 0
    const database = await getDatabase()
    const broken = { ...database, db: new Proxy({}, { get: () => { throw new Error('the disk is full (check)') } }) } as unknown as typeof database
    forgetPluginStorageStatus()
    ok((await getPluginStorageStatus()).every((status) => status.ready), 'every plugin is ready to begin with')
    // A reason counts while a migration is still waiting, so the form builder's records step aside.
    const recorded = await db.select().from(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'form-builder'))
    await db.delete(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'form-builder'))
    try {
      await storage2.migratePlugins(broken)
      const seen = (await getPluginStorageStatus()).find((status) => status.plugin === 'form-builder')
      ok(seen && !seen.ready && seen.pending.length > 0 && seen.problem === 'Setting up its tables failed: Error: the disk is full (check)', `the first copy says why, though the second one ran the migrations: ${seen?.problem}`)
      ok(isEqual(await storage2.getPluginStorageStatus(), await getPluginStorageStatus()), 'and both copies give the same answer')
      ok(logged.length > 0 && logged.every((args) => args.every((arg) => typeof arg === 'string')), 'the failure is logged as text')
      const refusal = await openFormsDatabase().then(() => null, (error: unknown) => error)
      ok(isPluginNotReadyError(refusal) && isUserError(refusal), 'its tables are refused meanwhile, with an error every copy recognises')
    } finally {
      await db.insert(t.pluginMigrations).values(recorded)
    }
    // Another process set the tables up meanwhile (`pnpm migrate` beside the server): nothing is
    // waiting, so the old reason no longer holds, in any copy, without a restart.
    forgetPluginStorageStatus()
    ok((await storage2.getPluginStorageStatus()).every((status) => status.ready) && (await getPluginStorageStatus()).every((status) => status.ready), 'a recorded reason with nothing waiting reads as ready, in both copies')
    await db.delete(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'form-builder'))
    try {
      forgetPluginStorageStatus()
      const waiting = (await getPluginStorageStatus()).find((status) => status.plugin === 'form-builder')
      ok(waiting && !waiting.ready && /^Its tables are not set up yet: run `pnpm migrate`/.test(waiting.problem ?? ''), `and the reason is forgotten, not shown again when something waits later: ${waiting?.problem}`)
      // A run of this process that works clears a reason too, and the cached answer for both copies, with no wait.
      await storage2.migratePlugins(broken)
      ok((await getPluginStorageStatus()).some((status) => /the disk is full/.test(status.problem ?? '')), 'a new failure is recorded again')
    } finally {
      await db.insert(t.pluginMigrations).values(recorded)
    }
    await storage2.migratePlugins(database)
    ok((await getPluginStorageStatus()).every((status) => status.ready) && (await storage2.getPluginStorageStatus()).every((status) => status.ready), 'ready again in both copies once the migrations run')
    // forgetPluginStorageStatus reaches the other copy's cached answer too (the demo's reset relies on it).
    const saved = await db.select().from(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'form-builder'))
    await db.delete(t.pluginMigrations).where(eq(t.pluginMigrations.plugin, 'form-builder'))
    try {
      ok((await storage2.getPluginStorageStatus()).every((status) => status.ready), 'a ready answer is kept')
      forgetPluginStorageStatus()
      ok((await storage2.getPluginStorageStatus()).some((status) => status.plugin === 'form-builder' && !status.ready && /pnpm migrate/.test(status.problem ?? '')), 'until any copy forgets it')
    } finally {
      await db.insert(t.pluginMigrations).values(saved)
      storage2.forgetPluginStorageStatus()
    }
    ok((await getPluginStorageStatus()).every((status) => status.ready), 'and ready at the end')
  } finally {
    console.error = realConsole
    ;(process.env as Record<string, string | undefined>).NODE_ENV = mode
  }
})

await check('form builder: forms are validated and unique; answers are checked per field and stored as a snapshot; honeypot, closed forms, limits, CSV and cascade', async () => {
  // Forms: one message per problem, keyed so the editor can put it next to its input.
  const bad = await fieldErrors(forms.createForm({ name: ' ', fields: [{ type: 'choice', label: 'Pick' }, { type: 'nope', label: 'x' }], settings: { notifyEmail: 'not-an-email' } }))
  ok(bad.name && bad['fields.0.options'] && bad['fields.1.type'] && bad['settings.notifyEmail'], `form errors: ${JSON.stringify(bad)}`)

  const fields = [
    { id: 'name', type: 'text', label: 'Your name', required: true },
    { id: 'email', type: 'email', label: 'Email', required: true },
    { id: 'phone', type: 'phone', label: 'Phone' },
    { id: 'home', type: 'choice', label: 'Home', options: ['House', 'Flat'], display: 'dropdown', required: true },
    { id: 'pets', type: 'checkboxes', label: 'Other pets', options: ['Dog', 'Cat', 'Bird'] },
    { id: 'kids', type: 'number', label: 'Children' },
    { id: 'from', type: 'date', label: 'Available from' },
    { id: 'notes', type: 'textarea', label: 'Anything else', hint: 'Optional' },
    { id: 'agree', type: 'checkbox', label: 'I agree to a home visit', required: true },
    { type: 'text', label: '  Spaces   collapse  ', unknownProp: '<script>' },
  ]
  const { id } = await forms.createForm({ name: 'Adoption application', description: 'Tell us about you.\n\n\n\nThanks!', fields, settings: { submitLabel: 'Apply', notifyEmail: 'Team@Example.test' } })
  ok(/another form/i.test((await fieldErrors(forms.createForm({ name: 'ADOPTION application' }))).name ?? ''), 'names are unique whatever their case')
  const form = (await forms.getForm(id))!
  ok(form.fields.length === 10 && form.fields[9].label === 'Spaces collapse' && /^f/.test(form.fields[9].id) && !('unknownProp' in form.fields[9]), 'fields are rebuilt: cleaned label, generated id, unknown props dropped')
  ok(form.description === 'Tell us about you.\n\nThanks!' && form.settings.notifyEmail === 'team@example.test', 'description and settings are cleaned')
  ok((await forms.getPublicForm(id))!.submitLabel === 'Apply' && !('settings' in (await forms.getPublicForm(id))!), 'the public view has the button text and no private settings')

  // Answers: checked per type, errors keyed by field id.
  const client = { client: '10.77.0.1' }
  const wrong = await fieldErrors(forms.submitResponse(id, { email: 'nope', phone: '123', home: 'Castle', pets: ['Dog', 'Lion'], kids: '2e3', from: '2026-02-31', agree: false }, client))
  for (const key of ['name', 'email', 'phone', 'home', 'pets', 'kids', 'from', 'agree']) ok(wrong[key], `"${key}" is reported: ${JSON.stringify(wrong)}`)

  const good = { name: '  Ana  ', email: 'Ana@Example.TEST', phone: '+60 12-345 6789', home: 'Flat', pets: ['Bird', 'Dog'], kids: '2', from: '2026-12-01', notes: 'Line one\r\nLine two', agree: 'on', evil: 'ignored' }
  const sent = await forms.submitResponse(id, good, client)
  ok(sent.message.length > 0 && sent.stored, 'a valid response is stored')
  const [stored] = (await forms.listResponses(id)).items
  const value = (k: string) => stored.answers.find((a) => a.id === k)?.value
  ok(value('name') === 'Ana' && value('email') === 'ana@example.test' && value('phone') === '+60123456789', `text cleaned, email lower-cased, phone stored as E.164: ${JSON.stringify(stored.answers)}`)
  ok(JSON.stringify(value('pets')) === '["Dog","Bird"]' && value('agree') === true && value('notes') === 'Line one\nLine two', 'choices in form order, ticked box true, line breaks normalised')
  ok(stored.answers.length === 10 && !stored.answers.some((a) => a.id === 'evil') && stored.answers[0].label === 'Your name', 'one answer per field, with its label; unknown keys ignored')

  // Honeypot: same answer, nothing stored.
  const bot = await forms.submitResponse(id, good, { client: '10.77.0.2', honeypot: 'http://spam.test' })
  ok(bot.message === sent.message && bot.stored === null && (await forms.listResponses(id)).total === 1, 'a filled honeypot looks like success and stores nothing')

  // Renaming a field keeps old answers under their old label; removing one keeps its CSV column.
  await forms.updateForm(id, { fields: fields.slice(0, 8).map((f) => (f.id === 'name' ? { ...f, label: 'Full name' } : f)) })
  await forms.submitResponse(id, { ...good, name: '=HYPERLINK("http://evil.test")', notes: 'Says "hi", twice' }, { client: '10.77.0.3' })
  const { csv, filename } = await forms.exportResponsesCsv(id)
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n')
  ok(/^adoption-application-responses-\d{4}-\d{2}-\d{2}\.csv$/.test(filename), `file name: ${filename}`)
  ok(lines[0] === 'Submitted,Full name,Email,Phone,Home,Other pets,Children,Available from,Anything else,I agree to a home visit,Spaces collapse', `header keeps removed fields at the end: ${lines[0]}`)
  ok(lines[2].includes(`"'=HYPERLINK(""http://evil.test"")"`) && lines[2].includes('"Says ""hi"", twice"'), `formulas are defused and quotes escaped: ${lines[2]}`)

  // Read state, paging, deleting only this form's responses.
  let summary = (await forms.listForms()).find((f) => f.id === id)!
  ok(summary.responses === 2 && summary.unread === 2 && summary.lastResponseAt instanceof Date && summary.fieldCount === 8, `summary: ${JSON.stringify(summary)}`)
  const page = await forms.listResponses(id, { page: 99, limit: 1 })
  ok(page.page === 2 && page.totalPages === 2 && page.items.length === 1, 'a page past the end is clamped to the last one')
  ok((await forms.markResponsesRead(id, [page.items[0].id])) === 1 && (await forms.markResponsesRead(id)) === 1, 'marking read counts only unread rows')
  const other = await forms.createForm({ name: 'Volunteer sign-up', fields: [{ id: 'n', type: 'text', label: 'Name' }] })
  await forms.submitResponse(other.id, { n: 'Bo' }, { client: '10.77.0.4' })
  const otherResponse = (await forms.listResponses(other.id)).items[0].id
  ok((await forms.deleteResponses(id, [otherResponse, page.items[0].id])) === 1, "another form's response is not deleted through this form")
  summary = (await forms.listForms()).find((f) => f.id === id)!
  ok(summary.responses === 1 && summary.unread === 0, 'counts follow')

  // Notification: sent to the form's address through the site's email sender.
  const mails: PluginEmail[] = []
  const realHost = host()
  provideHost({ ...realHost, sendTemplatedEmail: async (message) => (mails.push(message), true) })
  try {
    await forms.notifyNewResponse((await forms.getForm(id))!, stored.answers)
  } finally {
    provideHost(realHost)
  }
  ok(
    mails.length === 1 && mails[0].purpose === 'team-notification' && mails[0].to === 'team@example.test' && mails[0].details?.some((detail) => detail.label === 'Your name' && detail.value === 'Ana'),
    `notification: ${JSON.stringify(mails[0])}`,
  )

  // Closed forms, then the per-visitor limit (10 per 10 minutes, across forms).
  await forms.updateForm(id, { isOpen: false })
  ok(/not accepting/.test(await userError(forms.submitResponse(id, good, { client: '10.77.0.5' }))), 'a closed form refuses responses')
  for (let i = 0; i < 10; i++) await forms.submitResponse(other.id, { n: `v${i}` }, { client: '10.77.0.9' })
  ok(/Too many attempts/.test(await userError(forms.submitResponse(other.id, { n: 'one more' }, { client: '10.77.0.9' }))), 'the 11th response from one address is refused')
  ok((await forms.submitResponse(other.id, { n: 'someone else' }, { client: '10.77.0.10' })).stored, 'another address is not affected')

  // Deleting a form deletes its responses.
  await forms.deleteForm(other.id)
  const { db: fdb, t: ft } = await openFormsDatabase()
  ok((await fdb.select().from(ft.responses).where(eq(ft.responses.formId, other.id))).length === 0, 'responses go with their form')
  ok(/no longer exists/.test(await userError(forms.deleteForm(other.id))), 'deleting twice says it is gone')
  await forms.deleteForm(id)
  await db.delete(t.rateLimits).where(sql`${t.rateLimits.key} like 'plugin:form-builder:%'`)
})

await check('form builder drafts: a draft form is hidden from visitors (no block, no answers) until a person publishes it; only the option makes one, and publishing does not open a closed form', async () => {
  const fields = [{ id: 'who', type: 'text', label: 'Your name', required: true }]
  const { id } = await forms.createForm({ name: 'Draft application', fields, isOpen: false }, { draft: true })
  const plain = await forms.createForm({ name: 'Not a draft application', fields, draft: true } as Record<string, unknown>)
  try {
    ok((await forms.getForm(id))?.draft === true, 'made as a draft')
    ok((await forms.getForm(plain.id))?.draft === false, 'a "draft" key in the data is ignored')
    ok((await forms.listForms()).find((f) => f.id === id)?.draft === true, 'the list says so')
    ok((await forms.getPublicForm(id)) === null, 'visitors get no form')
    ok((await forms.loadFormBlock({ formId: id })) === null, 'the Form block draws nothing')
    ok(/no longer available/i.test(await userError(forms.submitResponse(id, { who: 'Visitor' }, { client: null }))), 'it takes no answers')

    const published = await forms.publishForm(id)
    ok(published.draft === false && published.isOpen === false, 'published, and still closed')
    ok((await forms.getPublicForm(id))?.isOpen === false, 'visitors now get it, with its closed note')
    ok(/not accepting/i.test(await userError(forms.submitResponse(id, { who: 'Visitor' }, { client: null }))), 'a closed form still refuses answers')
    ok(/already published/i.test(await userError(forms.publishForm(id))), 'publishing twice says so')
    ok(/not found/i.test(await userError(forms.publishForm(2_000_000_000))), 'publishing a missing form says so')
  } finally {
    await forms.deleteForm(id)
    await forms.deleteForm(plain.id)
  }
})

await check('form builder spam trap: on by default (older forms too), a filled trap is dropped quietly, switched off it is not drawn or checked', async () => {
  const form = await forms.createForm({ name: 'Spam trap check form', fields: [{ type: 'text', label: 'Name', required: true }] })
  const nameId = (await forms.getForm(form.id))!.fields[0].id
  ok((await forms.getForm(form.id))!.settings.spamTrap === undefined && (await forms.getPublicForm(form.id))!.spamTrap === true, 'on by default, stored as nothing')
  const trapped = await forms.submitResponse(form.id, { [nameId]: 'Bot' }, { client: '10.89.0.1', honeypot: 'https://spam.test' })
  ok(trapped.stored === null, 'a filled trap: nothing stored')
  await forms.updateForm(form.id, { settings: { spamTrap: false } })
  ok((await forms.getForm(form.id))!.settings.spamTrap === false && (await forms.getPublicForm(form.id))!.spamTrap === false, 'switched off: stored and not drawn')
  const kept = await forms.submitResponse(form.id, { [nameId]: 'Autofill' }, { client: '10.89.0.1', honeypot: 'https://filled-by-a-tool.test' })
  ok(kept.stored !== null, 'switched off: a filled box no longer drops the answer')
  // A question can never share the trap's name, or its real answers would be dropped as spam.
  ok((await fieldErrors(forms.createForm({ name: 'Clash form', fields: [{ id: 'website', type: 'text', label: 'Website' }] })))['fields.0.id'], 'the id "website" is reserved')
  ok((await fieldErrors(forms.createForm({ name: 'Clash form', fields: [{ id: 'Website', type: 'text', label: 'Website' }] })))['fields.0.id'], 'in any case')
  const labelled = await forms.createForm({ name: 'Website question form', fields: [{ type: 'text', label: 'Website' }] })
  ok((await forms.getForm(labelled.id))!.fields[0].id !== 'website', 'a question labelled Website gets its own id')
  await forms.deleteForm(labelled.id)
  await forms.updateForm(form.id, { settings: { spamTrap: true } })
  ok((await forms.getForm(form.id))!.settings.spamTrap === undefined, 'switched on again: stored as nothing')
  await forms.deleteForm(form.id)
  const { db, t } = await getDatabase()
  await db.delete(t.rateLimits).where(sql`${t.rateLimits.key} like 'plugin:form-builder:%'`)
})

await check('form builder spam protection: keys saved sealed, only checked keys protect forms, tokens verified per service, outages refuse, a changed key switches it off', async () => {
  const { db, t } = await openFormsDatabase()
  await db.delete(t.settings)
  // The services' verify calls are answered here, without the network.
  const calls: Array<{ url: string; body: URLSearchParams }> = []
  let reply: (url: string) => unknown = () => ({ success: true })
  captcha.setCaptchaFetchForChecks(async (url, init) => {
    calls.push({ url, body: init.body })
    const answer = reply(url)
    if (answer instanceof Error) throw answer
    return { ok: true, json: async () => answer }
  })
  try {
    ok((await captcha.getCaptchaSettings()).active === false, 'off by default')
    ok((await fieldErrors(captcha.saveCaptchaSettings({ provider: 'nope' }))).provider, 'an unknown service is refused')
    ok((await fieldErrors(captcha.saveCaptchaSettings({ provider: 'turnstile', siteKey: 'x' }))).siteKey, 'a malformed site key is refused')
    ok((await fieldErrors(captcha.saveCaptchaSettings({ provider: 'turnstile', siteKey: '0x4AAAAAAAsitekey' }))).secret, 'a secret key is required')
    const secret = '0x4AAAAAAAsecret-key-123'
    const saved = await captcha.saveCaptchaSettings({ provider: 'turnstile', siteKey: '0x4AAAAAAAsitekey', secret })
    ok(saved.secretSet && !saved.active && saved.checkedAt === null, 'saved, not protecting yet')
    const [row] = await db.select().from(t.settings)
    ok(row!.captchaSecretEncrypted !== null && !row!.captchaSecretEncrypted.includes(secret), 'the secret key is stored sealed')
    ok((await fieldErrors(captcha.saveCaptchaSettings({ provider: 'turnstile', siteKey: '0x4AAAAAAAsitekey', enabled: true }))).enabled, 'cannot switch on before the keys are checked')
    ok((await captcha.publicCaptcha()) === null, 'visitors get no widget yet')

    reply = () => ({ success: false })
    ok(/did not pass/.test(await userError(captcha.checkCaptchaKeys('tok', null))), 'keys that fail the check are reported')
    reply = () => ({ success: true })
    const checked = await captcha.checkCaptchaKeys('tok', '203.0.113.9')
    ok(checked.checkedAt !== null, 'a good token marks the keys checked')
    const last = calls.at(-1)!
    ok(last.url.includes('challenges.cloudflare.com') && last.body.get('secret') === secret && last.body.get('remoteip') === '203.0.113.9', 'Turnstile is asked with the secret and the visitor address')
    const on = await captcha.saveCaptchaSettings({ provider: 'turnstile', siteKey: '0x4AAAAAAAsitekey', enabled: true })
    ok(on.active, 'switched on')
    ok(JSON.stringify(await captcha.publicCaptcha()) === JSON.stringify({ provider: 'turnstile', siteKey: '0x4AAAAAAAsitekey' }), 'visitors get the provider and site key, never the secret')

    // A form under protection.
    const form = await forms.createForm({ name: 'Captcha check form', fields: [{ id: 'name', type: 'text', label: 'Name', required: true }] })
    ok((await forms.getPublicForm(form.id))?.captcha?.provider === 'turnstile', 'the public form carries the widget settings')
    const nameId = (await forms.getForm(form.id))!.fields[0].id
    const answer = (name: string) => ({ [nameId]: name })
    const client = { client: '10.88.0.1' }
    ok((await userError(forms.submitResponse(form.id, answer('Ana'), client))) === captcha.CAPTCHA_FAILED, 'no token: refused')
    reply = () => ({ success: false })
    ok((await userError(forms.submitResponse(form.id, answer('Ana'), { ...client, captchaToken: 'bad' }))) === captcha.CAPTCHA_FAILED, 'a failed token: refused')
    reply = () => new Error('network down')
    ok((await userError(forms.submitResponse(form.id, answer('Ana'), { ...client, captchaToken: 'tok' }))) === captcha.CAPTCHA_UNAVAILABLE, 'the service unreachable: refused with an explanation')
    reply = () => ({ success: true })
    const sent = await forms.submitResponse(form.id, answer('Ana'), { ...client, captchaToken: 'tok' })
    ok(sent.stored !== null, 'a good token: stored')
    const bot = await forms.submitResponse(form.id, answer('Bot'), { ...client, honeypot: 'spam', captchaToken: 'bad' })
    ok(bot.stored === null, 'the honeypot still answers bots quietly')

    // reCAPTCHA v3: the action and a score at the minimum.
    const v3 = { provider: 'recaptcha-v3' as const, siteKey: 'v3-site-key-123', secret: 'v3-secret-123', minScore: 50 }
    reply = () => ({ success: true, action: 'submit', score: 0.4 })
    ok((await captcha.verifyCaptchaToken(v3, 'tok', null)) === 'failed', 'v3: a score below the minimum fails')
    reply = () => ({ success: true, action: 'login', score: 0.9 })
    ok((await captcha.verifyCaptchaToken(v3, 'tok', null)) === 'failed', 'v3: another action fails')
    reply = () => ({ success: true, action: 'submit', score: 0.5 })
    ok((await captcha.verifyCaptchaToken(v3, 'tok', null)) === 'ok', 'v3: the minimum passes')
    reply = () => ({ success: true })
    await captcha.verifyCaptchaToken({ provider: 'hcaptcha', siteKey: 'h-site-key-123', secret: 'h-secret-1234', minScore: 50 }, 'tok', null)
    ok(calls.at(-1)!.url.includes('hcaptcha.com') && calls.at(-1)!.body.get('sitekey') === 'h-site-key-123', 'hCaptcha is also sent the site key')
    // The answer must name this site (reCAPTCHA, Turnstile and hCaptcha all send `hostname`).
    ok(captcha.solvedOnThisSite('adopt.example.com', 'https://adopt.example.com') && captcha.solvedOnThisSite('WWW.adopt.example.com', 'https://adopt.example.com') && captcha.solvedOnThisSite('adopt.example.com', 'https://www.adopt.example.com'), 'the same site passes, with or without www')
    ok(!captcha.solvedOnThisSite('evil.example', 'https://adopt.example.com') && !captcha.solvedOnThisSite(undefined, 'https://adopt.example.com') && !captcha.solvedOnThisSite('adopt.example.com.evil.example', 'https://adopt.example.com'), 'another site, or no site named, fails')
    ok(captcha.solvedOnThisSite('testkey.google.com', 'http://localhost:3000') && captcha.solvedOnThisSite(undefined, 'http://127.0.0.1:3000'), 'a site on this machine is not checked (test keys)')
    const liveHost = host()
    provideHost({ ...liveHost, siteUrl: () => 'https://adopt.example.com' })
    try {
      reply = () => ({ success: true, action: 'submit', score: 0.9, hostname: 'evil.example' })
      ok((await captcha.verifyCaptchaToken(v3, 'tok', null)) === 'failed', 'a token solved on another site fails')
      reply = () => ({ success: true, action: 'submit', score: 0.9, hostname: 'adopt.example.com' })
      ok((await captcha.verifyCaptchaToken(v3, 'tok', null)) === 'ok', 'a token solved on this site passes')
    } finally {
      provideHost(liveHost)
    }
    ok((await captcha.verifyCaptchaToken(v3, 'x'.repeat(9000), null)) === 'failed' && (await captcha.verifyCaptchaToken(v3, 42, null)) === 'failed', 'oversized or non-text tokens fail without a call')

    // Switched on but unusable (the site's secret changed, so the saved captcha secret no longer
    // opens): answers are refused, not let through unprotected.
    const usable = await captcha.getCaptchaSettings()
    ok(usable.active, 'protected at this point')
    const siteSecret = process.env.BETTER_AUTH_SECRET
    process.env.BETTER_AUTH_SECRET = 'another-site-secret-for-this-check-0123456789abcdef'
    try {
      const broken = await captcha.getCaptchaSettings()
      ok(broken.enabled && broken.secretUnreadable && !broken.active, 'the saved secret no longer opens')
      ok((await userError(captcha.requireCaptcha('tok', null))) === captcha.CAPTCHA_UNAVAILABLE, 'answers are refused while it is broken')
    } finally {
      process.env.BETTER_AUTH_SECRET = siteSecret
    }

    // A new key clears the check and switches protection off.
    const changed = await captcha.saveCaptchaSettings({ provider: 'turnstile', siteKey: '0x4AAAAAAAotherkey', enabled: true })
    ok(!changed.active && changed.checkedAt === null && !changed.enabled, 'a changed key switches protection off until checked')
    const off = await captcha.saveCaptchaSettings({ provider: null })
    ok(off.provider === null && !off.secretSet, 'switching the service off forgets the keys')
    await forms.deleteForm(form.id)
  } finally {
    captcha.setCaptchaFetchForChecks(null)
    await db.delete(t.settings)
    const site = await getDatabase()
    await site.db.delete(site.t.rateLimits).where(sql`${site.t.rateLimits.key} like 'plugin:form-builder:%'`)
  }
})

await check('form builder: a "Which pet?" question offers listed pets that are not adopted, checks the pick when sent, and stores the name with a reference', async () => {
  ok((await fieldErrors(forms.createForm({ name: 'Bad list', fields: [{ type: 'source', label: 'Pick', source: 'cars' }] })))['fields.0.source'], 'an unknown list is refused')

  // Its own photo: earlier checks delete the shared one. Say which field broke if a pet cannot be made.
  const photo = await saveUpload({ data: png, alt: 'Pet question' })
  const pet = (input: Record<string, unknown>) =>
    savePet(null, { species: 'dog', photoIds: [photo.id], ...input }).catch((e) => {
      throw new Error(`savePet ${input.name}: ${JSON.stringify((e as ValidationError).fieldErrors ?? e.message)}`)
    })
  const listed = await pet({ name: 'Zuri Pickme' })
  const pending = await pet({ name: 'Ayla Pending', species: 'cat', status: 'pending' })
  const adopted = await pet({ name: 'Bo Adopted', status: 'adopted' })
  const hidden = await pet({ name: 'Cy Hidden', unlisted: true })
  const { id } = await forms.createForm({ name: 'Pet question', fields: [{ id: 'pet', type: 'source', source: 'pets', label: 'Which pet?', required: true }] })
  try {
    const choices = (await forms.getPublicForm(id))!.fields[0].choices ?? []
    const labels = choices.map((c) => c.label)
    ok(labels.includes('Zuri Pickme') && labels.includes('Ayla Pending (adoption pending)'), `listed pets are offered, pending ones marked: ${labels.join(', ')}`)
    ok(!labels.some((l) => /Bo Adopted|Cy Hidden/.test(l)), 'adopted and unlisted pets are not offered')
    ok(choices.find((c) => c.label === 'Zuri Pickme')?.value === String(listed.id), "a choice's value is the pet's id")

    const client = { client: '10.78.0.1' }
    ok(/no longer available/.test((await fieldErrors(forms.submitResponse(id, { pet: String(adopted.id) }, client))).pet ?? ''), 'an adopted pet cannot be picked')
    ok(/no longer available/.test((await fieldErrors(forms.submitResponse(id, { pet: String(hidden.id) }, client))).pet ?? ''), 'an unlisted pet cannot be picked')
    ok(/required/.test((await fieldErrors(forms.submitResponse(id, { pet: '' }, client))).pet ?? ''), 'a required pick cannot be blank')

    await forms.submitResponse(id, { pet: String(listed.id) }, client)
    const [answer] = (await forms.listResponses(id)).items[0].answers
    ok(answer.value === 'Zuri Pickme' && answer.ref === `pets:${listed.id}` && answer.type === 'source', `stored as the name with a reference: ${JSON.stringify(answer)}`)
    ok((await forms.exportResponsesCsv(id)).csv.includes('Zuri Pickme'), 'the CSV shows the name')
  } finally {
    await forms.deleteForm(id)
    for (const made of [listed, pending, adopted, hidden]) await deletePet(made.id)
    await removeUpload(photo.id)
    await db.delete(t.rateLimits).where(sql`${t.rateLimits.key} like 'plugin:form-builder:%'`)
  }
})

// Roles: the agreed table, every server action checking a permission, and the users rules.
await check('roles: the permission table is as agreed, every action checks a permission, developer and audit accounts work', async () => {
  // The table agreed with the owner. Any change to what a role may do must change this too.
  const table: Record<Role, string> = {
    // pets pages media theme settings plugins users pluginContent personalData (v = view, e = edit, - = none),
    // then: export personal data, then the activity log (o = own entries, a = everyone's, x = everyone's and download)
    admin: 'e e e e e e e e e x x',
    editor: 'e e e - - - - e e x o',
    developer: 'e e e e e e - e - - o',
    audit: 'v v v v v v v v v - x',
  }
  const areas = ['pets', 'pages', 'media', 'theme', 'settings', 'plugins', 'users', 'pluginContent', 'personalData'] as const
  for (const role of ROLES) {
    const cells = table[role].split(' ')
    areas.forEach((area, i) => {
      const expected = cells[i]
      const view = can(role, `${area}:view`)
      const edit = can(role, `${area}:edit`)
      const got = edit ? 'e' : view ? 'v' : '-'
      ok(got === expected, `${role} on ${area}: expected ${expected}, got ${got}`)
      ok(!edit || view, `${role} can edit ${area} without viewing it`)
    })
    ok(can(role, 'personalData:export') === (cells[9] === 'x'), `${role} and downloading personal data`)
    const activity = can(role, 'activity:export') ? 'x' : can(role, 'activity:view') ? 'a' : can(role, 'activity:own') ? 'o' : '-'
    ok(activity === cells[10], `${role} and the activity log: expected ${cells[10]}, got ${activity}`)
    ok(!can(role, 'activity:export') || can(role, 'activity:view'), `${role} can download the activity log without reading it`)
  }
  ok(!can(asRole('superuser'), 'pets:view') || asRole('superuser') === 'audit', 'an unknown stored role changes nothing')
  ok(asRole('superuser') === 'audit' && asRole(null) === 'audit', 'unknown roles are read as audit')
  // Plugin levels map onto the table.
  ok(accessPermission('personalData', 'view') === 'personalData:view' && !can('developer', accessPermission('personalData', 'view')), 'developers cannot open personal-data screens')
  ok(can('developer', accessPermission('admin', 'edit')) && !can('editor', accessPermission('admin', 'view')), 'admin-level plugin screens are for admins and developers')
  ok(accessOf({ adminOnly: true }) === 'admin' && accessOf({}) === 'all', 'the older adminOnly flag still means admin level')

  // Every exported server action checks a permission. The listed ones are public or are about the
  // person's own account; save/publish in the page builder check it inside persist().
  const allowed = new Set([
    'signInAction', 'signOutAction', 'updateProfileAction', 'changePasswordAction',
    'verifyTwoFactorAction', 'getTwoFactorStatusAction', 'startTwoFactorSetupAction', 'confirmTwoFactorSetupAction',
    'disableTwoFactorAction', 'regenerateBackupCodesAction',
    'startProviderSignInAction', 'getMyProvidersAction', 'connectProviderAction', 'disconnectProviderAction',
    'uploadAvatarAction', 'removeAvatarAction',
    'getEmailChangeStatusAction', 'requestEmailChangeAction', 'cancelEmailChangeAction', 'confirmEmailChangeAction',
    'requestAccountDeletionAction', 'requestEmailVerificationAction',
    'createFirstAdminAction', 'finishSetupAction',
    // Keys for AI assistants belong to the person's own account (requireUser, which refuses an assistant).
    'getAgentKeysAction', 'createAgentKeyAction', 'updateAgentKeyToolsAction', 'revokeAgentKeyAction',
    'requestPasswordResetAction', 'resetPasswordWithTokenAction', 'acceptInviteAction', 'submitFormAction',
    // The public demo's one-click admin (src/server/actions/demo.ts): a sign-in, refused off the demo.
    'enterDemoAction',
  ])
  const { readFileSync, readdirSync } = await import('node:fs')
  const files = [
    ...readdirSync('src/server/actions').map((f) => `src/server/actions/${f}`),
    'src/puck/actions.ts',
    'src/app/(editor)/edit/[id]/actions.ts',
    '../../plugins/form-builder/src/actions.ts',
    '../../plugins/instagram-feed/src/actions.ts',
  ]
  const unchecked: string[] = []
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const part of source.split(/^export async function /m).slice(1)) {
      const name = part.match(/^(\w+)/)?.[1] ?? '?'
      const body = part.split(/^export /m)[0]
      if (allowed.has(name)) continue
      if (!/requirePermission\(|\bpersist\(/.test(body)) unchecked.push(`${file}: ${name}`)
    }
  }
  ok(unchecked.length === 0, `actions without a permission check: ${unchecked.join(', ')}`)

  // Every action that changes something (or downloads) writes to the activity log. Listed: not
  // changes (a test email), or agreed not to be logged (marking responses as read).
  const unlogged = new Set(['sendTestEmailAction', 'sendEmailTemplateTestAction', 'markResponsesReadAction'])
  const silent: string[] = []
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const part of source.split(/^export async function /m).slice(1)) {
      const name = part.match(/^(\w+)/)?.[1] ?? '?'
      const body = part.split(/^export /m)[0]
      // Plugins name the level instead: requirePermission(accessPermission('all', 'edit')).
      if (unlogged.has(name) || !/requirePermission\([^)]*(:edit|:export|'edit'\))/.test(body)) continue
      if (!/record\w*\(/.test(body)) silent.push(`${file}: ${name}`)
    }
  }
  ok(silent.length === 0, `changes that are not logged: ${silent.join(', ')}`)

  // The new roles as accounts: created, changed, and the last-admin rule still holds.
  const dev = await createUser({ email: 'dev@example.test', name: 'Dev Eloper', password: 'developer-password-1', role: 'developer' })
  const aud = await createUser({ email: 'audit@example.test', name: 'Audrey Tor', password: 'audit-password-123', role: 'audit' })
  const roles = Object.fromEntries((await listUsers()).map((u) => [u.email, u.role]))
  ok(roles['dev@example.test'] === 'developer' && roles['audit@example.test'] === 'audit', `stored roles: ${JSON.stringify(roles)}`)
  const bad = await fieldErrors(createUser({ email: 'x@example.test', name: 'X', password: 'some-password-123', role: 'superuser' }))
  ok(bad.role, 'an unknown role is a field error')
  await updateUser(aud.id, { name: 'Audrey Tor', role: 'developer' }, { canChangeRole: true })
  ok((await listUsers()).find((u) => u.id === aud.id)?.role === 'developer', 'a role can be changed to developer')
  const admins = (await listUsers()).filter((u) => u.role === 'admin')
  if (admins.length === 1) {
    const message = await userError(updateUser(admins[0].id, { name: admins[0].name, role: 'audit' }, { canChangeRole: true }))
    ok(/last admin/.test(message), `the last admin cannot become audit: ${message}`)
  }
  await removeAccount(dev.id)
  await removeAccount(aud.id)
})

await check('activity log: entries name fields not values, own vs everyone, failed sign-ins keep no email, plugins prefixed, CSV safe, old entries purged', async () => {
  const { db, t } = await getDatabase()
  await db.delete(t.activityLog)
  const ana = await createUser({ email: 'ana@example.test', name: 'Ana', password: 'ana-password-123456', role: 'editor' })
  const ben = await createUser({ email: 'ben@example.test', name: 'Ben', password: 'ben-password-123456', role: 'audit' })
  const anaActor = { id: ana.id, name: 'Ana', role: 'editor' as const }

  // Changed fields: names only, deep comparison, timestamps ignored.
  const fields = changedFields(
    { name: 'Bella', status: 'available', temperament: ['calm'], updatedAt: new Date(1), notes: 'x' },
    { name: 'Bella', status: 'adopted', temperament: ['calm', 'shy'], updatedAt: new Date(2), notes: 'x' },
  )
  ok(isEqual(fields, ['status', 'temperament']), `changed fields: ${fields}`)

  await recordActivity({ actor: anaActor, action: 'pet.update', area: 'pets', summary: 'Updated the pet “Bella”', subject: { id: 7, label: 'Bella' }, fields, client: '192.0.2.7' })
  await recordActivity({ actor: { id: ben.id, name: 'Ben', role: 'audit' }, action: 'auth.sign-in', area: 'sign-in', summary: 'Signed in', client: null })
  // The page builder's autosave logs a draft at most every 15 minutes: "recently" is per person, action and subject.
  ok(await recordedRecently(ana.id, 'pet.update', 7, 60_000), 'a fresh entry counts as recent')
  ok(!(await recordedRecently(ana.id, 'pet.update', 8, 60_000)), 'another subject does not')
  ok(!(await recordedRecently(ana.id, 'page.draft', 7, 60_000)), 'another action does not')
  ok(!(await recordedRecently(ben.id, 'pet.update', 7, 60_000)), 'another person does not')
  await db.update(t.activityLog).set({ at: new Date(Date.now() - 120_000) }).where(eq(t.activityLog.subjectId, '7'))
  ok(!(await recordedRecently(ana.id, 'pet.update', 7, 60_000)), 'an older entry does not')
  await db.update(t.activityLog).set({ at: new Date() }).where(eq(t.activityLog.subjectId, '7'))

  // A failed sign-in finds the account but stores neither the typed email nor anything typed.
  await recordFailedSignIn('ANA@example.test', '192.0.2.8')
  await recordFailedSignIn('password-typed-in-the-email-box', '192.0.2.9')
  const rows = await db.select().from(t.activityLog)
  ok(rows.length === 4, `four entries, got ${rows.length}`)
  ok(!JSON.stringify(rows).includes('password-typed') && !JSON.stringify(rows).toLowerCase().includes('ana@example.test'), 'no typed email is stored')
  const failed = rows.filter((row) => row.action === 'auth.sign-in-failed')
  ok(failed.some((row) => row.subjectId === ana.id && row.actorId === null) && failed.some((row) => row.subjectId === null), 'failed sign-ins: one on Ana, one unknown')

  // Own scope: what they did plus failed sign-ins on their account. Everyone: all of it.
  const own = await listActivity({ id: ana.id, all: false })
  ok(own.total === 2 && own.entries.every((row) => row.actorId === ana.id || row.subjectId === ana.id), `Ana sees her own: ${own.total}`)
  const everyone = await listActivity({ id: ben.id, all: true })
  ok(everyone.total === 4, `audit sees everything: ${everyone.total}`)
  ok((await listActivity({ id: ben.id, all: false }, { actor: ana.id })).total === 1, 'the person filter cannot widen the own scope')
  ok((await listActivity({ id: ben.id, all: true }, { actor: ana.id })).total === 1, 'filter by person')
  ok((await listActivity({ id: ben.id, all: true }, { area: 'sign-in' })).total === 3, 'filter by area')
  ok(/Unknown area/.test(await userError(listActivity({ id: ben.id, all: true }, { area: 'nope' }))), 'an unknown area is refused')
  ok(/not valid/.test(await userError(listActivity({ id: ben.id, all: true }, { from: 'yesterday-ish' }))), 'a bad date is refused')
  const future = new Date(Date.now() + 60_000).toISOString()
  ok((await listActivity({ id: ben.id, all: true }, { from: future })).total === 0 && (await listActivity({ id: ben.id, all: true }, { to: future })).total === 4, 'date range')
  ok(isEqual((await listActivityActors()).map((a) => a.name), ['Ana', 'Ben']), 'people with entries')

  // CSV: a summary that looks like a formula is defused; commas and quotes are escaped.
  await recordActivity({ actor: anaActor, action: 'pet.update', area: 'pets', summary: '=HYPERLINK("http://evil")', subject: { id: 8, label: 'Rex, "the dog"' } })
  const csv = await exportActivityCsv({ id: ben.id, all: true })
  ok(csv.rows === 5 && !csv.truncated && csv.csv.startsWith('\uFEFFWhen (UTC),Who'), 'CSV header and rows')
  ok(csv.csv.includes(`"'=HYPERLINK(""http://evil"")"`) && csv.csv.includes(`"Rex, ""the dog"""`), 'CSV cells are escaped and formulas defused')

  // Plugins: recorded under `plugins` only with their own name in front, and only for a signed-in person.
  const before = (await db.select().from(t.activityLog)).length
  await host().recordActivity({ action: 'pet.delete', summary: 'pretending to be the site' })
  await host().recordActivity({ action: 'form-builder.form.update', summary: 'Updated the form' })
  ok((await db.select().from(t.activityLog)).length === before, 'a non-plugin action is refused, and nothing is logged with nobody signed in')

  // Retention: older than ACTIVITY_LOG_DAYS (default 365) is purged.
  ok(activityRetentionDays() === 365, 'kept for a year by default')
  const day = 24 * 60 * 60 * 1000
  await db.insert(t.activityLog).values({ action: 'pet.update', area: 'pets', summary: 'old', at: new Date(Date.now() - 366 * day) })
  await db.insert(t.activityLog).values({ action: 'pet.update', area: 'pets', summary: 'recent', at: new Date(Date.now() - 364 * day) })
  ok((await purgeOldActivity()) === 1, 'one old entry purged')
  const saved = process.env.ACTIVITY_LOG_DAYS
  process.env.ACTIVITY_LOG_DAYS = '90'
  ok(activityRetentionDays() === 90 && (await purgeOldActivity()) === 1, 'ACTIVITY_LOG_DAYS shortens it')
  process.env.ACTIVITY_LOG_DAYS = 'nonsense'
  ok(activityRetentionDays() === 365, 'a bad value falls back to a year')
  if (saved === undefined) delete process.env.ACTIVITY_LOG_DAYS
  else process.env.ACTIVITY_LOG_DAYS = saved

  // Entries outlive their account (no foreign key) and keep the name.
  await removeAccount(ana.id)
  ok((await listActivity({ id: ben.id, all: true }, { actor: ana.id })).entries.every((row) => row.actorName === 'Ana'), 'entries outlive the account')
  await removeAccount(ben.id)
  await db.delete(t.activityLog)
})

await check('email: SMTP settings are validated, the password is stored only encrypted, environment variables override fields, and mail goes out (Mailpit)', async () => {
  const { db, t } = await getDatabase()
  await db.delete(t.emailSettings)
  const saved = { ...process.env }
  const restoreEnv = () => {
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USER', 'SMTP_PASSWORD', 'EMAIL_FROM', 'EMAIL_REPLY_TO', 'BETTER_AUTH_SECRET']) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
  for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USER', 'SMTP_PASSWORD', 'EMAIL_FROM', 'EMAIL_REPLY_TO']) delete process.env[key]
  try {
    // The secret box: a round trip, and nothing opens with the wrong purpose, a changed byte or another secret.
    const sealed = seal('s3cret pass', 'smtp-password')
    ok(open(sealed, 'smtp-password') === 's3cret pass' && !sealed.includes('s3cret'), 'sealed and opened')
    ok(seal('same', 'x') !== seal('same', 'x'), 'a fresh IV each time')
    ok(open(sealed, 'other-purpose') === null, 'another purpose cannot open it')
    const parts = sealed.split('.')
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BA' : 'AA')
    ok(open(parts.join('.'), 'smtp-password') === null && open('garbage', 'smtp-password') === null, 'a changed value is refused')

    ok(isEqual(parseFrom('Pet Adopt <no-reply@example.test>'), { name: 'Pet Adopt', address: 'no-reply@example.test' }) && parseFrom('a@b.test')?.name === null && parseFrom('Nope <not-an-email>') === null, 'EMAIL_FROM is parsed')

    // Nothing set: no sender, and the view says what is missing.
    ok((await getEmailSender()) === null, 'no email until it is set up')
    const empty = await getEmailSettingsView()
    ok(!empty.ready && empty.problems.length >= 2 && empty.port === 587 && empty.security === 'starttls', `defaults: ${JSON.stringify(empty.problems)}`)

    // Validation, per field.
    const bad = await fieldErrors(saveEmailSettings({ host: 'https://smtp.example.test', port: '70000', security: 'ssl', fromAddress: 'nope', replyTo: 'also nope' }))
    ok(bad.host && bad.port && bad.security && bad.fromAddress && bad.replyTo, `field errors: ${Object.keys(bad)}`)
    ok((await fieldErrors(saveEmailSettings({ host: 'smtp.example.test' }))).fromAddress, 'a server needs a sender address')
    ok((await fieldErrors(saveEmailSettings({ port: '25.5' }))).port, 'a port is a whole number')
    // A typed mail server must be public: the site connects to it.
    ok(/private network/.test((await fieldErrors(saveEmailSettings({ host: '10.0.0.5', fromAddress: 'a@b.test' }))).host ?? ''), 'a mail server inside a private network is refused')
    ok(/private network/.test((await fieldErrors(saveEmailSettings({ host: '169.254.169.254', fromAddress: 'a@b.test' }))).host ?? ''), 'so is a link-local address')
    const smtpRefused = async (run: () => Promise<unknown>) => run().then(() => '', (error) => String(error))
    ok(/private network/.test(await smtpRefused(() => smtpTarget('192.168.1.20'))) && /private network/.test(await smtpRefused(() => smtpTarget('fd00::25'))), 'and refused again when sending')
    ok(isEqual(await smtpTarget('10.0.0.5', true), { host: '10.0.0.5' }), 'a server from SMTP_HOST is trusted')
    ok(isEqual(await smtpTarget('localhost'), { host: 'localhost' }) && isEqual(await smtpTarget('93.184.216.34'), { host: '93.184.216.34' }), 'this machine (development) and public addresses pass')
    process.env.SMTP_PRIVATE_ADDRESSES = '1'
    try {
      ok(isEqual(await smtpTarget('10.0.0.5'), { host: '10.0.0.5' }), 'SMTP_PRIVATE_ADDRESSES=1 allows it')
    } finally {
      delete process.env.SMTP_PRIVATE_ADDRESSES
    }
    const smtpMode = process.env.NODE_ENV
    try {
      ;(process.env as Record<string, string>).NODE_ENV = 'production'
      ok(/private network/.test(await smtpRefused(() => smtpTarget('localhost'))) && /private network/.test(await smtpRefused(() => smtpTarget('127.0.0.1'))), 'this machine is refused in production (by name, through the lookup, and by address)')
    } finally {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = smtpMode
    }

    // Saved with a password: encrypted at rest, never in the view.
    const first = await saveEmailSettings({ host: 'localhost', port: 1025, security: 'none', username: 'mailer', password: 'pa55-word!', fromName: 'Pet Adopt', fromAddress: 'no-reply@pet-adopt.test', replyTo: 'team@pet-adopt.test' })
    ok(['server', 'port', 'encryption', 'user name', 'password', 'sender address'].every((field) => first.changed.includes(field)), `changed fields: ${first.changed}`)
    const [row] = await db.select().from(t.emailSettings)
    ok(row.passwordEncrypted?.startsWith('v1.') && !JSON.stringify(row).includes('pa55-word!'), 'the password is stored encrypted only')
    const view = await getEmailSettingsView()
    ok(view.ready && view.passwordSet && !JSON.stringify(view).includes('pa55') && !('password' in view), 'ready, and the view never carries the password')
    ok((await resolveSmtp()).config.password === 'pa55-word!', 'the server can read it back')

    // Saving without a password keeps it; clearing removes it, and then a user without a password is not ready.
    const second = await saveEmailSettings({ host: 'localhost', fromName: 'Pet Adopt Team' })
    ok(isEqual(second.changed, ['sender name']) && (await resolveSmtp()).config.password === 'pa55-word!', `a blank password keeps the saved one: ${second.changed}`)
    // The saved password belongs to its server: moving the server needs it typed again (or removed),
    // or whoever may edit the settings could have it sent to a server of their own.
    ok((await fieldErrors(saveEmailSettings({ host: 'smtp.elsewhere.test' }))).password, 'a new server needs the password again')
    ok((await resolveSmtp()).config.host === 'localhost' && (await resolveSmtp()).config.password === 'pa55-word!', 'and nothing was saved')
    await saveEmailSettings({ host: 'LOCALHOST' })
    await saveEmailSettings({ host: 'smtp.elsewhere.test', password: 'typed-again-1' })
    ok((await resolveSmtp()).config.password === 'typed-again-1', 'typed again: saved for the new server')
    process.env.SMTP_PASSWORD = 'from-the-environment'
    ok((await fieldErrors(saveEmailSettings({ host: 'smtp.third.test' }))).host, 'a password from the environment stays with its server')
    delete process.env.SMTP_PASSWORD
    await saveEmailSettings({ host: 'localhost', password: 'pa55-word!' })
    await saveEmailSettings({ clearPassword: true })
    const cleared = await getEmailSettingsView()
    ok(!cleared.passwordSet && !cleared.ready && cleared.problems.some((p) => /password/.test(p)), 'cleared: the user now needs a password')

    // A changed BETTER_AUTH_SECRET makes the stored password unreadable, and the screen says so.
    await saveEmailSettings({ password: 'pa55-word!' })
    process.env.BETTER_AUTH_SECRET = 'a-completely-different-secret-for-this-check-0123456789'
    const unreadable = await getEmailSettingsView()
    ok(unreadable.passwordUnreadable && !unreadable.passwordSet && !unreadable.ready, 'a changed secret: enter the password again')
    restoreEnv()
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USER', 'SMTP_PASSWORD', 'EMAIL_FROM', 'EMAIL_REPLY_TO']) delete process.env[key]

    // Environment variables win field by field, lock those fields, and are reported when wrong.
    process.env.SMTP_HOST = 'smtp.env.test'
    process.env.EMAIL_FROM = 'Env Sender <env@pet-adopt.test>'
    process.env.SMTP_PORT = 'eighty'
    const locked = await getEmailSettingsView()
    ok(locked.host === 'smtp.env.test' && locked.fromAddress === 'env@pet-adopt.test' && locked.fromName === 'Env Sender', 'environment values are used')
    ok(locked.locked.host === 'SMTP_HOST' && locked.locked.fromAddress === 'EMAIL_FROM' && locked.locked.port === 'SMTP_PORT' && !locked.locked.username, `locked fields: ${JSON.stringify(locked.locked)}`)
    ok(locked.problems.some((p) => /SMTP_PORT/.test(p)) && !locked.ready, 'a bad variable is reported')
    await saveEmailSettings({ host: 'ignored.example.test', username: 'changed' })
    const [afterEnv] = await db.select().from(t.emailSettings)
    ok(afterEnv.host === 'localhost' && afterEnv.username === 'changed', 'a locked field is not saved; the others are')
    restoreEnv()
    for (const key of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USER', 'SMTP_PASSWORD', 'EMAIL_FROM', 'EMAIL_REPLY_TO']) delete process.env[key]

    // A real send through the compose Mailpit (any login is accepted there).
    const mailpit = process.env.MAILPIT_URL || 'http://127.0.0.1:8025'
    const reachable = await fetch(`${mailpit}/api/v1/info`).then((r) => r.ok, () => false)
    ok(reachable, `Mailpit is not running at ${mailpit}: docker compose up -d mailpit`)
    await saveEmailSettings({ host: '127.0.0.1', port: 1025, security: 'none', username: 'mailer', password: 'pa55-word!', fromName: 'Pet Adopt', fromAddress: 'no-reply@pet-adopt.test', replyTo: 'team@pet-adopt.test' })
    const sender = await getEmailSender()
    ok(sender !== null && sender.status?.().provider === 'SMTP', 'the built-in SMTP sender is used when no plugin sends email')
    // A mail server on this machine (Mailpit) lifts the test-email limit; a real one keeps it.
    ok(['localhost', 'LOCALHOST', 'mail.localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]'].every(isLoopbackHost) && !['smtp.example.com', '10.0.0.1', '1127.0.0.1', 'localhost.example.com', ''].some(isLoopbackHost), 'loopback hosts')
    ok(await sendsToLocalServer(), 'sending to 127.0.0.1 counts as a local server')
    const subject = `Check ${Date.now()}`
    await sender!.send({ to: 'someone@pet-adopt.test', subject, text: 'Plain text body', html: '<p>HTML body</p>' })
    let found: { From: { Name: string; Address: string }; To: Array<{ Address: string }>; ReplyTo: Array<{ Address: string }>; Subject: string } | undefined
    for (let i = 0; i < 20 && !found; i++) {
      const list = (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`)).json()) as { messages: (typeof found)[] }
      found = list.messages[0]
      if (!found) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    ok(found?.Subject === subject && found.From.Address === 'no-reply@pet-adopt.test' && found.From.Name === 'Pet Adopt', `delivered with the sender: ${JSON.stringify(found?.From)}`)
    ok(found?.To[0]?.Address === 'someone@pet-adopt.test' && found?.ReplyTo[0]?.Address === 'team@pet-adopt.test', 'to and reply-to')

    // A wrong server fails with a reason, quickly.
    await saveEmailSettings({ port: 1 })
    const failure = await (await getEmailSender())!.send({ to: 'someone@pet-adopt.test', subject: 'x', text: 'x' }).then(() => '', (error: Error) => error.message)
    ok(/ECONNREFUSED|connect/i.test(failure), `an unreachable server is an error: ${failure}`)
    // Only this check's own message: the inbox is the developer's too.
    await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`, { method: 'DELETE' })
  } finally {
    restoreEnv()
    await db.delete(t.emailSettings)
  }
})

await check('email templates: only allowed blocks and placeholders, no answers to visitors, a required reset link, escaping, system emails edited in place, a library used where picked, plugin defaults that always exist, and real sends (Mailpit)', async () => {
  const { db, t } = await getDatabase()
  await db.delete(t.emailTemplates)
  const ctx = await emailContext({ name: '<b>Ana</b> & co', resetLink: 'https://example.test/r?token=a&b=1', minutes: '60', title: 'Adopt "Rex"' })

  // Every built-in template passes its own rules.
  for (const purpose of EMAIL_PURPOSES) ok(validateTemplate(DEFAULT_TEMPLATES[purpose], purpose).ok, `the built-in ${purpose} template is valid`)

  // The layout is rebuilt from allowed parts: unknown props and control characters go.
  const rebuilt = validateTemplate(
    { root: { props: { subject: 'Hi {{siteName}}\u0007', footer: '', extra: 'x' } }, content: [{ type: 'Text', props: { id: 'a', text: 'Hello\u0000 {{name}}', align: 'middle', onclick: 'alert(1)' } }] },
    'password-reset',
  )
  ok(!rebuilt.ok && rebuilt.errors.some((e) => /resetLink/.test(e)), 'a reset email must contain {{resetLink}}')
  const clean = validateTemplate(
    { root: { props: { subject: 'Hi {{siteName}}\u0007' } }, content: [{ type: 'Text', props: { id: 'a', text: 'Hello\u0000 {{name}}', align: 'middle', onclick: 'alert(1)' } }, { type: 'Button', props: { label: 'Go', url: '{{resetLink}}' } }] },
    'password-reset',
  )
  ok(clean.ok && clean.data.content[0].type === 'Text' && isEqual(clean.data.content[0].props, { id: 'a', text: 'Hello {{name}}', align: 'left', size: 'normal' }) && clean.data.root.props.subject === 'Hi {{siteName}}', `rebuilt: ${JSON.stringify(clean.ok && clean.data)}`)

  const errorsOf = (content: unknown[], purpose: EmailPurpose = 'visitor-message') => {
    const result = validateTemplate({ root: { props: { subject: 'S' } }, content }, purpose)
    return result.ok ? [] : result.errors
  }
  ok(errorsOf([{ type: 'Script', props: {} }]).some((e) => /cannot be used/.test(e)), 'unknown blocks are refused')
  ok(errorsOf([{ type: 'Text', props: { text: 'Hi {{resetLink}} {{password}}' } }]).length === 2, 'placeholders of another purpose, or unknown ones, are refused')
  ok(errorsOf([{ type: 'Details', props: {} }]).some((e) => /details can only go/.test(e)), 'a message to a visitor cannot list details')
  ok(errorsOf([{ type: 'Details', props: {} }], 'team-notification').length === 0, 'a team notification can')
  for (const url of ['javascript:alert(1)', '//evil.test', 'https://user:pw@evil.test', '{{resetLink}}', '{{name}}', 'data:text/html,x']) {
    ok(errorsOf([{ type: 'Button', props: { label: 'x', url } }]).some((e) => /link must be/.test(e)), `button link refused: ${url}`)
  }
  for (const url of ['https://example.test/a?b=1', '/pets', '{{siteUrl}}', '{{siteUrl}}/pets']) ok(errorsOf([{ type: 'Button', props: { label: 'x', url } }]).length === 0, `button link allowed: ${url}`)
  ok(errorsOf([{ type: 'Image', props: { image: { id: 1, url: 'https://evil.test/x.png', alt: '' } } }]).some((e) => /media library/.test(e)), 'images come from the media library only')
  ok(errorsOf([{ type: 'Columns', props: { left: [{ type: 'Columns', props: {} }] } }]).some((e) => /inside columns/.test(e)), 'no columns in columns')
  ok(errorsOf(Array.from({ length: 61 }, () => ({ type: 'Divider', props: {} }))).some((e) => /at most 60/.test(e)), 'at most 60 blocks')

  // Rendering escapes what people typed and what placeholders hold, in text and in links.
  const tricky = validateTemplate(
    {
      root: { props: { subject: 'Hello {{name}}', preheader: 'Pre', footer: 'Bye <i>' } },
      content: [
        { type: 'Heading', props: { text: '<script>alert(1)</script>', level: 'h1' } },
        { type: 'Text', props: { text: 'Hi {{name}},\n\nSecond paragraph' } },
        { type: 'Button', props: { label: 'Reset', url: '{{resetLink}}' } },
        { type: 'Columns', props: { left: [{ type: 'Text', props: { text: 'Left' } }], right: [{ type: 'Divider', props: {} }] } },
      ],
    },
    'password-reset',
  )
  ok(tricky.ok, 'the tricky template is valid')
  const email = renderEmail((tricky as { data: TemplateData }).data, ctx)
  ok(!email.html.includes('<script>') && email.html.includes('&lt;script&gt;') && email.html.includes('&lt;b&gt;Ana&lt;/b&gt; &amp; co') && email.html.includes('Bye &lt;i&gt;'), 'typed text and placeholder values are escaped')
  ok(email.html.includes('href="https://example.test/r?token=a&amp;b=1"') && email.html.includes('class="pa-columns"'), 'the reset link is filled in, escaped, and columns render')
  ok(email.subject === 'Hello <b>Ana</b> & co' && email.text.includes('Reset: https://example.test/r?token=a&b=1') && email.text.includes('Second paragraph'), `plain text and subject: ${email.subject}`)

  ok(email.html.includes('mso-padding-alt') && email.html.includes('<!--[if mso]><table role="presentation" width="600"') && email.html.includes(`bgcolor="${ctx.theme.surface}"`), 'classic Outlook gets a bulletproof button, a fixed width and bgcolor')

  // The email's logo (page settings): the logo from Site settings at a size, aligned, optionally linked,
  // and optionally with the site's name beside or under it, either way round. Old templates keep the old look.
  const logoEmail = (root: Record<string, unknown>, logo: RenderContext['logo'] = { url: '/media/logo.png', alt: 'Our logo' }) => {
    const layout = validateTemplate({ root: { props: { subject: 'Logo', ...root } }, content: [{ type: 'Text', props: { text: 'Body' } }] }, 'test')
    if (!layout.ok) throw new Error(layout.errors.join(' '))
    return { root: layout.data.root.props, html: renderEmail(layout.data, { ...ctx, logo }).html }
  }
  ok(isEqual(logoEmail({ logoSize: 'huge', logoLayout: 'diagonal' }).root, { subject: 'Logo', preheader: '', footer: '', ...LOGO_DEFAULTS }), 'missing or unknown logo options keep the old look')
  ok(errorsOf([{ type: 'Logo', props: {} }]).some((e) => /cannot be used/.test(e)), 'there is no Logo block: the logo is the email’s own')
  const linked = logoEmail({ logoSize: 'large', logoAlign: 'left', logoLink: true }).html
  ok(linked.includes('<td align="left" style="padding:28px 32px 0">') && linked.includes(`<a href="${ctx.origin}" target="_blank" style="text-decoration:none"><img src="${ctx.origin}/media/logo.png" alt="Our logo" height="64"`), 'large, left, linked')
  const order = (html: string) => (html.indexOf('<img') < html.indexOf(`>${ctx.values.siteName}</span>`) ? 'logo first' : 'name first')
  const horizontal = logoEmail({ showSiteName: true, logoLayout: 'horizontal' }).html
  ok(order(horizontal) === 'logo first' && /<tr><td valign="middle"[^>]*><img[^]*?<\/td><td valign="middle">/.test(horizontal), 'horizontal: logo then name, in one row')
  ok(order(logoEmail({ showSiteName: true, logoLayout: 'horizontal-reverse' }).html) === 'name first', 'horizontal reversed: name then logo')
  const vertical = logoEmail({ showSiteName: true, logoLayout: 'vertical', logoAlign: 'right' }).html
  ok(order(vertical) === 'logo first' && vertical.includes('</td></tr><tr><td align="right">'), 'vertical: logo above name, in two rows')
  ok(order(logoEmail({ showSiteName: true, logoLayout: 'vertical-reverse' }).html) === 'name first', 'vertical reversed: name above logo')
  const nameOnly = logoEmail({ showSiteName: true }, null).html
  ok(nameOnly.split(`>${ctx.values.siteName}</span>`).length === 2 && !nameOnly.includes('<img'), 'without a logo: the name once')

  // The site's own emails have no library: the built-in one is edited in place and can be restored.
  const admin = (await listUsers()).find((user) => user.role === 'admin')!
  ok((await fieldErrors(createEmailTemplate({ name: 'My reset', purpose: 'password-reset' }, admin.id))).purpose, 'no library templates for the site’s own emails')
  ok(!(await getSystemEmail('password-reset')).customised, 'the original to start with')
  ok(Object.keys(await fieldErrors(saveSystemEmail('password-reset', { root: { props: { subject: 'x' } }, content: [{ type: 'Text', props: { text: 'no link' } }] }, admin.id))).length > 0, 'an edited reset email still needs {{resetLink}}')
  const custom = structuredClone(DEFAULT_TEMPLATES['password-reset'])
  custom.root.props.subject = 'Custom reset for {{name}}'
  await saveSystemEmail('password-reset', custom, admin.id)
  await saveSystemEmail('password-reset', custom, admin.id)
  ok((await getSystemEmail('password-reset')).customised && (await db.select().from(t.emailTemplates).where(eq(t.emailTemplates.purpose, 'password-reset'))).length === 1 && !(await listEmailTemplates()).some((item) => item.purpose === 'password-reset'), 'edited in place: one row however many saves, and not in the library')

  // The password reset email uses the edited version, and the original after a restore.
  const sent: EmailMessage[] = []
  const user = await createUser({ email: 'tpl@example.test', name: 'Tem Plate', password: 'template-password-123', role: 'editor' })
  const capture = { send: async (message: EmailMessage) => void sent.push(message) }
  await (await prepareResetEmail('tpl@example.test', ip(90), capture))()
  ok(sent[0]?.subject === 'Custom reset for Tem Plate' && /reset-password\?token=/.test(sent[0].text), `the reset email uses the edited version: ${sent[0]?.subject}`)
  ok((await restoreSystemEmail('password-reset')) && !(await getSystemEmail('password-reset')).customised, 'restored')
  await (await prepareResetEmail('tpl@example.test', ip(91), capture))()
  ok(sent[1]?.subject === 'Reset your Pet Adopt password' || /^Reset your .+ password$/.test(sent[1]?.subject ?? ''), `the original again: ${sent[1]?.subject}`)

  // Form emails have a library: as many as people like, unique names, layouts checked on save, and
  // used only where a form picks one (otherwise the built-in email).
  const a = await createEmailTemplate({ name: 'Friendly notification', purpose: 'team-notification' }, admin.id)
  ok(/already has this name/.test((await fieldErrors(createEmailTemplate({ name: 'FRIENDLY notification', purpose: 'visitor-message' }, admin.id))).name ?? ''), 'names are unique whatever their case')
  const b = await createEmailTemplate({ name: 'Second notification', purpose: 'team-notification', fromId: a.id }, admin.id)
  ok((await fieldErrors(createEmailTemplate({ name: 'Wrong copy', purpose: 'visitor-message', fromId: a.id }, admin.id))).purpose, 'a copy keeps its purpose')
  const bad = await fieldErrors(saveEmailTemplate(a.id, { data: { root: { props: { subject: '' } }, content: [{ type: 'Text', props: { text: '{{nope}}' } }] } }))
  ok(Object.keys(bad).length >= 2 && Object.keys(bad).every((key) => key.startsWith('template.')), `layout problems come back one per field error: ${JSON.stringify(bad)}`)
  ok((await pickTemplate('team-notification')).templateId === null, 'nothing chosen: the built-in email, however many templates exist')
  ok((await pickTemplate('team-notification', a.id)).templateId === a.id, 'a chosen template is used')
  const other = await createEmailTemplate({ name: 'Confirmation look', purpose: 'visitor-message' }, admin.id)
  ok((await pickTemplate('team-notification', other.id)).templateId === null, 'a template of another type falls back to the built-in email')
  const library = await listEmailTemplates()
  ok(isEqual(library.map((item) => item.name).sort(), ['Confirmation look', 'Form confirmation', 'Form response', 'Friendly notification', 'Second notification']), `the library: people's templates and the form builder's defaults: ${library.map((item) => item.name)}`)
  ok(library.find((item) => item.name === 'Friendly notification')?.createdByName === admin.name && library.find((item) => item.name === 'Form response')?.createdByName === null, 'created by: the person, or nobody for a plugin default')

  // Plugin defaults: seeded, never deleted, editable and restorable, and the fallback for that plugin's emails.
  const seededNotification = library.find((item) => item.seedKey === 'form-builder:notification')!
  ok(seededNotification.purpose === 'team-notification' && !seededNotification.edited, 'the form builder’s notification default is seeded')
  ok(/cannot be deleted/.test(await userError(deleteEmailTemplate(seededNotification.id))), 'a plugin default cannot be deleted')
  const changed = structuredClone((await getEmailTemplate(seededNotification.id))!.data)
  changed.root.props.subject = 'Changed: {{title}}'
  await saveEmailTemplate(seededNotification.id, { data: changed })
  ok((await getEmailTemplate(seededNotification.id))!.edited, 'edited')
  const restored = await restoreSeededTemplate(seededNotification.id)
  ok(!restored.edited && restored.data.root.props.subject === 'New response: {{title}}', 'restored to the plugin’s own layout')
  ok(/Only a default/.test(await userError(restoreSeededTemplate(a.id))), 'only plugin defaults can be restored')
  ok((await pickTemplate('team-notification', 999999, 'form-builder:notification')).templateId === seededNotification.id, 'a missing pick falls back to the plugin default')
  ok((await pickTemplate('team-notification', null, 'form-builder:confirmation')).templateId === null, 'a default of another type is not used')
  await deleteEmailTemplate(b.id)
  ok((await pickTemplate('team-notification', b.id)).templateId === null, 'deleted: the built-in email')

  // "Used by": the form builder reports which forms use which template.
  const { id: usingForm } = await forms.createForm({ name: 'Uses a template', fields: [{ id: 'm', type: 'email', label: 'Email' }], settings: { notifyEmail: 'team@example.test', notifyTemplateId: a.id, confirmationFieldId: 'm', confirmationTemplateId: other.id } })
  const { id: plainForm } = await forms.createForm({ name: 'Uses the defaults', fields: [{ id: 'm', type: 'email', label: 'Email' }], settings: { notifyEmail: 'team@example.test', confirmationFieldId: 'm' } })
  const usage = await getEmailTemplateUsage()
  ok(usage.get('form-builder:notification')?.some((use) => use.label === 'Form “Uses the defaults” (notification)') && usage.get('form-builder:confirmation')?.length === 1, 'forms that picked nothing use the defaults')
  await forms.deleteForm(plainForm)
  ok(usage.get(a.id)?.[0]?.label === 'Form “Uses a template” (notification)' && usage.get(a.id)?.[0]?.href === `/admin/plugins/form-builder/forms/${usingForm}`, `used by: ${JSON.stringify(usage.get(a.id))}`)
  ok(usage.get(other.id)?.[0]?.label === 'Form “Uses a template” (confirmation)', 'the confirmation template too')
  await forms.deleteForm(usingForm)

  // Visitor confirmations never carry answers, whatever is passed.
  const confirmation = await renderPurposeEmail({ purpose: 'visitor-message', values: { title: 'Hello' }, details: [{ label: 'Secret', value: 'visitor text' }] })
  ok(!confirmation.html.includes('visitor text') && !confirmation.text.includes('visitor text'), 'nothing typed in a message to a visitor')

  // The form builder: a confirmation needs an Email question, and is limited per address.
  const fields = [
    { id: 'name', type: 'text', label: 'Name' },
    { id: 'mail', type: 'email', label: 'Your email', required: true },
  ]
  ok((await fieldErrors(forms.createForm({ name: 'Confirm me', fields, settings: { confirmationFieldId: 'name' } })))['settings.confirmationFieldId'], 'the confirmation must use an Email question')
  const { id: formId } = await forms.createForm({ name: 'Confirm me', fields, settings: { confirmationFieldId: 'mail', notifyEmail: 'team@example.test' } })
  const form = (await forms.getForm(formId))!
  const captured: PluginEmail[] = []
  const realHost = host()
  provideHost({ ...realHost, sendTemplatedEmail: async (message) => (captured.push(message), true) })
  try {
    const answers = [
      { id: 'name', label: 'Name', type: 'text' as const, value: 'Visitor text' },
      { id: 'mail', label: 'Your email', type: 'email' as const, value: 'visitor@example.test' },
    ]
    const results = []
    for (let i = 0; i < 4; i++) results.push(await forms.confirmToVisitor(form, answers, `10.88.0.${i}`))
    ok(isEqual(results, [true, true, true, false]), `three confirmations an hour to one address: ${results}`)
    // One mailbox per confirmation: a "+tag" counts as the same mailbox, and an address that a
    // mailer would read as a list is never a recipient.
    const sentBefore = captured.length
    const withMail = (value: string) => [answers[0], { ...answers[1], value }]
    ok(!(await forms.confirmToVisitor(form, withMail('visitor+two@example.test'), '10.88.1.1')) && !(await forms.confirmToVisitor(form, withMail('VISITOR+3@Example.test'), '10.88.1.2')), 'a +tag does not get round the limit')
    for (const list of ['x1,victim@example.test', 'a@b.test;victim@example.test', '<a@b.test>victim@example.test', '"x"@b.test', 'a@b.test,c@d.test']) {
      ok(!formFields.EMAIL_PATTERN.test(list) && !(await forms.confirmToVisitor(form, withMail(list), '10.88.2.1')), `${list} is not one mailbox`)
    }
    ok(captured.length === sentBefore && formFields.EMAIL_PATTERN.test('first.last+tag@sub.example.co') && formFields.mailboxKey(' First.Last+Tag@Example.CO ') === 'first.last@example.co', 'ordinary addresses still pass')
    ok(captured[0].purpose === 'visitor-message' && captured[0].to === 'visitor@example.test' && !captured[0].details && captured[0].values?.title === 'Confirm me' && captured[0].fallback === 'form-builder:confirmation', `the confirmation: ${JSON.stringify(captured[0])}`)
    await forms.notifyNewResponse(form, answers)
    const note = captured.at(-1)!
    ok(note.purpose === 'team-notification' && note.to === 'team@example.test' && note.details?.some((detail) => detail.value === 'Visitor text'), 'the team notification carries the answers as details')
  } finally {
    provideHost(realHost)
  }

  // A real notification through Mailpit, with the answers in it.
  const mailpit = process.env.MAILPIT_URL || 'http://127.0.0.1:8025'
  await saveEmailSettings({ host: '127.0.0.1', port: 1025, security: 'none', fromName: 'Pet Adopt', fromAddress: 'no-reply@pet-adopt.test' })
  const title = `Mailpit form ${Date.now()}`
  ok(await host().sendTemplatedEmail({ purpose: 'team-notification', to: 'team@example.test', values: { title }, details: [{ label: 'Q', value: 'A <b>' }] }), 'sent')
  let html = ''
  for (let i = 0; i < 20 && !html; i++) {
    const list = (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`subject:"New: ${title}"`)}`)).json()) as { messages: Array<{ ID: string }> }
    if (list.messages[0]) html = ((await (await fetch(`${mailpit}/api/v1/message/${list.messages[0].ID}`)).json()) as { HTML: string }).HTML
    else await new Promise((resolve) => setTimeout(resolve, 100))
  }
  ok(html.includes('A &lt;b&gt;') && html.includes(title), 'the notification arrived with the escaped details')
  // Only this check's own message: the inbox is the developer's too.
  await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`subject:"New: ${title}"`)}`, { method: 'DELETE' })

  await forms.deleteForm(formId)
  await removeAccount(user.id)
  await db.delete(t.emailTemplates)
  await db.delete(t.emailSettings)
})

await check('email images: a WebP upload is sent as a lossless PNG copy (classic Outlook cannot show WebP), kept in storage and removed with the upload', async () => {
  const { GET } = await import('../src/app/media/email/[name]/route')
  const ctx = await emailContext({})
  ok(emailImageSrc('/media/abc123.webp', ctx) === `${ctx.origin}/media/email/abc123.png`, 'a WebP image is linked as its PNG copy')
  ok(emailImageSrc('/media/abc123.jpg', ctx) === `${ctx.origin}/media/abc123.jpg` && emailImageSrc('/media/abc123.webp', { ...ctx, showPlaceholders: true }) === `${ctx.origin}/media/abc123.webp`, 'other formats, and the builder’s canvas, keep the original')

  const webp = await sharp({ create: { width: 24, height: 16, channels: 3, background: '#2a7' } }).webp({ lossless: true }).toBuffer()
  const media = await saveUpload({ data: webp, alt: 'A WebP logo' })
  const base = media.filename.replace(/\.webp$/, '')
  ok(media.filename.endsWith('.webp'), `stored as WebP: ${media.filename}`)
  const call = (name: string) => GET(new Request(`http://localhost:3000/media/email/${name}`), { params: Promise.resolve({ name }) })
  const response = await call(`${base}.png`)
  const body = Buffer.from(await response.arrayBuffer())
  ok(response.status === 200 && response.headers.get('content-type') === 'image/png' && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'a PNG comes back')
  const meta = await sharp(body).metadata()
  ok(meta.width === 24 && meta.height === 16, 'same size')
  const [a, b] = await Promise.all([sharp(webp).raw().toBuffer(), sharp(body).removeAlpha().raw().toBuffer()])
  ok(a.equals(b), 'the same pixels (lossless)')
  const storage = await getStorage()
  ok(await storage.exists(`${base}.email.png`), 'the copy is kept in storage')
  ok((await call(`${base}.png`)).status === 200, 'and served again from there')
  ok((await call('nothing-here.png')).status === 404 && (await call('../secret.png')).status === 404 && (await call(`${base}.webp`)).status === 404, 'unknown, unsafe and non-PNG names are not found')
  const jpeg = await saveUpload({ data: await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).jpeg().toBuffer(), alt: 'A JPEG' })
  ok((await call(jpeg.filename.replace(/\.jpg$/, '.png'))).status === 404, 'only WebP uploads have an email copy')

  await removeUpload(media.id)
  await removeUpload(jpeg.id)
  ok(!(await storage.exists(`${base}.email.png`)), 'removed with the upload')
})

// --- two-factor sign-in ----------------------------------------------------------------------
/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) from an otpauth:// URI, as an authenticator app works it out. */
function totpFrom(uri: string, offsetSteps = 0): string {
  const secret = new URL(uri).searchParams.get('secret') ?? ''
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const char of secret.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offsetSteps))
  const mac = createHmac('sha1', key).update(counter).digest()
  const offset = mac[mac.length - 1] & 0xf
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
/** The cookies a Better Auth answer set, as a Cookie header added to `base`. */
function withCookies(base: Headers, ...from: Headers[]): Headers {
  const jar = new Map<string, string>()
  for (const part of (base.get('cookie') ?? '').split('; ').filter(Boolean)) jar.set(part.split('=')[0], part)
  for (const headers of from) {
    for (const line of headers.getSetCookie()) {
      const pair = line.split(';')[0]
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
      if (value && !/max-age=0/i.test(line)) jar.set(name, pair)
      else jar.delete(name)
    }
  }
  const next = new Headers(base)
  next.set('cookie', [...jar.values()].join('; '))
  return next
}
async function authCode(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (e) {
    const code = (e as { body?: { code?: string } }).body?.code
    if (code) return code
    throw e
  }
  throw new Error('expected a Better Auth error')
}

await check('archived accounts: cannot sign in (also with two-factor), signed out, no reset links, read-only, email kept, restorable; only archived accounts can be deleted; nobody archives themselves', async () => {
  const email = 'archive@example.test'
  const password = 'archive-password-123'
  const { id } = await createUser({ email, name: 'Archie Ved', password, role: 'editor' })
  const owner = (await listUsers()).find((u) => u.role === 'admin' && !u.archivedAt)!
  const auth = await getAuth()
  const signIn = (pw = password) => auth.api.signInEmail({ body: { email, password: pw }, headers: ip(90), returnHeaders: true })

  const before = await signIn()
  const session = withCookies(ip(90), before.headers)
  ok((await auth.api.getSession({ headers: session }))?.user.id === id, 'signed in before archiving')
  await createResetLink(id)

  ok(/your own account/.test(await userError(archiveUser(owner.id, { by: owner.id }))), 'nobody archives themselves')
  ok(/Archive the account/.test(await userError(deleteUser(id))), 'an active account cannot be deleted')
  await archiveUser(id, { by: owner.id })
  ok((await listUsers()).find((u) => u.id === id)?.archivedAt instanceof Date, 'archived, with the time')
  ok(/already archived/.test(await userError(archiveUser(id, { by: owner.id }))), 'archiving twice is refused')

  ok((await db.select().from(t.sessions).where(eq(t.sessions.userId, id))).length === 0, 'signed out everywhere')
  ok(!(await auth.api.getSession({ headers: session })), 'the old session no longer works')
  ok((await db.select().from(t.verifications).where(eq(t.verifications.value, id))).every((r) => !r.identifier.startsWith('pwreset:')), 'pending reset links are cancelled')
  ok((await authCode(signIn())) === 'ACCOUNT_ARCHIVED', 'the right password is refused')
  ok((await authCode(signIn('wrong-password-123'))) === 'INVALID_EMAIL_OR_PASSWORD', 'a wrong password looks like any wrong password')
  ok(/archived/.test(await userError(createResetLink(id))), 'no reset links')
  ok(/archived/.test(await userError(updateUser(id, { name: 'New Name', role: 'admin' }, { canChangeRole: true }))), 'read-only while archived')
  ok(/archived/.test(await userError(resetPassword(id, { password: 'another-password-123' }))), 'no new password while archived')
  ok(/archived account has this email/.test((await fieldErrors(createUser({ email, name: 'Again', password, role: 'editor' }))).email ?? ''), 'its email cannot be reused; restore instead')

  // Restored: as it was, and it signs in again.
  ok(/not archived/.test(await userError(restoreUser(owner.id))), 'only archived accounts are restored')
  await restoreUser(id)
  ok(!(await listUsers()).find((u) => u.id === id)?.archivedAt, 'restored')
  ok((await signIn()).response.user.id === id, 'signs in again')

  // With two-factor on, the archive is refused before the code step (no code-step cookie either).
  const enabled = withCookies(ip(90), (await signIn()).headers)
  const setup = await auth.api.enableTwoFactor({ body: { password }, headers: enabled })
  await auth.api.verifyTOTP({ body: { code: totpFrom((setup as { totpURI: string }).totpURI) }, headers: enabled })
  ok('twoFactorRedirect' in (await signIn()).response, 'two-factor is on')
  await archiveUser(id, { by: owner.id })
  ok((await authCode(signIn())) === 'ACCOUNT_ARCHIVED', 'an archived account with two-factor is refused at the password')

  await deleteUser(id)
  ok(!(await listUsers()).some((u) => u.id === id), 'an archived account can be deleted')
})

await check('two-factor: setup needs the password and a code, secrets are stored encrypted, sign-in asks for a code, backup codes work once, trusted browsers, lockouts, required roles, admin reset', async () => {
  // Typed codes are tidied up; anything else is refused before Better Auth sees it.
  ok(normalizeTotpCode(' 123 456 ') === '123456' && normalizeTotpCode('12345') === null && normalizeTotpCode('12345a') === null, 'authenticator codes: 6 digits, spaces allowed')
  ok(normalizeBackupCode('K7M2P X9QRT') === 'k7m2p-x9qrt' && normalizeBackupCode('k7m2p-x9qr') === null && normalizeBackupCode('k7m2p-x9qr0') === null, 'backup codes: case and spacing ignored, look-alikes refused')

  const email = 'twofactor@example.test'
  const password = 'two-factor-password-1'
  const { id } = await createUser({ email, name: 'Tess Factor', password, role: 'editor' })
  const auth = await getAuth()
  const base = ip(80)
  const signIn = (headers: Headers = base) => auth.api.signInEmail({ body: { email, password }, headers, returnHeaders: true })

  const first = await signIn()
  ok(!('twoFactorRedirect' in first.response), 'no code is asked before two-factor is on')
  const session = withCookies(base, first.headers)

  ok((await authCode(auth.api.enableTwoFactor({ body: { password: 'wrong-password-123' }, headers: session }))) === 'INVALID_PASSWORD', 'setup needs the right password')
  const setup = await auth.api.enableTwoFactor({ body: { password, issuer: 'Check Site' }, headers: session })
  ok('totpURI' in setup && setup.totpURI.startsWith('otpauth://totp/') && setup.totpURI.includes('issuer=Check'), `an authenticator URI with the site's name: ${'totpURI' in setup ? setup.totpURI : ''}`)
  const uri = (setup as { totpURI: string }).totpURI
  const codes = (setup as { backupCodes: string[] }).backupCodes
  ok(codes.length === 10 && codes.every((code) => normalizeBackupCode(code) === code && [...code.replace('-', '')].every((c) => BACKUP_CODE_ALPHABET.includes(c))), `ten backup codes in our format: ${codes.join(' ')}`)

  const [row] = await db.select().from(t.twoFactors).where(eq(t.twoFactors.userId, id))
  const secret = new URL(uri).searchParams.get('secret') as string
  ok(row && row.verified === false, 'not on until a code is confirmed')
  ok(!row.secret.includes(secret) && !codes.some((code) => row.backupCodes.includes(code)), 'the secret and backup codes are stored encrypted')
  ok(!(await listUsers()).find((u) => u.id === id)?.twoFactorEnabled, 'the account is not marked yet')
  const halfway = await signIn()
  ok(!('twoFactorRedirect' in halfway.response), 'an unfinished setup does not lock the person out')

  ok((await authCode(auth.api.verifyTOTP({ body: { code: '000000' === totpFrom(uri) ? '111111' : '000000' }, headers: session }))) === 'INVALID_CODE', 'a wrong confirmation code is refused')
  await auth.api.verifyTOTP({ body: { code: totpFrom(uri) }, headers: session })
  ok((await listUsers()).find((u) => u.id === id)?.twoFactorEnabled === true, 'confirmed: two-factor is on')
  ok((await backupCodesLeft(id)) === 10, 'ten backup codes left')

  // A sign-in now stops after the password: no session, Better Auth's code-step cookie instead.
  const step = await signIn()
  ok('twoFactorRedirect' in step.response && step.response.twoFactorRedirect === true, 'the password alone does not sign in')
  ok(!step.headers.getSetCookie().some((line) => /session_token=[^;]+/.test(line) && !/max-age=0/i.test(line)), 'no session cookie after the password')
  const pending = withCookies(base, step.headers)
  ok((await authCode(auth.api.verifyTOTP({ body: { code: totpFrom(uri, 20) }, headers: pending }))) === 'INVALID_CODE', 'a code from ten minutes ahead is refused')
  const signedIn = await auth.api.verifyTOTP({ body: { code: totpFrom(uri) }, headers: pending, returnHeaders: true })
  ok(signedIn.response.user.id === id && signedIn.headers.getSetCookie().some((line) => /session_token=/.test(line)), 'the right code signs in')
  ok((await authCode(auth.api.verifyTOTP({ body: { code: totpFrom(uri) }, headers: pending }))) === 'INVALID_TWO_FACTOR_COOKIE', 'a code step works once')

  // Backup codes: each signs in once.
  const viaBackup = withCookies(base, (await signIn()).headers)
  await auth.api.verifyBackupCode({ body: { code: codes[0] }, headers: viaBackup })
  ok((await backupCodesLeft(id)) === 9, 'a used backup code is gone')
  const again = withCookies(base, (await signIn()).headers)
  ok((await authCode(auth.api.verifyBackupCode({ body: { code: codes[0] }, headers: again }))) === 'INVALID_BACKUP_CODE', 'a backup code works only once')

  // Five wrong codes end that sign-in (the 1 above counts too); then the account-wide lock.
  for (let i = 0; i < 4; i++) await authCode(auth.api.verifyTOTP({ body: { code: '000001' }, headers: again }))
  ok((await authCode(auth.api.verifyTOTP({ body: { code: totpFrom(uri) }, headers: again }))) === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE', 'five wrong codes end that sign-in, even before a right one')
  // That was 5 failures in a row for the account; 5 more make 10.
  const more = withCookies(base, (await signIn()).headers)
  for (let i = 0; i < 5; i++) await authCode(auth.api.verifyTOTP({ body: { code: '000001' }, headers: more }))
  const locked = withCookies(base, (await signIn()).headers)
  ok((await authCode(auth.api.verifyTOTP({ body: { code: totpFrom(uri) }, headers: locked }))) === 'ACCOUNT_TEMPORARILY_LOCKED', 'ten wrong codes in a row lock the code step for the account')
  await db.update(t.twoFactors).set({ lockedUntil: null, failedVerificationCount: 0 }).where(eq(t.twoFactors.userId, id))

  // "Trust this device": the next sign-in on that browser skips the code, until it is forgotten.
  const trusting = withCookies(base, (await signIn()).headers)
  const trusted = await auth.api.verifyTOTP({ body: { code: totpFrom(uri), trustDevice: true }, headers: trusting, returnHeaders: true })
  const browser = withCookies(base, trusted.headers)
  ok(browser.get('cookie')?.includes('trust_device'), 'a trusted-device cookie is set')
  const skip = await signIn(browser)
  ok(!('twoFactorRedirect' in skip.response), 'a trusted browser signs in with the password alone')
  await forgetTrustedDevices(id)
  ok('twoFactorRedirect' in (await signIn(browser)).response, 'forgotten trusted browsers are asked for a code again')
  ok('twoFactorRedirect' in (await signIn(ip(81))).response, 'another browser is always asked')

  // Required roles: saved per role, and someone in one who has not set it up must do so first.
  ok((await fieldErrors(saveTwoFactorRoles(['editor', 'superuser']))).roles, 'unknown roles are refused')
  ok((await fieldErrors(saveTwoFactorRoles('editor'))).roles, 'a list is required')
  const saved = await saveTwoFactorRoles(['editor', 'admin', 'editor'])
  ok(saved.after.join() === 'admin,editor', `stored once each, in role order: ${saved.after.join()}`)
  const editor = { id: 'x', email: 'x@example.test', name: 'X', role: 'editor' as const, signInMethod: 'password' }
  ok(await needsTwoFactorSetup({ ...editor, twoFactorEnabled: false }), 'an editor without two-factor must set it up')
  ok(!(await needsTwoFactorSetup({ ...editor, twoFactorEnabled: true })), 'an editor with two-factor is fine')
  ok(!(await needsTwoFactorSetup({ ...editor, role: 'developer', twoFactorEnabled: false })), 'roles not ticked are not asked')
  await saveTwoFactorRoles([])
  const [settingsRow] = await db.select({ roles: t.siteSettings.twoFactorRoles }).from(t.siteSettings)
  ok(Array.isArray(settingsRow.roles) && settingsRow.roles.length === 0, 'cleared')

  // Admin reset (lost phone and codes): off, secret and codes gone, trusted browsers forgotten.
  const trustingAgain = withCookies(base, (await signIn()).headers)
  const browser2 = withCookies(base, (await auth.api.verifyTOTP({ body: { code: totpFrom(uri), trustDevice: true }, headers: trustingAgain, returnHeaders: true })).headers)
  const reset = await resetTwoFactor(id)
  ok(reset.wasEnabled && !(await listUsers()).find((u) => u.id === id)?.twoFactorEnabled, 'reset turns it off')
  ok((await db.select().from(t.twoFactors).where(eq(t.twoFactors.userId, id))).length === 0, 'the secret and backup codes are deleted')
  const trustRows = await db.select().from(t.verifications).where(eq(t.verifications.value, id))
  ok(!trustRows.some((r) => r.identifier.startsWith('trust-device-')), 'trusted browsers are forgotten')
  ok(!('twoFactorRedirect' in (await signIn(browser2)).response), 'the password alone signs in again')
  ok(!(await resetTwoFactor(id)).wasEnabled, 'a second reset changes nothing')
  ok(/no longer exists/.test(await userError(resetTwoFactor('no-such-user'))), 'an unknown account is refused')

  await removeAccount(id)
})

// --- sign-in providers (OAuth 2 / OIDC) -------------------------------------------------------
/**
 * A tiny OpenID Connect provider for the checks: discovery, keys, authorize (answers at once for
 * whoever `as` names), token (an RS256 ID token carrying the nonce) and userinfo.
 */
async function mockOidc() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, string>), kid: 'k1', alg: 'RS256', use: 'sig' }
  const b64 = (value: object | Buffer) => (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))).toString('base64url')
  const codes = new Map<string, { sub: string; email: string; nonce?: string; clientId: string }>()
  const state = { as: { sub: 'idp-user-1', email: 'someone@idp.example' } }
  let issuer = ''
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer)
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      })
    }
    if (url.pathname === '/jwks') return json({ keys: [jwk] })
    if (url.pathname === '/authorize') {
      const code = randomBytes(16).toString('hex')
      codes.set(code, { ...state.as, nonce: url.searchParams.get('nonce') ?? undefined, clientId: url.searchParams.get('client_id') ?? '' })
      const back = new URL(url.searchParams.get('redirect_uri') ?? '')
      back.searchParams.set('code', code)
      back.searchParams.set('state', url.searchParams.get('state') ?? '')
      back.searchParams.set('iss', issuer)
      res.writeHead(302, { location: back.toString() })
      return res.end()
    }
    if (url.pathname === '/token') {
      let body = ''
      for await (const chunk of req) body += chunk
      const grant = codes.get(new URLSearchParams(body).get('code') ?? '')
      if (!grant) {
        res.writeHead(400, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: 'invalid_grant' }))
      }
      const now = Math.floor(Date.now() / 1000)
      const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })
      const claims = b64({ iss: issuer, sub: grant.sub, aud: grant.clientId, iat: now, exp: now + 300, nonce: grant.nonce, email: grant.email, email_verified: true, name: 'IdP Person' })
      const signature = signData('sha256', Buffer.from(`${head}.${claims}`), privateKey).toString('base64url')
      return json({ access_token: `at-${grant.sub}`, token_type: 'Bearer', expires_in: 300, id_token: `${head}.${claims}.${signature}` })
    }
    if (url.pathname === '/userinfo') return json({ sub: state.as.sub, email: state.as.email, name: 'IdP Person' })
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  issuer = `http://localhost:${port}`
  return { issuer, state, close: () => server.close() }
}

/**
 * Runs a provider round trip like a browser: the start (sign-in or connect), the provider's
 * authorize page, then Better Auth's callback route. Returns where the callback sent the browser
 * and the cookies it set.
 */
async function providerRoundTrip(start: { url: string; headers: Headers }, cookies: Headers) {
  const jar = withCookies(cookies, start.headers)
  const authorize = await fetch(start.url, { redirect: 'manual' })
  const callback = authorize.headers.get('location') ?? ''
  const auth = await getAuth()
  const response = await auth.handler(new Request(callback, { headers: jar }))
  return { location: response.headers.get('location') ?? '', headers: withCookies(jar, response.headers) }
}

await check('sign-in providers: https only, secret encrypted, never an account or a link by email, connect then sign in (counts as two-factor), one link per provider account, archived and disabled refused, delete disconnects, and the guard stays in front of a replaced fetch (refusing everything when it cannot)', async () => {
  const idp = await mockOidc()
  try {
    // Saving: endpoints are checked, the secret is only stored encrypted.
    const bad = await fieldErrors(saveAuthProvider(null, { name: 'Bad', kind: 'oidc', discoveryUrl: 'http://idp.example/.well-known/openid-configuration', clientId: 'x' }))
    ok(bad.discoveryUrl, 'plain http to a real host is refused')
    ok((await fieldErrors(saveAuthProvider(null, { name: 'Bad', kind: 'oidc', discoveryUrl: 'https://user:pw@idp.example/x', clientId: 'x' }))).discoveryUrl, 'credentials in the address are refused')
    // Addresses the server calls must be public, unless the switch says otherwise.
    const inside = { name: 'Inside', kind: 'oauth2', clientId: 'x', authorizationUrl: 'https://10.0.0.5/authorize', tokenUrl: 'https://10.0.0.5/token', userInfoUrl: 'https://[fd00::1]/me' }
    const insideErrors = await fieldErrors(saveAuthProvider(null, inside))
    ok(/private network/.test(insideErrors.tokenUrl ?? '') && /private network/.test(insideErrors.userInfoUrl ?? '') && !insideErrors.authorizationUrl, `private addresses are refused where the server calls them: ${JSON.stringify(insideErrors)}`)
    ok(/private network/.test((await fieldErrors(saveAuthProvider(null, { name: 'Meta', kind: 'oidc', clientId: 'x', discoveryUrl: 'https://169.254.169.254/.well-known/openid-configuration' }))).discoveryUrl ?? ''), 'a link-local discovery address is refused')
    ok((await endpointProblem('https://93.184.216.34/token')) === null && (await endpointProblem('https://no-such-host.invalid/token')) === null, 'a public address passes; a name that cannot be looked up is left for later')
    const realFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () => new Response(JSON.stringify({ issuer: 'https://93.184.216.34', token_endpoint: 'https://192.168.1.10/token' }), { status: 200 })) as typeof fetch
      ok(/discovery document names/.test((await discoveryProblem('https://93.184.216.34/.well-known/openid-configuration')) ?? ''), 'a discovery document naming a private address is refused')
      globalThis.fetch = (async () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.5/' } })) as typeof fetch
      ok(/redirects/.test((await discoveryProblem('https://93.184.216.34/.well-known/openid-configuration')) ?? ''), 'a discovery address that redirects is refused')
      globalThis.fetch = (async () => new Response(JSON.stringify({ issuer: 'https://93.184.216.34', token_endpoint: 'https://93.184.216.34/token', jwks_uri: '/keys' }), { status: 200 })) as typeof fetch
      ok((await discoveryProblem('https://93.184.216.34/.well-known/openid-configuration')) === null, 'a public discovery document passes')
      globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch
      ok((await discoveryProblem('https://93.184.216.34/x')) === null && /could not be read/.test((await discoveryProblem('https://93.184.216.34/x', { strict: true })) ?? ''), 'an unreadable document can be saved, but the provider is not used')
    } finally {
      globalThis.fetch = realFetch
    }
    process.env.AUTH_PROVIDER_PRIVATE_ADDRESSES = '1'
    try {
      ok((await endpointProblem('https://10.0.0.5/token')) === null && (await discoveryProblem('https://10.0.0.5/x')) === null, 'AUTH_PROVIDER_PRIVATE_ADDRESSES=1 allows them')
    } finally {
      delete process.env.AUTH_PROVIDER_PRIVATE_ADDRESSES
    }
    // The rule that cannot be dodged: inside guarded(), a connection to a private address is
    // refused, whatever led there (an address written out, a name, a redirect).
    const reason = async (run: () => Promise<unknown>) => {
      try {
        await run()
        return 'no error'
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause
        return `${String(error)} ${String(cause)} ${String((cause as { cause?: unknown } | undefined)?.cause)}`
      }
    }
    const hop = createServer((req, res) => {
      if (req.url === '/doc') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end('{"fine":true}')
      }
      res.writeHead(302, { location: req.url === '/name' ? 'http://internal.localtest.invalid./x' : 'http://169.254.169.254/latest/meta-data/' })
      res.end()
    })
    await new Promise<void>((resolve) => hop.listen(0, '127.0.0.1', resolve))
    const hopUrl = `http://127.0.0.1:${(hop.address() as { port: number }).port}`
    try {
      ok(/private network/.test(await reason(() => guarded(() => fetch('https://10.0.0.5/token')))), 'guarded: a private address is refused')
      ok(/private network/.test(await reason(() => guarded(() => fetch('http://[fd00::1]/token')))), 'guarded: a private IPv6 address is refused')
      ok(/private network/.test(await reason(() => guarded(() => fetch(`${hopUrl}/redirect`)))), 'guarded: a redirect to a private address is refused')
      const viaGuard = await guarded(() => fetch(`${hopUrl}/doc`))
      ok(viaGuard.ok && ((await viaGuard.json()) as { fine?: boolean }).fine === true, 'guarded: this machine still answers in development, and the response reads as usual')
      const viaRequest = await guarded(() => fetch(new Request(`${hopUrl}/doc`, { headers: { accept: 'application/json' } })))
      ok(viaRequest.ok, 'guarded: a Request object works too')
      ok((await fetch(`${hopUrl}/doc`)).ok, 'outside guarded(), fetch is untouched')
      // globalThis.fetch replaced after the guard was installed, by a fetch that never calls it (a
      // polyfill, undici's install(), Next.js's own fetch put back after a reload): the guard goes
      // back in front on the next guarded() call, and the replacement still serves everything else.
      // The only place in this script that replaces globalThis.fetch while calling guarded(): the
      // guard reports each kind of replacement once per process.
      {
        const before = globalThis.fetch
        const warnings: string[] = []
        const errors: string[] = []
        const { warn, error } = console
        console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
        console.error = (...args: unknown[]) => void errors.push(args.map(String).join(' '))
        const seen: string[] = []
        const replacement = (async (input: RequestInfo | URL) => {
          seen.push(input instanceof Request ? input.url : String(input))
          return new Response('from the replacement')
        }) as typeof fetch
        try {
          globalThis.fetch = replacement
          ok(/private network/.test(await reason(() => guarded(() => fetch('https://10.0.0.5/token')))), 'guarded: a private address is still refused after globalThis.fetch was replaced')
          ok(/private network/.test(await reason(() => guarded(() => fetch(`${hopUrl}/redirect`)))), 'guarded: a redirect to a private address is still refused after the replacement')
          ok(!seen.length && globalThis.fetch !== replacement, `guarded: back in front of the replacement, which saw no guarded request (${seen.join(', ')})`)
          ok((await (await fetch('https://example.invalid/outside')).text()) === 'from the replacement' && seen.length === 1, 'outside guarded(), the replacement still answers')
          ok(warnings.length === 1 && /replaced/.test(warnings[0]), `the replacement is reported once (${warnings.length})`)
          globalThis.fetch = replacement
          ok(/private network/.test(await reason(() => guarded(() => fetch('http://[fd00::1]/token')))) && warnings.length === 1, 'guarded: refused again after a second replacement, reported only once')
          // Next.js's own patched fetch is a routine replacement: put back without a report.
          const nextLike = Object.assign((async (input: RequestInfo | URL, init?: RequestInit) => replacement(input, init)) as typeof fetch, { __nextPatched: true })
          globalThis.fetch = nextLike
          ok(/private network/.test(await reason(() => guarded(() => fetch('https://10.0.0.5/token')))) && globalThis.fetch !== nextLike && warnings.length === 1, 'guarded: back in front of a Next.js-patched fetch, silently')
          // A globalThis.fetch that cannot be written (here a getter that ignores assignment): nothing runs.
          let ran = false
          Object.defineProperty(globalThis, 'fetch', { configurable: true, enumerable: true, get: () => replacement, set: () => {} })
          ok(/cannot be written/.test(await reason(async () => guarded(() => (ran = true)))) && !ran, 'guarded: refuses to run anything when globalThis.fetch cannot be written')
          ok(/cannot be written/.test(await reason(async () => guarded(() => fetch('https://10.0.0.5/token')))) && seen.length === 1, 'guarded: a provider request is refused then, before it reaches any fetch')
          ok(errors.length === 1 && /cannot be written/.test(errors[0]), `the refusal is reported once (${errors.length})`)
          Object.defineProperty(globalThis, 'fetch', { configurable: true, enumerable: true, writable: true, value: before })
          ok(/private network/.test(await reason(() => guarded(() => fetch('https://10.0.0.5/token')))) && globalThis.fetch === before, 'guarded: works again once globalThis.fetch can be written (the restored guard is reused)')
        } finally {
          console.warn = warn
          console.error = error
          Object.defineProperty(globalThis, 'fetch', { configurable: true, enumerable: true, writable: true, value: before })
        }
      }
      process.env.AUTH_PROVIDER_PRIVATE_ADDRESSES = '1'
      try {
        ok(!/private network/.test(await reason(() => guarded(() => fetch('http://10.255.255.1:8099/x', { signal: AbortSignal.timeout(300) })))), 'guarded: the switch lets private addresses through')
      } finally {
        delete process.env.AUTH_PROVIDER_PRIVATE_ADDRESSES
      }
    } finally {
      hop.close()
    }
    const mode = process.env.NODE_ENV
    try {
      ;(process.env as Record<string, string>).NODE_ENV = 'production'
      ok(/private network/.test((await endpointProblem('https://127.0.0.1/token')) ?? ''), 'this machine counts as private in production')
      ok(/private network/.test(await reason(() => guarded(() => fetch('http://127.0.0.1:8099/x')))), 'guarded: this machine is refused in production')
      // A NAME that resolves to a private address: refused by the lookup, not by reading the name.
      ok(/private network/.test(await reason(() => guarded(() => fetch('http://localhost:8099/x')))), 'guarded: a name that resolves to a private address is refused')
    } finally {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = mode
    }
    const manual = await fieldErrors(saveAuthProvider(null, { name: 'Manual', kind: 'oauth2', clientId: 'x' }))
    ok(manual.authorizationUrl && manual.tokenUrl && manual.userInfoUrl, 'OAuth 2 needs its three endpoints')
    const versionBefore = await providersVersion()
    const { provider } = await saveAuthProvider(null, {
      name: 'Mock IdP',
      kind: 'oidc',
      discoveryUrl: `${idp.issuer}/.well-known/openid-configuration`,
      clientId: 'pet-adopt',
      clientSecret: 'mock-client-secret',
      enabled: true,
    })
    ok(provider.slug === 'mock-idp' && provider.secretSet && provider.scopes === 'openid email profile', `saved: ${provider.slug} ${provider.scopes}`)
    ok(provider.redirectUri.endsWith('/api/auth/callback/mock-idp'), `the address to register: ${provider.redirectUri}`)
    const [stored] = await db.select().from(t.authProviders).where(eq(t.authProviders.id, provider.id))
    ok(stored.clientSecretEncrypted && !stored.clientSecretEncrypted.includes('mock-client-secret'), 'the client secret is stored encrypted')
    ok(!('clientSecretEncrypted' in provider), 'the view never carries the secret')
    ok((await providersVersion()) !== versionBefore, 'saving changes the version other servers watch')
    const { provider: second } = await saveAuthProvider(null, { name: 'Mock IdP', kind: 'oidc', discoveryUrl: `${idp.issuer}/x`, clientId: 'y' })
    ok(second.slug === 'mock-idp-2' && !second.enabled, 'names may repeat: the address gets a number; new providers start off')
    await deleteAuthProvider(second.id)
    forgetAuth()

    const auth = await getAuth()
    const base = ip(95)
    const start = async (headers: Headers) => {
      const r = await auth.api.signInSocial({ body: { provider: 'mock-idp', callbackURL: '/admin', errorCallbackURL: '/admin/login', disableRedirect: true }, headers, returnHeaders: true })
      return { url: (r.response as { url: string }).url, headers: r.headers }
    }

    // A provider account whose email matches an account here is NOT linked by that, and an unknown
    // one creates nothing.
    const owner = (await listUsers()).find((u) => u.role === 'admin' && !u.archivedAt)!
    idp.state.as = { sub: 'idp-owner', email: owner.email }
    const byEmail = await providerRoundTrip(await start(base), base)
    ok(byEmail.location.startsWith('/admin/login?error='), `a matching email is not enough: ${byEmail.location}`)
    ok(!byEmail.headers.get('cookie')?.includes('session_token'), 'and no session')
    idp.state.as = { sub: 'idp-stranger', email: 'stranger@idp.example' }
    const usersBefore = (await listUsers()).length
    const stranger = await providerRoundTrip(await start(base), base)
    ok(stranger.location.startsWith('/admin/login?error=') && (await listUsers()).length === usersBefore, `a stranger gets no account: ${stranger.location}`)

    // Connecting while signed in (their provider email may differ), then signing in with it.
    const email = 'provider@example.test'
    const password = 'provider-password-123'
    const { id } = await createUser({ email, name: 'Pro Vider', password, role: 'editor' })
    const signed = await auth.api.signInEmail({ body: { email, password }, headers: base, returnHeaders: true })
    const session = withCookies(base, signed.headers)
    idp.state.as = { sub: 'idp-pro', email: 'pro.vider@idp.example' }
    const link = await auth.api.linkSocialAccount({ body: { provider: 'mock-idp', callbackURL: '/admin/account?connected=mock-idp', errorCallbackURL: '/admin/account', disableRedirect: true }, headers: session, returnHeaders: true })
    const linked = await providerRoundTrip({ url: (link.response as { url: string }).url, headers: link.headers }, session)
    ok(linked.location === '/admin/account?connected=mock-idp', `connected: ${linked.location}`)
    const links = await db.select().from(t.accounts).where(eq(t.accounts.userId, id))
    const providerLink = links.find((row) => row.providerId === 'mock-idp')
    ok(providerLink?.accountId === 'idp-pro', 'stored as a link to that provider account')
    ok(!providerLink?.accessToken || !providerLink.accessToken.includes('at-idp-pro'), 'provider tokens are stored encrypted')
    ok((await listAuthProviders()).find((p) => p.slug === 'mock-idp')?.connected === 1, 'the admin list counts it')

    const viaProvider = await providerRoundTrip(await start(base), base)
    ok(viaProvider.location === '/admin', `signed in through the provider: ${viaProvider.location}`)
    const providerSession = await auth.api.getSession({ headers: viaProvider.headers })
    ok(providerSession?.user.id === id, 'as the connected account')
    ok((providerSession?.session as { signInMethod?: string }).signInMethod === 'provider:mock-idp', 'the session records how it signed in')
    ok((await db.select().from(t.sessions).where(eq(t.sessions.userId, id))).some((row) => row.signInMethod === 'password'), 'password sessions are marked too')
    await saveTwoFactorRoles(['editor'])
    const asUser = { id, email, name: 'Pro Vider', role: 'editor' as const, twoFactorEnabled: false }
    ok(!(await needsTwoFactorSetup({ ...asUser, signInMethod: 'provider:mock-idp' })), 'a provider sign-in counts as two-factor')
    ok(await needsTwoFactorSetup({ ...asUser, signInMethod: 'password' }), 'a password sign-in still has to set it up')
    // Changing the password replaces the session; it must still count as a provider sign-in.
    const changed = await auth.api.changePassword({
      body: { currentPassword: password, newPassword: 'provider-password-456', revokeOtherSessions: true },
      headers: viaProvider.headers,
      returnHeaders: true,
    })
    const replaced = await auth.api.getSession({ headers: withCookies(viaProvider.headers, changed.headers) })
    ok((replaced?.session as { signInMethod?: string } | undefined)?.signInMethod === 'provider:mock-idp', 'a replaced session keeps how it signed in')
    await saveTwoFactorRoles([])
    const logged = await db.select().from(t.activityLog).where(eq(t.activityLog.actorId, id))
    ok(logged.some((row) => row.action === 'account.provider-connect' && row.summary.includes('Mock IdP')), 'connecting is logged')
    ok(logged.some((row) => row.action === 'auth.sign-in' && row.summary === 'Signed in with Mock IdP'), 'the provider sign-in is logged')

    // That provider account belongs to one account here.
    const other = await createUser({ email: 'other@example.test', name: 'Oth Er', password, role: 'editor' })
    const otherSession = withCookies(base, (await auth.api.signInEmail({ body: { email: 'other@example.test', password }, headers: base, returnHeaders: true })).headers)
    const steal = await auth.api.linkSocialAccount({ body: { provider: 'mock-idp', callbackURL: '/admin/account', errorCallbackURL: '/admin/account', disableRedirect: true }, headers: otherSession, returnHeaders: true })
    const stolen = await providerRoundTrip({ url: (steal.response as { url: string }).url, headers: steal.headers }, otherSession)
    ok(stolen.location.includes('error=account_already_linked_to_different_user'), `someone else's provider account cannot be connected: ${stolen.location}`)

    // Archived accounts and disabled providers are refused.
    await archiveUser(id, { by: owner.id })
    const archived = await providerRoundTrip(await start(base), base)
    ok(archived.location.includes(`error=${'ACCOUNT_ARCHIVED'}`), `an archived account is refused: ${archived.location}`)
    await restoreUser(id)
    await saveAuthProvider(provider.id, { enabled: false })
    forgetAuth()
    const off = await getAuth()
    ok(
      (await authCode(off.api.signInSocial({ body: { provider: 'mock-idp', callbackURL: '/admin', disableRedirect: true }, headers: base }))) !== '',
      'a disabled provider cannot be used',
    )
    await saveAuthProvider(provider.id, { enabled: true })
    forgetAuth()

    // Disconnecting ends it; deleting the provider removes every connection.
    await disconnectProvider(id, 'mock-idp')
    const after = await providerRoundTrip(await start(base), base)
    ok(after.location.startsWith('/admin/login?error='), 'disconnected: no longer signs in')
    await db.insert(t.accounts).values({ id: 'acct-check', accountId: 'idp-x', providerId: 'mock-idp', userId: other.id, createdAt: new Date(), updatedAt: new Date() })
    const removed = await deleteAuthProvider(provider.id)
    forgetAuth()
    ok(removed.disconnected === 1 && (await db.select().from(t.accounts).where(eq(t.accounts.providerId, 'mock-idp'))).length === 0, 'deleting a provider disconnects everyone')
    ok(!(await db.select().from(t.accounts).where(eq(t.accounts.userId, id))).every((row) => row.providerId !== 'credential'), 'passwords stay')

    await removeAccount(id)
    await removeAccount(other.id)
  } finally {
    idp.close()
  }
})

await check('invites: an account without a password, emailed (or the link to copy), a resend cancels the old link, accepted once, then signs in; expiry, archive and an admin password cancel it; the Invitation email needs {{inviteLink}}', async () => {
  const email = 'invited@example.test'
  const { id } = await createUser({ email, name: 'In Vited', role: 'editor', invite: true })
  const listed = (await listUsers()).find((u) => u.id === id)!
  ok(listed.invited && !listed.inviteActive, 'invited, with no link yet')
  ok((await db.select().from(t.accounts).where(eq(t.accounts.userId, id))).length === 0, 'no password at all')
  const auth = await getAuth()
  ok((await authCode(auth.api.signInEmail({ body: { email, password: 'any-password-12345' }, headers: ip(97) }))) !== '', 'cannot sign in before accepting')

  // Emailed through the site's sender (a stand-in here), or the link to copy without one.
  const sent: EmailMessage[] = []
  const first = await sendInvite(id, 'Ad Min', { send: async (message) => void sent.push(message) })
  ok(first.sent && sent.length === 1 && sent[0].to === email, 'emailed to them')
  ok(sent[0].subject.includes('invited') && (sent[0].html ?? '').includes(first.url.replace(/&/g, '&amp;')) && sent[0].text.includes(first.url), 'the email carries the link')
  ok(sent[0].text.includes('Ad Min') && sent[0].text.includes('Editor') && sent[0].text.includes('7 days'), 'and who invited them, their role and how long it works')
  ok(first.url.startsWith(`${process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000'}/admin/invite?token=`), `a link on this site: ${first.url}`)
  const tokenOf = (url: string) => new URL(url).searchParams.get('token')!
  ok((await isInviteTokenValid(tokenOf(first.url)))?.name === 'In Vited', 'the link works')
  const unsent = await sendInvite(id, 'Ad Min', null)
  ok(!unsent.sent && unsent.problem && unsent.url !== first.url, 'without email: not sent, a link to copy')
  ok(!(await isInviteTokenValid(tokenOf(first.url))), 'a new invite cancels the older link')
  const failing = await sendInvite(id, 'Ad Min', { send: async () => { throw new Error('smtp down') } })
  ok(!failing.sent && /could not be sent/.test(failing.problem ?? ''), 'a failed send still gives the link')
  const stored = await db.select().from(t.verifications).where(eq(t.verifications.value, id))
  ok(stored.length === 1 && stored[0].identifier.startsWith('invite:') && !stored[0].identifier.includes(tokenOf(failing.url)), 'one pending invite, stored as a hash')
  ok((await listUsers()).find((u) => u.id === id)?.inviteActive, 'the list shows it pending')

  // Accepting: checks the password, works once, then they sign in.
  ok((await fieldErrors(acceptInvite({ token: tokenOf(failing.url), password: 'short' }))).password, 'the password rules apply')
  ok(/expired or was already used/.test(await userError(acceptInvite({ token: 'x'.repeat(43), password: 'invited-password-1' }))), 'an unknown token is refused')
  await acceptInvite({ token: tokenOf(failing.url), password: 'invited-password-1' })
  ok(/expired or was already used/.test(await userError(acceptInvite({ token: tokenOf(failing.url), password: 'another-password-1' }))), 'a link works once')
  ok((await auth.api.signInEmail({ body: { email, password: 'invited-password-1' }, headers: ip(97) })).user.id === id, 'they sign in with their password')
  const after = (await listUsers()).find((u) => u.id === id)!
  ok(!after.invited && !after.inviteActive, 'no longer invited')
  ok(/already have a password/.test(await userError(sendInvite(id, 'Ad Min', null))), 'no invites once they have a password')

  // Expired links, archiving and an admin's password cancel or end an invite.
  const second = await createUser({ email: 'invited2@example.test', name: 'Sec Ond', role: 'editor', invite: true })
  const late = await sendInvite(second.id, 'Ad Min', null)
  await db.update(t.verifications).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(t.verifications.value, second.id))
  ok(!(await isInviteTokenValid(tokenOf(late.url))) && !(await listUsers()).find((u) => u.id === second.id)?.inviteActive, 'an expired invite no longer works')
  const again = await sendInvite(second.id, 'Ad Min', null)
  const owner = (await listUsers()).find((u) => u.role === 'admin' && !u.archivedAt)!
  await archiveUser(second.id, { by: owner.id })
  ok(!(await isInviteTokenValid(tokenOf(again.url))), 'archiving cancels the invite')
  ok(/archived/.test(await userError(sendInvite(second.id, 'Ad Min', null))), 'and no new one while archived')
  await restoreUser(second.id)
  const third = await sendInvite(second.id, 'Ad Min', null)
  await resetPassword(second.id, { password: 'admin-set-password-1' })
  ok(!(await isInviteTokenValid(tokenOf(third.url))) && !(await listUsers()).find((u) => u.id === second.id)?.invited, 'an admin setting a password cancels the invite')

  // The Invitation email: a system email that must carry {{inviteLink}}; other emails cannot use it.
  const noLink = validateTemplate({ root: { props: { subject: 'Hi' } }, content: [{ type: 'Text', props: { text: 'No link here' } }] }, 'invite')
  ok(!noLink.ok && noLink.errors.some((e) => /inviteLink/.test(e)), 'an invitation must contain {{inviteLink}}')
  ok(validateTemplate(DEFAULT_TEMPLATES.invite, 'invite').ok, 'the built-in invitation is valid')
  const misuse = validateTemplate({ root: { props: { subject: 'Hi' } }, content: [{ type: 'Button', props: { label: 'Go', url: '{{inviteLink}}' } }] }, 'test')
  ok(!misuse.ok, 'other emails cannot link to {{inviteLink}}')
  ok((await fieldErrors(createEmailTemplate({ name: 'My invite', purpose: 'invite' }, owner.id))).purpose, 'no library templates for the invitation: it is edited in place')

  await removeAccount(id)
  await removeAccount(second.id)
})

await check('profile pictures: checked like uploads, cropped as the browser shows the photo, kept as a 256 px square without metadata, old files removed; a provider picture is used only when there is none, fetched carefully', async () => {
  const { id } = await createUser({ email: 'avatar@example.test', name: 'Ava Tar', password: 'avatar-password-12', role: 'editor' })
  const storage = await getStorage()
  const imageOf = async () => (await listUsers()).find((u) => u.id === id)!.image
  const fileOf = (url: string | null) => (url ?? '').replace('/media/', '')

  // A 40 x 30 photo: crops must be whole pixels, a square inside the picture, at least 16 px.
  const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#09f' } }).png().toBuffer()
  for (const crop of [{ x: 20, y: 0, size: 30 }, { x: 0, y: 0, size: 31 }, { x: -1, y: 0, size: 20 }, { x: 0.5, y: 0, size: 20 }, { x: 0, y: 0, size: 8 }, null]) {
    ok((await fieldErrors(saveAvatar(id, photo, crop))).crop, `refused crop ${JSON.stringify(crop)}`)
  }
  ok((await fieldErrors(saveAvatar(id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { x: 0, y: 0, size: 16 }))).file, 'SVG is refused')
  ok((await fieldErrors(saveAvatar(id, Buffer.from('not a picture'), { x: 0, y: 0, size: 16 }))).file, 'junk is refused')

  const first = await saveAvatar(id, photo, { x: 5, y: 0, size: 30 })
  ok(/^\/media\/avatar-[a-f0-9]{32}\.webp$/.test(first) && (await imageOf()) === first, `stored and set: ${first}`)
  const stored = await storage.get(fileOf(first))
  const meta = await sharp(stored!.body).metadata()
  ok(meta.format === 'webp' && meta.width === AVATAR_SIZE && meta.height === AVATAR_SIZE && !meta.exif, 'a 256 px WebP square with no metadata')

  // A phone photo stored sideways (EXIF orientation 6): 40 x 20 in the file, 20 x 40 upright. The
  // crop is chosen on the upright picture, as the browser shows it.
  const sideways = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#f60' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const second = await saveAvatar(id, sideways, { x: 0, y: 15, size: 20 })
  ok((await imageOf()) === second && !(await storage.exists(fileOf(first))), 'replacing deletes the old file')

  ok(await removeAvatar(id), 'removed')
  ok((await imageOf()) === null && !(await storage.exists(fileOf(second))), 'back to initials, file deleted')
  ok(!(await removeAvatar(id)), 'nothing to remove twice')

  // A provider picture: only for someone without one, centre-cropped, never from a private address.
  ok(pictureFromIdToken(`x.${Buffer.from(JSON.stringify({ picture: 'https://img.example/p.png' })).toString('base64url')}.y`) === 'https://img.example/p.png', 'read from the ID token')
  ok(pictureFromIdToken('not-a-token') === null && pictureFromIdToken(null) === null, 'no token, no picture')
  ok(await adoptProviderPicture(id, 'https://img.example/p.png', async () => photo), 'used when there is none')
  const adopted = await imageOf()
  ok(adopted && (await sharp((await storage.get(fileOf(adopted)))!.body).metadata()).width === AVATAR_SIZE, 'stored the same way')
  ok(!(await adoptProviderPicture(id, 'https://img.example/q.png', async () => photo)) && (await imageOf()) === adopted, 'a picture someone has is kept')
  await removeAvatar(id)
  ok(!(await adoptProviderPicture(id, 'https://img.example/p.png', async () => Buffer.from('junk'))) && (await imageOf()) === null, 'an unreadable picture is not used')
  ok(!(await adoptProviderPicture(id, 'http://img.example/p.png')) && !(await adoptProviderPicture(id, 'https://127.0.0.1/p.png')) && !(await adoptProviderPicture(id, 'https://localhost/p.png')), 'only https, never a private or local address')
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::', '198.18.0.1', '192.0.0.8', '64:ff9b::a00:1', '2002:7f00:1::', 'fec0::1', '::10.0.0.1', 'not-an-address']) {
    ok(isPrivateAddress(address), `${address} is private`)
  }
  ok(!isPrivateAddress('93.184.216.34') && !isPrivateAddress('2606:4700::1111'), 'public addresses are fine')

  // Deleting the account deletes its picture.
  const last = await saveAvatar(id, photo, { x: 0, y: 0, size: 30 })
  await removeAccount(id)
  ok(!(await storage.exists(fileOf(last))), 'the picture goes with the account')
})

await check('recovering an account cancels the links made before it: an email change on a new password, reset link or two-factor reset; a reset link on an admin\'s email change', async () => {
  const email = 'recover@example.test'
  const password = 'recover-password-123'
  const { id } = await createUser({ email, name: 'Rae Cover', password, role: 'editor' })
  const inbox: EmailMessage[] = []
  const sender = { send: async (message: EmailMessage) => void inbox.push(message) }
  const tokenOf = (url: string) => new URL(url).searchParams.get('token')!
  // Someone who had the session and the password asks for the email to be changed to theirs.
  const ask = async (to: string) => {
    await requestEmailChange(id, { email: to, password }, sender)
    const token = /token=([A-Za-z0-9_-]{43})/.exec(inbox[inbox.length - 2].text)?.[1] ?? ''
    ok(Boolean(await emailChangeFor(token)), `${to}: the link works before the recovery`)
    return token
  }
  const gone = async (token: string, why: string) => {
    ok(!(await emailChangeFor(token)) && !(await pendingEmailChange(id)) && /expired/.test(await userError(confirmEmailChange(token))), why)
  }

  let token = await ask('thief.one@example.test')
  let earlier = tokenOf((await createResetLink(id)).url)
  await resetPassword(id, { password })
  await gone(token, 'a new password from an admin cancels it')
  ok(!(await isResetTokenValid(earlier)), 'and a reset link made before it')

  token = await ask('thief.two@example.test')
  await resetPasswordWithToken({ token: tokenOf((await createResetLink(id)).url), password })
  await gone(token, 'a reset link cancels it')

  token = await ask('thief.three@example.test')
  await resetTwoFactor(id)
  await gone(token, 'a two-factor reset cancels it')

  token = await ask('thief.four@example.test')
  earlier = tokenOf((await createResetLink(id)).url)
  await forgetEmailChange(id)
  await gone(token, 'changing the own password cancels it')
  ok(!(await isResetTokenValid(earlier)), 'and a reset link made before it')
  ok((await listUsers()).find((u) => u.id === id)?.email === email, 'the address never changed')

  // A reset link sent to the old address does not outlive an admin's change of the address.
  const old = tokenOf((await createResetLink(id)).url)
  ok(await isResetTokenValid(old), 'valid before the change')
  await updateUser(id, { name: 'Rae Cover', email: 'recover.new@example.test' }, { canChangeRole: true })
  ok(!(await isResetTokenValid(old)), 'cancelled with the old address')
  // An invite waiting when a reset link sets the password can no longer set it again.
  const invited = await createUser({ email: 'late-invite@example.test', name: 'Late Invite', role: 'editor', invite: true })
  const { db, t } = await getDatabase()
  const invites = async () => (await db.select().from(t.verifications)).filter((row) => row.identifier.startsWith('invite:') && row.value === invited.id).length
  await createInvite(invited.id)
  ok((await invites()) === 1, 'an invite waits')
  await resetPasswordWithToken({ token: tokenOf((await createResetLink(invited.id)).url), password })
  ok((await invites()) === 0, 'a reset link cancels the invite')
})

await check('layouts are checked against each block\'s fields: wrong kinds of value and made-up choices are removed, on save and when drawn; the built-in layouts pass untouched', async () => {
  const blocks = { components: { ...pageBlocks.components, ...petPageBlocks.components } } as unknown as Parameters<typeof sanitizeLayout>[1]
  for (const [name, layout] of [['home', DEFAULT_HOME_DATA], ['pets', DEFAULT_PETS_DATA], ['pet page', DEFAULT_PET_PAGE_DATA]] as const) {
    ok(isEqual(sanitizeLayout(layout, blocks), layout), `the default ${name} layout is unchanged`)
  }
  const hostile = {
    root: { props: {} },
    zones: {},
    content: [
      { type: 'TextSection', props: { id: 't1', heading: { evil: true }, body: true, align: 'center fixed inset-0 z-50', background: 'tint', spacing: { x: 1 }, extra: { nested: true }, note: 'kept' } },
      { type: 'ImageGallery', props: { id: 'g1', heading: 'Photos', columns: '4 fixed', items: [{ image: { id: 7, url: { no: 1 }, alt: 'A cat' }, caption: { no: 1 } }, 'junk', { image: 'nope', caption: 'Fine' }] } },
      { type: 'Spacer', props: { id: 's1', size: 'md' } },
      { type: 'NoSuchBlock', props: { id: 'u1', anything: { goes: true } } },
    ],
  }
  const page = await savePageDetails(null, { title: 'Hostile', slug: 'hostile-layout' })
  await saveDraft(page.id, hostile)
  const { db, t } = await getDatabase()
  const [row] = await db.select({ draft: t.pages.puckDraft }).from(t.pages).where(eq(t.pages.id, page.id))
  const saved = (row.draft as typeof hostile).content
  const text = saved[0].props as Record<string, unknown>
  ok(!('heading' in text) && !('body' in text) && !('align' in text) && !('spacing' in text) && !('extra' in text), `wrong values are removed: ${JSON.stringify(text)}`)
  ok(text.background === 'tint' && text.note === 'kept' && text.id === 't1', 'good values stay')
  const gallery = saved[1].props as { columns?: unknown; items: Array<{ image?: unknown; caption?: unknown }> }
  const firstImage = (gallery.items[0]?.image ?? {}) as Record<string, unknown>
  ok(!('columns' in gallery) && gallery.items.length === 2, 'a made-up choice is removed; a row that is not an object is dropped')
  ok(firstImage.id === 7 && firstImage.alt === 'A cat' && !('url' in firstImage) && !('caption' in gallery.items[0]), `inside a row too: ${JSON.stringify(gallery.items[0])}`)
  ok(gallery.items[1].caption === 'Fine' && gallery.items[1].image === 'nope', 'a plain value in a picker is kept as it is')
  ok(isEqual(saved[2], hostile.content[2]) && isEqual(saved[3], hostile.content[3]), 'a correct block and an unknown block are untouched')
  ok(isEqual(sanitizeLayout(row.draft as Parameters<typeof sanitizeLayout>[0], blocks), row.draft), 'checking twice changes nothing more')
  ok(classToken('center fixed inset-0') === 'default' && classToken('lg') === 'lg' && classToken(4) === '4' && classToken({}) === 'default' && classToken('a"b', 'none') === 'none', 'class names take one safe word')
  await archivePage(page.id)
  await deletePage(page.id)
})

// --- blocks: rich text options, blocks inside blocks, catalogue filters ---------------------

await check('rich text in blocks: exactly the agreed options are rich text; old plain text is kept to the letter and drawn as before; a document is rebuilt from the allowed parts; a bad one is left out when drawn and refuses the save, naming the block; other kinds of value are removed; in list rows and zones too', async () => {
  type AnyLayout = Parameters<typeof sanitizeLayout>[0]
  type AnyFields = Record<string, { type?: string; richText?: boolean; maxChars?: number; arrayFields?: AnyFields; objectFields?: AnyFields }>
  type AnyBlock = { fields?: AnyFields; defaultProps?: Record<string, unknown>; render: (props: Record<string, unknown>) => Parameters<typeof renderToStaticMarkup>[0] }
  const blocks = { components: { ...pageBlocks.components, ...petPageBlocks.components } } as unknown as Parameters<typeof sanitizeLayout>[1]
  const pageSet = pageBlocks.components as unknown as Record<string, AnyBlock>
  const petSet = petPageBlocks.components as unknown as Record<string, AnyBlock>
  const layoutOf = (...content: unknown[]) => ({ root: { props: {} }, zones: {}, content }) as unknown as AnyLayout

  // Which options are rich text. The exact list, so a missed conversion and an accidental one both show.
  const richOptions = (set: Record<string, AnyBlock>) => {
    const out: string[] = []
    const walk = (fields: AnyFields | undefined, at: string) => {
      for (const [key, field] of Object.entries(fields ?? {})) {
        if (field.richText) out.push(`${at}.${key}${field.maxChars === BLOCK_RICH_TEXT_MAX_CHARS ? '' : `:${field.maxChars}`}`)
        walk(field.arrayFields, `${at}.${key}[]`)
        walk(field.objectFields, `${at}.${key}{}`)
      }
    }
    for (const [name, block] of Object.entries(set)) walk(block.fields, name)
    return out.sort()
  }
  const everywhere = ['Callout.body:2000', 'RichText.body', 'TextSection.body', 'Faq.items[].answer', 'AdoptionSteps.intro', 'AdoptionSteps.items[].text', 'CallToAction.text', 'CostTable.intro', 'CostTable.note']
  const pagesOnly = ['ImageText.body', 'Features.intro', 'Features.items[].text', 'Team.intro', 'WaysToHelp.intro', 'WaysToHelp.items[].text', 'PetCatalog.intro']
  ok(isEqual(richOptions(pageSet), [...everywhere, ...pagesOnly].sort()), `the page blocks' rich-text options are the agreed ones: ${richOptions(pageSet).join(' ')}`)
  ok(isEqual(richOptions(petSet), [...everywhere].sort()), `and the Pet page template's: ${richOptions(petSet).join(' ')}`)
  ok(pageSet.Hero.fields?.subheading?.type === 'textarea' && pageSet.Testimonials.fields?.items?.arrayFields?.quote?.type === 'textarea' && pageSet.WaysToHelp.fields?.items?.arrayFields?.paymentDetails?.richText !== true, 'the Hero subheading, a testimonial\'s quote and payment details stay plain text')
  // No migration: a new block still starts with plain text, and no default trips its own block's check.
  for (const [setName, set] of [['page', pageSet], ['pet page', petSet]] as const) {
    for (const [name, block] of Object.entries(set)) {
      const start = layoutOf({ type: name, props: { id: 'new', ...(block.defaultProps ?? {}) } })
      ok(isEqual(sanitizeLayout(start, blocks), start), `a new ${name} block (${setName} set) passes the layout check as it starts`)
      for (const [key, field] of Object.entries(block.fields ?? {})) {
        const first = block.defaultProps?.[key]
        if (field.richText) ok(first === undefined || typeof first === 'string', `${name}.${key} starts as plain text`)
      }
    }
  }

  const textProps = (props: Record<string, unknown>) => sanitizeLayout(layoutOf({ type: 'TextSection', props: { id: 't', ...props } }), blocks).content[0].props as Record<string, unknown>
  const problemsOf = (layout: AnyLayout) => richTextProblems(layout, blocks)
  const textProblems = (body: unknown) => problemsOf(layoutOf({ type: 'TextSection', props: { id: 't', body } }))

  // A string is the old plain text: never touched, whatever is in it.
  const old = 'First line\nsame paragraph\r\n\r\n  Second, with <b>angle brackets</b> & spaces  \n\n\n'
  ok(textProps({ body: old }).body === old && textProblems(old).length === 0, 'old plain text is kept to the letter')
  ok(textProps({ body: '' }).body === '' && textProps({ body: null }).body === null, 'an empty and a cleared text stay as they are')
  ok(textProps({ body: 'x'.repeat(125_000) }).body === 'x'.repeat(125_000) && textProblems('x'.repeat(125_000)).length === 0, 'a long old string is kept and saves (the 1 MB layout cap bounds it)')
  ok(textProps({ body: 2024 }).body === '2024' && textProblems(2024).length === 0 && richTextValueToPlain(2024) === '2024', 'an old number is kept as the text it was drawn as')
  // These options were text fields that also kept a number (an assistant could save `intro: 2024`),
  // and the blocks drew its digits. It still reads as that text, in a line option and in a row.
  const numbered = layoutOf({ type: 'AdoptionSteps', props: { id: 'n', heading: 'How it works', intro: 2024, items: [{ title: 'Visit', text: 3 }] } })
  const numberedProps = sanitizeLayout(numbered, blocks).content[0].props as { intro: unknown; items: Array<Record<string, unknown>> }
  ok(numberedProps.intro === '2024' && numberedProps.items[0].text === '3' && problemsOf(numbered).length === 0, `a number in a line option and in a row is kept as its digits, and is no reason to refuse a save: ${JSON.stringify(numberedProps)}`)
  for (const notText of [Number.NaN, Number.POSITIVE_INFINITY]) ok(!('body' in textProps({ body: notText })), `${notText} was never drawn as text and is removed`)

  // A document is rebuilt: what the site allows stays, everything else that rode along is gone.
  const messy = {
    type: 'doc',
    attrs: { onload: 'x' },
    evil: true,
    content: [
      {
        type: 'paragraph',
        attrs: { textAlign: 'center', class: 'fixed inset-0' },
        content: [{ type: 'text', text: 'Bold link', extra: 1, marks: [{ type: 'bold', attrs: { style: 'x' } }, { type: 'bold' }, { type: 'link', attrs: { href: '/pets', target: '_top', onclick: 'x' } }] }],
      },
      { type: 'orderedList', attrs: { start: 7, type: 'a' }, content: [{ type: 'listItem', attrs: { x: 1 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }] }] },
    ],
  }
  const tidy = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Bold link', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: '/pets' } }] }] },
      { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }] }] },
    ],
  }
  ok(isEqual(textProps({ body: messy }).body, tidy) && textProblems(messy).length === 0, `a document is rebuilt from the allowed parts: ${JSON.stringify(textProps({ body: messy }).body)}`)
  ok(isEqual(textProps({ body: tidy }).body, tidy), 'a clean document is unchanged')

  // A document the site would not keep: left out when drawn (sanitizeLayout), a reason for a save.
  const para = (text: string, marks?: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] }] })
  const linked = (href: string) => para('click me', [{ type: 'link', attrs: { href } }])
  const lost: Array<[string, unknown, RegExp]> = [
    ['a javascript: link', linked('javascript:alert(1)'), /link is not allowed/],
    ['a data: link', linked('data:text/html,<script>alert(1)</script>'), /link is not allowed/],
    ['a link with a login in it', linked('https://user:secret@example.com/'), /link is not allowed/],
    ['formatting outside the allowed set', para('code', [{ type: 'code' }]), /not allowed/],
    ['a part that is not a paragraph or a list', { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://example.com/x.png' } }] }, /not allowed/],
    ['an object that is not a document', { evil: true }, /not a valid document/],
    ['a list of things', ['not', 'text'], /not a valid document/],
    ['a document over the limit', para('x'.repeat(BLOCK_RICH_TEXT_MAX_CHARS + 1)), new RegExp(`at most ${BLOCK_RICH_TEXT_MAX_CHARS} characters`)],
  ]
  for (const [what, body, reason] of lost) {
    const found = textProblems(body)
    ok(!('body' in textProps({ body, note: 'kept' })) && textProps({ body, note: 'kept' }).note === 'kept', `${what} is left out when the page is drawn`)
    ok(found.length === 1 && found[0].startsWith('The Text block, "Text": ') && reason.test(found[0]) && !/notes/i.test(found[0]), `${what} is a reason to refuse a save: ${found.join(' | ')}`)
  }
  ok(isEqual(textProps({ body: para('x'.repeat(BLOCK_RICH_TEXT_MAX_CHARS)) }).body, para('x'.repeat(BLOCK_RICH_TEXT_MAX_CHARS))), 'a document exactly at the limit is kept')
  // The limit is the field's own: the Callout box takes 2000, the Text block far more.
  const calloutBody = (length: number) => (sanitizeLayout(layoutOf({ type: 'Callout', props: { id: 'c', body: para('y'.repeat(length)) } }), blocks).content[0].props as Record<string, unknown>).body
  ok(calloutBody(2000) !== undefined && calloutBody(2001) === undefined && textProps({ body: para('y'.repeat(2001)) }).body !== undefined, 'each option has its own limit')
  ok(/^The Callout box block, "Text": .*at most 2000 characters \(they are 2001\)/.test(problemsOf(layoutOf({ type: 'Callout', props: { id: 'c', body: para('y'.repeat(2001)) } }))[0] ?? ''), 'and the refusal names that limit')
  // Other kinds of value were never text: removed, and no reason to refuse a save.
  for (const body of [true, false]) ok(!('body' in textProps({ body })) && textProblems(body).length === 0, `${JSON.stringify(body)} in a rich-text option is removed quietly`)

  // In the rows of a list option, and in zones.
  const faq = (answers: unknown[]) => ({ type: 'Faq', props: { id: 'f', heading: 'Questions', items: answers.map((answer, i) => ({ question: `Q${i + 1}`, answer })) } })
  const rows = (sanitizeLayout(layoutOf(faq([old, messy, linked('javascript:alert(1)'), 42, null])), blocks).content[0].props as { items: Array<Record<string, unknown>> }).items
  ok(rows.length === 5 && rows[0].answer === old && isEqual(rows[1].answer, tidy) && !('answer' in rows[2]) && rows[2].question === 'Q3' && rows[3].answer === '42' && rows[4].answer === null, `the same in each row of a list: ${JSON.stringify(rows.map((row) => typeof row.answer))}`)
  const rowProblems = problemsOf(layoutOf(faq([old, messy, linked('javascript:alert(1)'), 42, para('ok', [{ type: 'strike' }])])))
  ok(rowProblems.length === 2 && /^The FAQ block, .+ 3, "Answer": A link is not allowed/.test(rowProblems[0]) && /^The FAQ block, .+ 5, "Answer": /.test(rowProblems[1]), `a refusal names the row: ${rowProblems.join(' | ')}`)
  const zoned = { root: { props: {} }, content: [], zones: { 'old:zone': [{ type: 'TextSection', props: { id: 'z', body: linked('javascript:alert(1)') } }] } } as unknown as AnyLayout
  ok(problemsOf(zoned).length === 1 && !('body' in ((sanitizeLayout(zoned, blocks).zones as Record<string, Array<{ props: Record<string, unknown> }>>)['old:zone'][0].props)), 'blocks in zones are checked too')
  ok(problemsOf(layoutOf({ type: 'NoSuchBlock', props: { id: 'u', body: linked('javascript:alert(1)') } })).length === 0, 'a block the site does not know is not judged (it is never drawn)')

  // Reading a value, whichever shape it has.
  ok(isEqual(richTextValueToDoc('One\nstill one\r\n\r\n  Two  \n\n\n'), { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One still one' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Two' }] }] }), 'for editing, a string becomes a paragraph per blank-line chunk')
  ok(isEqual(richTextValueToDoc(messy), tidy) && richTextValueToDoc(' \n\n ') === null && richTextValueToDoc(linked('javascript:alert(1)')) === null && richTextValueToDoc(true) === null && richTextValueToDoc({ type: 'doc', content: [{ type: 'paragraph' }] }) === null, 'a document is rebuilt for editing; nothing visible, or not a document, is null')
  ok(isEqual(richTextValueToDoc(42), { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '42' }] }] }), 'an old number opens in the field as its digits')
  // Opening old text in the field must not take long, whatever is in it: a long run of spaces with
  // no line break (which one backtracking pattern took seconds over), or thousands of single line
  // breaks. The bound is far above what it takes (a few milliseconds) and far below what it took.
  const timed = (text: string) => {
    const start = performance.now()
    const doc = richTextValueToDoc(text)
    return { doc, ms: performance.now() - start }
  }
  const spaced = timed(`a${' '.repeat(99_990)}b`)
  ok(spaced.ms < 1500 && isEqual(spaced.doc, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `a${' '.repeat(99_990)}b` }] }] }), `a string with 99,990 spaces in a row opens at once, unchanged (${Math.round(spaced.ms)} ms)`)
  const lined = timed(Array.from({ length: 20_000 }, (_, i) => `  line ${i} \t`).join('\n'))
  const linedText = (lined.doc?.content[0] as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? ''
  ok(lined.ms < 1500 && lined.doc?.content.length === 1 && linedText.startsWith('line 0 line 1 line 2 ') && linedText.endsWith(' line 19999') && !/\s{2}|\n/.test(linedText), `20,000 single line breaks become one paragraph with a space at each, at once (${Math.round(lined.ms)} ms)`)
  ok([undefined, null, '', ' \n ', true, { type: 'doc', content: [] }, { type: 'doc', content: [{ type: 'paragraph' }] }, linked('javascript:alert(1)')].every(isRichTextValueEmpty) && !isRichTextValueEmpty('x') && !isRichTextValueEmpty(42) && !isRichTextValueEmpty(tidy), 'empty means nothing visible')
  ok(richTextValueToPlain('  plain  ') === 'plain' && richTextValueToPlain(tidy) === 'Bold link\nOne' && richTextValueToPlain(linked('javascript:alert(1)')) === '' && richTextValueToPlain(true) === '', `plain text of either shape: ${JSON.stringify(richTextValueToPlain(tidy))}`)

  // Drawing. A string gives the markup these blocks always gave; a document gives real formatting.
  const draw = (block: string, props: Record<string, unknown>) => renderToStaticMarkup(pageSet[block].render({ id: 'd', headingLevel: 2, ...props, puck: { isEditing: false, metadata: { site: { siteName: 'Check', socials: [] } } } }))
  const asString = draw('TextSection', { heading: 'About', body: 'One\nstill one\n\nTwo & <b>three</b>' })
  ok(asString.includes('</h2><p>One\nstill one</p><p>Two &amp; &lt;b&gt;three&lt;/b&gt;</p></div>') && !asString.includes('rich-text'), `a string body is bare paragraphs, as before: ${asString}`)
  const asDoc = draw('TextSection', { heading: 'About', body: tidy })
  ok(asDoc.includes('<div class="rich-text"><p><strong><a href="/pets">Bold link</a></strong></p><ol><li><p>One</p></li></ol></div>') || (/<div class="rich-text">/.test(asDoc) && /<strong>/.test(asDoc) && /<a href="\/pets"/.test(asDoc) && /<ol>.*<li>.*One.*<\/li>.*<\/ol>/.test(asDoc)), `a document body draws its formatting: ${asDoc}`)
  // The builder's canvas draws a value before any check has seen it.
  const unchecked = draw('TextSection', { heading: 'About', body: linked('javascript:alert(1)') }) + draw('Faq', { heading: 'Questions', items: [{ question: 'Q', answer: linked('javascript:alert(1)') }] }) + draw('CallToAction', { heading: 'Go', text: linked('javascript:alert(1)'), action: 'link', buttonLabel: 'Go', href: '/pets' })
  ok(!unchecked.includes('javascript:') && !unchecked.includes('click me'), `a bad document draws nothing, even unchecked: ${unchecked}`)
  ok(draw('TextSection', { heading: 'About', body: true }).includes('</h2></div>') && renderToStaticMarkup(createElement(RichBody, { value: { evil: true } })) === '' && renderToStaticMarkup(createElement(RichBody, { value: ' \n ' })) === '', 'a value that is not text draws nothing')
  // An old number draws as its digits, the markup it always had: after the layout check (the site)
  // and unchecked (the builder's canvas).
  for (const [where, props] of [['on the site', numberedProps], ['unchecked', numbered.content[0].props]] as const) {
    const digits = draw('AdoptionSteps', props as Record<string, unknown>)
    ok(digits.includes('<p class="section-intro">2024</p>') && digits.includes('<p>3</p>') && !digits.includes('rich-text'), `an old number in an intro and a step draws as before, ${where}: ${digits}`)
  }
  const longBody = `${'word '.repeat(12_500).trim()}\n\n${'more '.repeat(12_500).trim()}`
  const longDrawn = draw('TextSection', { heading: 'About', body: textProps({ body: longBody }).body })
  ok(longBody.length > 120_000 && longDrawn.includes(`</h2><p>${'word '.repeat(12_500).trim()}</p><p>${'more '.repeat(12_500).trim()}</p></div>`), 'an old body of 125,000 characters is still drawn whole, as two bare paragraphs')
  const introString = draw('AdoptionSteps', { heading: 'How it works', intro: 'Three steps.', items: [{ title: 'Visit', text: 'Come by.' }] })
  const introDoc = draw('AdoptionSteps', { heading: 'How it works', intro: para('Three steps.', [{ type: 'italic' }]), items: [{ title: 'Visit', text: para('Come by.', [{ type: 'underline' }]) }] })
  ok(introString.includes('<p class="section-intro">Three steps.</p>') && introString.includes('<p>Come by.</p>') && !introString.includes('rich-text'), `a string intro and item text are single paragraphs, as before: ${introString}`)
  ok(/<div class="section-intro rich-text[^"]*"><p><em>Three steps\.<\/em><\/p><\/div>/.test(introDoc) && /<u>Come by\.<\/u>/.test(introDoc), `document ones keep the intro's class: ${introDoc}`)
  const answers = draw('Faq', { heading: 'Questions', items: [{ question: 'Old?', answer: 'Yes.\n\nStill.' }, { question: 'New?', answer: tidy }] })
  ok(answers.includes('<summary>Old?</summary>') && answers.includes('Yes.') && answers.includes('<summary>New?</summary>') && /<a href="\/pets"/.test(answers), `FAQ answers of both shapes draw: ${answers}`)

  // Saving. Nothing is migrated; a bad document refuses the whole save and nothing changes.
  const page = await savePageDetails(null, { title: 'Rich text', slug: 'rich-text-check' })
  const first = await saveDraft(page.id, layoutOf({ type: 'TextSection', props: { id: 'a', heading: 'About', body: old } }, { type: 'TextSection', props: { id: 'b', body: messy } }, faq([old, messy]), { type: 'TextSection', props: { id: 'c', body: true, heading: 'kept' } }, { type: 'TextSection', props: { id: 'long', body: longBody } }, numbered.content[0]))
  const { db, t } = await getDatabase()
  const draftOf = async () => (await db.select({ draft: t.pages.puckDraft, updatedAt: t.pages.updatedAt }).from(t.pages).where(eq(t.pages.id, page.id)))[0]
  const stored = await draftOf()
  const kept = (stored.draft as { content: Array<{ props: Record<string, unknown> }> }).content
  ok(kept[0].props.body === old && isEqual(kept[1].props.body, tidy), 'a save keeps old text as the same string and stores a document rebuilt')
  ok(((kept[2].props.items as Array<Record<string, unknown>>)[0].answer === old) && isEqual((kept[2].props.items as Array<Record<string, unknown>>)[1].answer, tidy) && !('body' in kept[3].props) && kept[3].props.heading === 'kept', 'in rows too; a value that was never text is dropped without refusing the save')
  ok(kept[4].props.body === longBody, 'a page with an old body of 125,000 characters saves, and the body is stored to the letter')
  ok(kept[5].props.intro === '2024' && (kept[5].props.items as Array<Record<string, unknown>>)[0].text === '3', 'an old number is stored as its digits, not dropped')
  const refused = await userError(saveDraft(page.id, layoutOf({ type: 'TextSection', props: { id: 'a', heading: 'Changed', body: 'fine' } }, faq(['fine', linked('javascript:alert(1)')]), { type: 'Callout', props: { id: 'c', body: para('y'.repeat(2001)) } }), first.version))
  ok(/^Nothing was saved\. The FAQ block, .+ 2, "Answer": A link is not allowed\..* \(and 1 more like it\)$/.test(refused), `a save with a bad document is refused, saying where and why: ${refused}`)
  const after = await draftOf()
  ok(isEqual(after.draft, stored.draft) && after.updatedAt.getTime() === stored.updatedAt.getTime(), 'and nothing of that save was stored')
  ok(/^Nothing was saved\. The Text block, "Text": A link is not allowed/.test(await userError(publishPage(page.id, layoutOf({ type: 'TextSection', props: { id: 'a', body: linked('JaVaScRiPt:alert(1)') } }), first.version))) && (await getPublishedPage('rich-text-check')) === null, 'publishing with a layout is refused the same way')
  await archivePage(page.id)
  await deletePage(page.id)
})

await check('map links (Map and Contact & map blocks): the whole "Copy HTML" snippet or its link works, an HTML-escaped & is turned back, and only a Google Maps embed link is ever framed', async () => {
  const link = 'https://www.google.com/maps/embed?pb=!1m18!1m12&hl=en'
  ok(mapEmbedFrom(link) === link, 'the bare embed link')
  ok(mapEmbedFrom(`  ${link}\n`) === link, 'spaces and a line break around it')
  ok(mapEmbedFrom(`<iframe src="${link}" width="600" height="450" style="border:0;" allowfullscreen="" loading="lazy"></iframe>`) === link, 'the whole snippet')
  ok(mapEmbedFrom(`<iframe width='600'\n  src='${link}'></iframe>`) === link, 'single quotes, src on a new line')
  for (const escaped of ['&amp;', '&AMP;', '&#38;', '&#038;', '&#x26;', '&#X26;']) {
    ok(mapEmbedFrom(`<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12${escaped}hl=en"></iframe>`) === link, `${escaped} inside the snippet becomes &`)
  }
  ok(mapEmbedFrom('https://www.google.com/maps/embed?pb=!1&amp;hl=en') === 'https://www.google.com/maps/embed?pb=!1&hl=en', 'an escaped & in a bare link too')
  for (const bad of ['', 'Kuala Lumpur', 'https://www.google.com/maps/place/Petronas+Twin+Towers/@3.1578,101.7119,17z', 'https://maps.app.goo.gl/abc', 'http://www.google.com/maps/embed?pb=1', 'https://evil.example/?https://www.google.com/maps/embed?pb=1', '<iframe src="https://evil.example/maps/embed?pb=1"></iframe>', 'javascript:alert(1)//https://www.google.com/maps/embed?']) {
    ok(mapEmbedFrom(bad) === null, `${JSON.stringify(bad)} is not framed`)
  }
  ok(mapEmbedFrom(null) === null && mapEmbedFrom(undefined) === null, 'nothing typed')
})

await check('blocks inside blocks (Columns): options are checked inside a column, render-only data is stripped there, the first heading a visitor meets is the only <h1> wherever it sits, hidden columns never count, blocks of a removed column move, unknown blocks and images inside are found, and a deep list inside a column still saves', async () => {
  type AnyLayout = Parameters<typeof sanitizeLayout>[0]
  type Nested = { type: string; props: Record<string, unknown> }
  const blocks = { components: { ...pageBlocks.components, ...petPageBlocks.components } } as unknown as Parameters<typeof sanitizeLayout>[1]
  const layoutOf = (...content: unknown[]) => ({ root: { props: {} }, zones: {}, content }) as unknown as AnyLayout
  const cols = (props: Record<string, unknown>, id = 'cols') => ({ type: 'Columns', props: { id, ...props } })
  const heading = (id: string, text: string, more: Record<string, unknown> = {}) => ({ type: 'Heading', props: { id, heading: text, ...more } })
  const para = (text: string, marks?: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] }] })
  const jsLink = para('click me', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])
  /** Every block of a layout by its id, wherever it sits. */
  const byId = (data: unknown) => {
    const found = new Map<string, Nested>()
    const visit = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(visit)
      if (!value || typeof value !== 'object') return
      const item = value as Partial<Nested>
      if (typeof item.type === 'string' && item.props && typeof item.props === 'object' && typeof item.props.id === 'string') found.set(item.props.id, item as Nested)
      Object.values(value).forEach(visit)
    }
    visit(data)
    return found
  }

  // The blocks themselves.
  const pageSet = pageBlocks.components as unknown as Record<string, { label: string; fields: Record<string, { type: string; disallow?: string[] }>; render: (props: Record<string, unknown>) => Parameters<typeof renderToStaticMarkup>[0] }>
  const basics = ['Heading', 'RichText', 'SingleImage', 'ButtonBlock', 'Quote', 'Callout', 'MapEmbed', 'Columns']
  const categoriesOf = (config: unknown) => Object.values((config as { categories: Record<string, { title: string; components: string[] }> }).categories)
  ok(isEqual([...PRIMITIVE_CATEGORY.components].sort(), [...basics].sort()) && isEqual([...COLUMN_SLOTS], ['column1', 'column2', 'column3', 'column4']), 'the eight basic blocks and the four column slots are the agreed ones')
  for (const [name, config] of [['page builder', pageBlocks], ['Pet page template', petPageBlocks]] as const) {
    const first = categoriesOf(config)[0]
    ok(first.title === 'Basics' && isEqual([...first.components].sort(), [...basics].sort()) && basics.every((block) => block in config.components), `the ${name} offers the Basics group first, with all eight blocks`)
    ok(basics.every((block) => 'padding' in (config.components as unknown as Record<string, { fields: object }>)[block].fields), `each has the Padding option in the ${name}`)
  }
  ok(COLUMN_SLOTS.every((slot) => pageSet.Columns.fields[slot].type === 'slot' && isEqual(pageSet.Columns.fields[slot].disallow, ['Columns'])), 'each column is a slot that takes any block but another Columns block')

  // Options are checked inside a column exactly as at the top level.
  const messy = { type: 'doc', evil: 1, content: [{ type: 'paragraph', attrs: { class: 'fixed' }, content: [{ type: 'text', text: 'Fine', marks: [{ type: 'bold', attrs: { x: 1 } }] }] }] }
  const tidy = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fine', marks: [{ type: 'bold' }] }] }] }
  const hostile = (answer: unknown) =>
    layoutOf(
      cols({
        count: '3 fixed inset-0',
        gap: 'md',
        ratio: { x: 1 },
        column1: [
          { type: 'Heading', props: { id: 'h', heading: { evil: true }, size: 'lg fixed inset-0', align: 'center' } },
          'junk',
          { type: 'NoSuchBlock', props: { id: 'u', anything: { goes: true } } },
          { type: 'Faq', props: { id: 'f', items: [{ question: 'Q1', answer }, { question: 'Q2', answer: messy }] } },
        ],
        column2: 'not a list',
        column3: [cols({ count: 9, column1: [{ type: 'Heading', props: { id: 'deep', heading: 'Deep', size: 'nope', rank: 'sub' } }] }, 'inner')],
      }),
    )
  const cleaned = (answer: unknown) =>
    layoutOf(
      cols({
        gap: 'md',
        // A block the page does not offer is removed from a column; every column is a list, as in the builder.
        column1: [
          { type: 'Heading', props: { id: 'h', align: 'center' } },
          { type: 'Faq', props: { id: 'f', items: [answer === undefined ? { question: 'Q1' } : { question: 'Q1', answer }, { question: 'Q2', answer: tidy }] } },
        ],
        column2: [],
        column3: [cols({ column1: [{ type: 'Heading', props: { id: 'deep', heading: 'Deep', rank: 'sub' } }], column2: [], column3: [], column4: [] }, 'inner')],
        column4: [],
      }),
    )
  const drawn = sanitizeLayout(hostile(jsLink), blocks)
  ok(isEqual(drawn, cleaned(undefined)), `inside a column, wrong values, made-up choices, things that are not blocks, blocks the page does not offer and bad rich text are removed, and missing columns become empty lists: ${JSON.stringify(drawn.content)}`)
  ok(isEqual(sanitizeLayout(layoutOf(cols({ column1: [{ type: 'PetSummary', props: { id: 'p' } }, { type: 'constructor', props: { id: 'c' } }] })), blocks, { slotBlocks: pageBlocks as unknown as Parameters<typeof sanitizeLayout>[1] }).content[0], cols({ column1: [], column2: [], column3: [], column4: [] })), 'a column keeps only blocks of the page\'s own set, and a name like "constructor" is never a block')
  ok(isEqual(sanitizeLayout(drawn, blocks), drawn), 'checking twice changes nothing more')
  const inside = richTextProblems(hostile(jsLink), blocks)
  ok(inside.length === 1 && /^The FAQ block, .+ 1, "Answer": A link is not allowed/.test(inside[0]), `bad rich text inside a column is found, named by its own block: ${inside.join(' | ')}`)
  ok(isEqual(sanitizeLayout(layoutOf(cols({ count: 3, ratio: 'wide-left', gap: 'lg', valign: 'center', stack: 'never', column1: [], column2: [heading('ok', 'Fine', { size: 'display', rank: 'sub', align: 'right' })], column3: [], column4: [] })), blocks).content[0].props, { id: 'cols', count: 3, ratio: 'wide-left', gap: 'lg', valign: 'center', stack: 'never', column1: [], column2: [heading('ok', 'Fine', { size: 'display', rank: 'sub', align: 'right' })], column3: [], column4: [] }), 'a correct Columns block, its number of columns included, is untouched')

  // Render-only data never reaches a save, at any depth; list rows and documents are not blocks.
  const loaded = {
    root: { props: {} },
    zones: { 'old:zone': [cols({ column1: [{ type: 'PetSpotlight', props: { id: 'spot', petId: 3, spotlight: { name: 'Mochi' }, headingLevel: 2 } }] }, 'zoned')] },
    content: [
      cols({
        count: 2,
        headingLevel: 2,
        column1: [{ type: 'PetGrid', props: { id: 'grid', heading: 'Pets', pets: [{ id: 1 }], profiles: [{ id: 1 }], headingLevel: 1 } }],
        column2: [
          { type: 'PetCatalog', props: { id: 'cat', catalog: { pets: [] }, headingLevel: 2 } },
          { type: 'Faq', props: { id: 'faq', headingLevel: 2, items: [{ question: 'Q', answer: tidy, pets: 'a row is not a block', type: 'row' }] } },
          cols({ pluginData: { x: 1 }, column1: [{ type: 'MorePets', props: { id: 'more', similar: [{ id: 2 }], empty: true, count: 3 } }] }, 'inner'),
        ],
      }),
    ],
  } as unknown as AnyLayout
  const bare = {
    root: { props: {} },
    zones: { 'old:zone': [cols({ column1: [{ type: 'PetSpotlight', props: { id: 'spot', petId: 3 } }] }, 'zoned')] },
    content: [
      cols({
        count: 2,
        column1: [{ type: 'PetGrid', props: { id: 'grid', heading: 'Pets' } }],
        column2: [
          { type: 'PetCatalog', props: { id: 'cat' } },
          { type: 'Faq', props: { id: 'faq', items: [{ question: 'Q', answer: tidy, pets: 'a row is not a block', type: 'row' }] } },
          cols({ column1: [{ type: 'MorePets', props: { id: 'more', count: 3 } }] }, 'inner'),
        ],
      }),
    ],
  }
  const before = structuredClone(loaded)
  ok(isEqual(stripTransient(loaded), bare), `what blocks loaded is stripped inside columns too: ${JSON.stringify(stripTransient(loaded))}`)
  ok(isEqual(loaded, before), 'without changing the layout it was given')

  // Heading levels, in the order a visitor meets the blocks.
  const levels = (data: AnyLayout) => {
    const leveled = assignHeadingLevels(data)
    return { hasH1: leveled.hasH1, of: (id: string) => byId(leveled.data).get(id)?.props.headingLevel, ones: [...byId(leveled.data).values()].filter((item) => item.props.headingLevel === 1).map((item) => item.props.id), data: leveled.data }
  }
  const text = (id: string, title: string) => ({ type: 'TextSection', props: { id, heading: title, body: 'Words' } })
  const columns = (count: unknown) =>
    cols({
      count,
      column1: [{ type: 'RichText', props: { id: 'words', body: 'No heading' } }, heading('sub', 'A sub-heading', { rank: 'sub' })],
      column2: [heading('first', 'The first real heading'), text('second', 'Second')],
      column3: [heading('third', 'In the third column')],
    })
  const usual = levels(layoutOf(text('lead', ''), columns(2), text('after', 'After')))
  ok(usual.hasH1 && isEqual(usual.ones, ['first']), `the first block that shows a heading, inside a column, is the page's only <h1>: ${JSON.stringify(usual.ones)}`)
  ok(['lead', 'cols', 'words', 'sub', 'second', 'after'].every((id) => usual.of(id) === 2), 'every other block is one level down: the Columns block itself, a sub-heading, the blocks around it')
  ok(usual.of('third') === undefined, 'a block in a column that is not drawn gets no level')
  ok(isEqual(levels(layoutOf(columns(3))).ones, ['first']) && levels(layoutOf(columns(3))).of('third') === 2, 'with three columns the third is walked, after the second')
  const onlyHidden = cols({ count: 2, column1: [{ type: 'RichText', props: { id: 'words', body: 'x' } }], column2: [], column3: [heading('third', 'Unseen')], column4: [heading('fourth', 'Unseen too')] })
  ok(levels(layoutOf(onlyHidden)).hasH1 === false && levels(layoutOf({ ...onlyHidden, props: { ...onlyHidden.props, count: 'many' } })).hasH1 === false && levels(layoutOf({ ...onlyHidden, props: { ...onlyHidden.props, count: 4 } })).hasH1 === true, 'a heading nobody sees never takes the <h1> (the page then adds its own); an unknown number of columns reads as two')
  ok(isEqual(levels(layoutOf(columns(2), text('after', 'After'))).ones, ['first']) && isEqual(levels(layoutOf(text('lead', 'Lead'), columns(2))).ones, ['lead']), 'a column\'s heading comes before the next block\'s, and after the block above')
  ok(isEqual(levels(layoutOf(cols({ count: 2, column1: [heading('left', 'Left')], column2: [heading('right', 'Right')] }))).ones, ['left']) && isEqual(levels(layoutOf(cols({ count: 2, column2: [heading('right', 'Right')], column1: [heading('left', 'Left')] }))).ones, ['left']), 'column 1 comes before column 2, whatever order the options were saved in')
  ok(levels(layoutOf(heading('sub', 'Only a sub-heading', { rank: 'sub' }))).hasH1 === false && levels(layoutOf(heading('blank', '   '))).hasH1 === false, 'a sub-heading, or a blank Heading block, is never the page\'s heading')
  const tag = (props: Record<string, unknown>) => renderToStaticMarkup(pageSet.Heading.render({ id: 'x', heading: 'Title', ...props, puck: { isEditing: false } })).match(/<(h\d)/)?.[1]
  ok(tag({ headingLevel: 1 }) === 'h1' && tag({ headingLevel: 2 }) === 'h2' && tag({}) === 'h2' && tag({ rank: 'sub', headingLevel: 1 }) === 'h3' && tag({ size: 'display', headingLevel: 2 }) === 'h2', 'the Heading block\'s tag comes from its place and kind, never from its size')
  ok(renderToStaticMarkup(pageSet.Heading.render({ id: 'x', heading: '  ', headingLevel: 1, puck: { isEditing: false } })) === '', 'a blank Heading block draws nothing on the site')
  const outline = levels(layoutOf(heading('about', 'About us'), heading('history', 'Our history', { rank: 'sub' }), heading('team', 'Our team'), heading('people', 'Our people', { rank: 'sub' })))
  const subTag = (id: string) => tag({ rank: 'sub', headingLevel: outline.of(id) })
  ok(isEqual(outline.ones, ['about']) && subTag('history') === 'h2' && subTag('people') === 'h3' && tag({ rank: 'sub' }) === 'h3' && levels(layoutOf(heading('only', 'Only a sub-heading', { rank: 'sub' }))).of('only') === 2, 'a sub-heading is one level below the main heading above it (an <h2> under the <h1>, an <h3> under an <h2>), never skipping a level; in the builder an <h3>')
  // The same wherever the sub-heading sits: under the page's <h1>, under a later section's <h2>,
  // inside a column (following the heading above it in the layout, or one earlier in its column),
  // and before any main heading at all (the page's own <h1> then stands above it).
  const nestedOutline = levels(
    layoutOf(
      heading('early', 'Before any heading', { rank: 'sub' }),
      text('top', 'The page heading'),
      cols({ count: 2, column1: [heading('under-top', 'Under the h1', { rank: 'sub' })], column2: [heading('section', 'A section'), heading('under-section', 'Under the h2', { rank: 'sub' })] }),
      heading('after-columns', 'Still under that section', { rank: 'sub' }),
      text('next', 'Another section'),
      heading('under-next', 'Under it', { rank: 'sub' }),
    ),
  )
  const subLevels = ['early', 'under-top', 'under-section', 'after-columns', 'under-next'].map((id) => nestedOutline.of(id))
  ok(isEqual(nestedOutline.ones, ['top']) && nestedOutline.of('section') === 2 && nestedOutline.of('next') === 2 && isEqual(subLevels, [2, 2, 3, 3, 3]), `sub-headings before any heading, under the <h1>, in a column and under an <h2> get levels 2, 2, 3, 3, 3: ${JSON.stringify(subLevels)}`)
  ok(isEqual(['early', 'under-top', 'under-section', 'under-next'].map((id) => tag({ rank: 'sub', headingLevel: nestedOutline.of(id) })), ['h2', 'h2', 'h3', 'h3']), 'and are drawn with those tags')
  const columnFirst = levels(layoutOf(cols({ count: 2, column1: [heading('col-main', 'The page heading, in a column'), heading('col-sub', 'Under it', { rank: 'sub' })], column2: [heading('col-sub-2', 'Next column', { rank: 'sub' })] })))
  ok(isEqual(columnFirst.ones, ['col-main']) && columnFirst.of('col-sub') === 2 && columnFirst.of('col-sub-2') === 2, 'a sub-heading under an <h1> that sits in a column is an <h2>, in that column and the next')

  // With fewer columns, the blocks of the removed ones move to the last one that is left; blocks
  // inside a column load their own data.
  const four = (count: number) => layoutOf(cols({ count, column1: [heading('a', 'A')], column2: [heading('b', 'B')], column3: [heading('c', 'C')], column4: [{ type: 'PetCatalog', props: { id: 'd' } }] }))
  const marker = { pets: [], marker: 'loaded' }
  const resolve = async (data: AnyLayout) => (await resolveAllData(data as never, pageBlocks as never, { fetchCatalog: async () => marker, searchParams: {} })) as unknown as AnyLayout
  const ids = (list: unknown) => (list as Nested[]).map((item) => item.props.id)
  const two = (await resolve(four(2))).content[0].props as Record<string, unknown>
  ok(isEqual(ids(two.column1), ['a']) && isEqual(ids(two.column2), ['b', 'c', 'd']) && isEqual(two.column3, []) && isEqual(two.column4, []), `two columns: the third and fourth move to the end of the second: ${JSON.stringify([two.column1, two.column2, two.column3, two.column4].map(ids))}`)
  const three = (await resolve(four(3))).content[0].props as Record<string, unknown>
  ok(isEqual(ids(three.column3), ['c', 'd']) && isEqual(ids(three.column2), ['b']) && isEqual(three.column4, []), 'three columns: the fourth moves into the third')
  const all = (await resolve(four(4))).content[0].props as Record<string, unknown>
  ok(isEqual([all.column1, all.column2, all.column3, all.column4].map(ids), [['a'], ['b'], ['c'], ['d']]), 'four columns: nothing moves')
  ok(isEqual(byId(two).get('d')?.props.catalog, marker) && isEqual(byId(all).get('d')?.props.catalog, marker), 'a block inside a column loads its data (also after it moved)')
  const resaved = stripTransient(await resolve(four(2)))
  ok(byId(resaved).get('d')?.props.catalog === undefined && levels(resaved).of('c') === 2 && isEqual(levels(resaved).ones, ['a']), 'and that data is stripped again before a save; moved blocks count as drawn')

  // On a real page: saved, found, counted.
  const page = await savePageDetails(null, { title: 'Columns', slug: 'columns-check' })
  ok(/^Nothing was saved\. The FAQ block, .+ 1, "Answer": A link is not allowed/.test(await userError(saveDraft(page.id, hostile(jsLink)))), 'a save with bad rich text inside a column is refused')
  await saveDraft(page.id, hostile('Kept as typed'))
  const { db, t } = await getDatabase()
  const draftOf = async () => (await db.select({ draft: t.pages.puckDraft }).from(t.pages).where(eq(t.pages.id, page.id)))[0].draft
  ok(isEqual(await draftOf(), cleaned('Kept as typed')), `a save cleans the blocks inside columns: ${JSON.stringify(await draftOf())}`)
  await saveDraft(page.id, loaded)
  // Saved, every column is a list, and the Pet page template's More pets leaves an ordinary page's column.
  const bareSaved = {
    root: { props: {} },
    zones: { 'old:zone': [cols({ column1: [{ type: 'PetSpotlight', props: { id: 'spot', petId: 3 } }], column2: [], column3: [], column4: [] }, 'zoned')] },
    content: [
      cols({
        count: 2,
        column1: [{ type: 'PetGrid', props: { id: 'grid', heading: 'Pets' } }],
        column2: [
          { type: 'PetCatalog', props: { id: 'cat' } },
          { type: 'Faq', props: { id: 'faq', items: [{ question: 'Q', answer: tidy, pets: 'a row is not a block', type: 'row' }] } },
          cols({ column1: [], column2: [], column3: [], column4: [] }, 'inner'),
        ],
        column3: [],
        column4: [],
      }),
    ],
  }
  ok(isEqual(await draftOf(), bareSaved), `and never stores what they loaded: ${JSON.stringify(await draftOf())}`)
  // What a column may hold, on a save: blocks of this page's own set only. A block nobody knows, a
  // name every object inherits ("constructor", "toString") and a Pet page block are removed; the
  // same blocks at the top level are left as they were (they are simply not drawn).
  const strangers = [
    { type: 'NoSuchBlock', props: { id: 's1' } },
    { type: 'constructor', props: { id: 's2' } },
    { type: 'toString', props: { id: 's3' } },
    { type: 'PetSummary', props: { id: 's4' } },
  ]
  await saveDraft(page.id, layoutOf(cols({ count: 2, column1: [...strangers, heading('stays', 'Stays')], column2: [cols({ column1: strangers }, 'inner')] }), ...strangers))
  const afterStrangers = (await draftOf()) as { content: Nested[] }
  ok(isEqual(afterStrangers.content[0], cols({ count: 2, column1: [heading('stays', 'Stays')], column2: [cols({ column1: [], column2: [], column3: [], column4: [] }, 'inner')], column3: [], column4: [] })), `a save removes unknown blocks, "constructor" and Pet page blocks from a column, at any depth: ${JSON.stringify(afterStrangers.content[0])}`)
  ok(isEqual(afterStrangers.content.slice(1), strangers), 'and leaves them alone at the top level')
  ok(!('Hero' in petPageBlocks.components) && isEqual(sanitizeLayout(layoutOf(cols({ column1: [{ type: 'Hero', props: { id: 'hero' } }, { type: 'PetSummary', props: { id: 'sum' } }] })), blocks, { slotBlocks: petPageBlocks as unknown as Parameters<typeof sanitizeLayout>[1] }).content[0], cols({ column1: [{ type: 'PetSummary', props: { id: 'sum' } }], column2: [], column3: [], column4: [] })), 'the Pet page template keeps its own blocks in a column and drops a page-only one')
  // A Columns block written without all four columns (an assistant's two-column layout) is stored
  // with every column as a list, which is what the builder holds once it opens the page.
  await saveDraft(page.id, layoutOf(cols({ count: 2, column1: [heading('one', 'One')], column2: [heading('two', 'Two')] })))
  const twoSaved = ((await draftOf()) as { content: Nested[] }).content[0].props
  ok(isEqual(twoSaved, { id: 'cols', count: 2, column1: [heading('one', 'One')], column2: [heading('two', 'Two')], column3: [], column4: [] }), `a Columns block saved without its third and fourth columns comes back with them empty: ${JSON.stringify(twoSaved)}`)
  await saveDraft(page.id, layoutOf(cols({ column3: 'not a list', column4: null })))
  ok(isEqual(((await draftOf()) as { content: Nested[] }).content[0].props, { id: 'cols', column1: [], column2: [], column3: [], column4: [] }), 'and with no usable column at all, with four empty ones')
  // A layout stored BEFORE a save filled the columns in: the builder reads it as Puck does when it
  // opens the page (an empty list for each slot the block lacks, at any depth, and nothing else), so
  // opening such a page is not an unsaved edit.
  const sparse = { ...layoutOf(cols({ count: 2, title: { not: 'checked here' }, column1: [cols({ column2: [heading('deep', 'Deep')] }, 'inner'), { type: 'GoneBlock', props: { id: 'gone' } }] })), zones: { 'old:zone': [cols({}, 'zoned')] } }
  const filled = withEmptySlots(sparse, blocks)
  ok(isEqual(filled.content[0], cols({ count: 2, title: { not: 'checked here' }, column1: [cols({ column1: [], column2: [heading('deep', 'Deep')], column3: [], column4: [] }, 'inner'), { type: 'GoneBlock', props: { id: 'gone' } }], column2: [], column3: [], column4: [] })) && isEqual(filled.zones['old:zone'][0], cols({ column1: [], column2: [], column3: [], column4: [] }, 'zoned')), `the builder's reading of a stored layout gives every block its missing columns and changes nothing else: ${JSON.stringify(filled)}`)
  const whole = layoutOf(cols({ count: 2, column1: [heading('one', 'One')], column2: [], column3: [], column4: [] }), heading('top', 'Top'))
  ok(isEqual(withEmptySlots(whole, blocks), whole), 'and a layout that has all its columns reads as it is')

  ok(isEqual(await unknownBlocks(page.id, layoutOf(cols({ column1: [{ type: 'MadeUpInside', props: {} }, { type: 'Faq', props: { items: [{ question: 'Q', answer: tidy }] } }], column2: [cols({ column1: [{ type: 'MadeUpDeeper', props: {} }] }, 'inner')] }))), ['MadeUpInside', 'MadeUpDeeper']), 'a block that does not exist is found inside a column (a rich-text document is not mistaken for one)')
  ok(isEqual(await unknownBlocks(3, layoutOf(cols({ column1: [{ type: 'PetSummary', props: {} }, { type: 'Heading', props: {} }], column2: [{ type: 'Hero', props: {} }] }))), ['Hero']) && isEqual(await unknownBlocks(page.id, layoutOf(cols({ column1: [{ type: 'PetSummary', props: {} }] }))), ['PetSummary']), 'each page is held to its own block set there too')

  const photo = await saveUpload({ data: png, alt: 'In a column' })
  await publishPage(page.id, layoutOf(cols({ count: 2, column1: [], column2: [{ type: 'SingleImage', props: { id: 'img', image: { id: photo.id, url: photo.url, alt: 'In a column' }, width: 'medium' } }] })))
  ok((await mediaUsage(photo.id)).layouts === 1 && /page layout/.test(await userError(removeUpload(photo.id))), 'an image inside a column counts as in use and cannot be deleted')
  const live = (await getPublishedPage('columns-check'))?.puckData
  ok(isEqual((byId(live).get('img')?.props.image as { id?: number } | undefined)?.id, photo.id) && byId(live).get('img')?.props.width === 'medium', 'the Image block inside the column is on the live page as saved')

  // A list inside a list inside a row inside a block inside a column is deep JSON, and still a layout.
  const nest = (levelsLeft: number): unknown => ({
    type: 'bulletList',
    content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: `Level ${levelsLeft}`, marks: [{ type: 'link', attrs: { href: '/pets' } }] }] }, ...(levelsLeft > 1 ? [nest(levelsLeft - 1)] : [])] }],
  })
  const depthOf = (value: unknown): number => (value && typeof value === 'object' ? 1 + Math.max(0, ...Object.values(value).map(depthOf)) : 0)
  const deep = (lists: number) => layoutOf(cols({ count: 2, column1: [{ type: 'Faq', props: { id: 'deep-faq', items: [{ question: 'Q', answer: { type: 'doc', content: [nest(lists)] } }] } }], column2: [], column3: [], column4: [] }))
  ok(depthOf(deep(6)) > 30 && isPuckData(deep(6)) && richTextProblems(deep(6), blocks).length === 0, `six lists inside each other, in a row of a block in a column, is ${depthOf(deep(6))} levels of JSON and still a layout`)
  await saveDraft(page.id, deep(6))
  ok(isEqual(await draftOf(), deep(6)), 'it saves whole')
  ok(/nested too deeply/.test(await userError(saveDraft(page.id, deep(7)))), 'one list deeper is refused with the reason, not dropped')
  let bottomless: unknown = 'x'
  for (let i = 0; i < 70; i++) bottomless = [bottomless]
  ok(!isPuckData(layoutOf({ type: 'TextSection', props: { id: 'x', junk: bottomless } })) && /invalid/.test(await userError(saveDraft(page.id, layoutOf({ type: 'TextSection', props: { id: 'x', junk: bottomless } })))), 'JSON nested without end is still refused')

  await archivePage(page.id)
  await deletePage(page.id)
  await removeUpload(photo.id)
})

await check('Pet catalogue filters: each one can be hidden on its own (only an exact false hides it), a hidden filter\'s value in the address still filters the list and survives Apply and paging, with every filter off there is no form, and the built-in Pets page is unchanged', async () => {
  type AnyLayout = Parameters<typeof sanitizeLayout>[0]
  const blocks = { components: { ...pageBlocks.components, ...petPageBlocks.components } } as unknown as Parameters<typeof sanitizeLayout>[1]
  const everyFilter = (shown: boolean) => Object.fromEntries(CATALOG_FILTER_KEYS.map((key) => [key, shown])) as Record<(typeof CATALOG_FILTER_KEYS)[number], boolean>
  ok(isEqual([...CATALOG_FILTER_KEYS], ['species', 'ageGroup', 'sex', 'size', 'status', 'location']), 'the six filters, in the order the form draws them')

  // Only an exact false hides a filter.
  for (const nothing of [undefined, null, {}, [], 'none', false, 0, [false]]) ok(isEqual(catalogFilterVisibility(nothing), everyFilter(true)), `${JSON.stringify(nothing)} as the saved option shows every filter`)
  ok(isEqual(catalogFilterVisibility({ species: 'false', ageGroup: 0, sex: null, size: '', status: [], location: { hide: true } }), everyFilter(true)), 'a value that is not exactly false does not hide a filter')
  ok(isEqual(catalogFilterVisibility({ species: false, size: false, madeUp: false }), { ...everyFilter(true), species: false, size: false }) && isEqual(catalogFilterVisibility(everyFilter(false)), everyFilter(false)), 'false hides that filter and no other')

  // Which hidden filters the form must carry: the ones in use.
  const active = { species: 'cat', ageGroup: '', sex: 'female', size: '', status: 'available', location: '' }
  ok(isCatalogFilterActive('species', active) && !isCatalogFilterActive('size', active) && !isCatalogFilterActive('status', active) && isCatalogFilterActive('status', { ...active, status: '' }) && isCatalogFilterActive('status', { ...active, status: 'adopted' }), 'a filter is in use when it has a value; status when it is anything but "available" ("Any" included)')
  ok(isEqual(carriedCatalogFilters(active, { ...everyFilter(true), species: false, size: false, status: false }), [{ name: 'species', value: 'cat' }]), 'a hidden filter in use is carried; a hidden one not in use, and a shown one, are not')
  ok(isEqual(carriedCatalogFilters({ ...active, status: '' }, everyFilter(false)), [{ name: 'species', value: 'cat' }, { name: 'sex', value: 'female' }, { name: 'status', value: '' }]) && carriedCatalogFilters(active, everyFilter(true)).length === 0, 'status "Any" is carried as an empty value; nothing is carried while every filter is shown')

  // The saved option: real booleans per filter, anything else removed (so it reads as shown).
  const saved = (filters: unknown) => (sanitizeLayout({ root: { props: {} }, zones: {}, content: [{ type: 'PetCatalog', props: { id: 'c', showFilters: true, filters } }] } as unknown as AnyLayout, blocks).content[0].props as Record<string, unknown>)
  ok(isEqual(saved({ species: false, sex: true, size: 'false', status: 0, ageGroup: { hide: true }, madeUp: { x: 1 } }).filters, { species: false, sex: true }), `the option keeps Show and Hide and drops anything else: ${JSON.stringify(saved({ species: false, sex: true, size: 'false', status: 0, ageGroup: { hide: true }, madeUp: { x: 1 } }).filters)}`)
  ok(!('filters' in saved('none')) && !('filters' in saved([false])) && saved({ species: false }).showFilters === true, 'an option of the wrong kind is removed; the old Show/Hide switch is its own option')
  const catalogBlock = (pageBlocks.components as unknown as Record<string, { defaultProps: Record<string, unknown>; resolveData: (data: { props: Record<string, unknown> }, params: { metadata: unknown }) => Promise<{ props: Record<string, unknown> }>; render: (props: Record<string, unknown>) => Parameters<typeof renderToStaticMarkup>[0] }>).PetCatalog
  ok(isEqual(DEFAULT_PETS_DATA.content, [{ type: 'PetCatalog', props: { id: 'pet-catalog', heading: 'Adoptable pets', headingStyle: 'normal', intro: '', showFilters: true, background: 'none' } }]) && !('filters' in catalogBlock.defaultProps), 'the built-in Pets page and a new Pet catalogue block are as before: no choice is saved until one is made')

  // The form. A hand-made catalogue, as the address /pets?species=capybara&sex=female would give it.
  const listed = (filters: Partial<CatalogData['filters']>, more: Partial<CatalogData> = {}): CatalogData => ({ pets: [], page: 1, totalPages: 1, hasPrevPage: false, hasNextPage: false, filters: { species: '', sex: '', ageGroup: '', size: '', status: 'available', location: '', ...filters }, speciesOptions: [{ label: 'Capybara', value: 'capybara' }], ...more })
  const form = (props: Omit<Parameters<typeof PetCatalog>[0], 'catalog'>, catalog = listed({ species: 'capybara', sex: 'female' })) => renderToStaticMarkup(createElement(PetCatalog, { ...props, catalog }))
  const attr = (tag: string, name: string) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1]
  const tags = (html: string) => html.match(/<(?:select|input)\b[^>]*>/g) ?? []
  /** The filters a visitor can set, and the values the form sends along unseen. */
  const controls = (html: string) => tags(html).filter((tag) => attr(tag, 'type') !== 'hidden').map((tag) => attr(tag, 'name'))
  const hiddenInputs = (html: string) => tags(html).filter((tag) => attr(tag, 'type') === 'hidden').map((tag) => `${attr(tag, 'name')}=${attr(tag, 'value')}`)
  const asBefore = form({})
  ok(isEqual(controls(asBefore), [...CATALOG_FILTER_KEYS]) && hiddenInputs(asBefore).length === 0 && attr(asBefore.match(/<form\b[^>]*>/)?.[0] ?? '', 'action') === '/pets' && attr(asBefore.match(/<form\b[^>]*>/)?.[0] ?? '', 'method') === 'get', `with nothing saved the form has all six filters and nothing hidden: ${controls(asBefore)}`)
  ok(form({ filters: { species: 'false', sex: 0 } as never }) === asBefore && form({ filters: everyFilter(true) }) === asBefore, 'a value that is not exactly false changes nothing in the form')
  const some = form({ filters: { species: false, size: false, status: false } })
  ok(isEqual(controls(some), ['ageGroup', 'sex', 'location']) && isEqual(hiddenInputs(some), ['species=capybara']), `a hidden filter has no control; its value from the address rides along, so Apply keeps it: ${controls(some)} / ${hiddenInputs(some)}`)
  ok(isEqual(hiddenInputs(form({ filters: { status: false } }, listed({ status: '' }))), ['status=']) && hiddenInputs(form({ filters: { status: false } }, listed({ status: 'available' }))).length === 0, 'a hidden status "Any" rides along too; the usual status does not need to')
  const none = form({ filters: everyFilter(false) })
  ok(!none.includes('<form') && !none.includes('<select') && !form({ showFilters: false }).includes('<form') && !form({ showFilters: false, filters: everyFilter(true) }).includes('<form'), 'with every filter off, or the old switch off, no form is drawn')
  ok(none.includes('No pets match this search.') && none.includes('href="/pets"') && form({ filters: everyFilter(false) }, listed({})).includes('No pets to show right now.') && !form({ filters: everyFilter(false) }, listed({})).includes('filters') && asBefore.includes('No pets match these filters.'), 'the empty list says what fits: nothing to widen without a form, a way back when the address filters')
  const paged = form({ filters: { species: false } }, listed({ species: 'capybara', sex: 'female' }, { page: 2, totalPages: 3, hasPrevPage: true, hasNextPage: true }))
  ok(paged.includes('href="/pets?species=capybara&amp;sex=female&amp;status=available"') && paged.includes('href="/pets?species=capybara&amp;sex=female&amp;status=available&amp;page=3"'), `Previous and Next keep a hidden filter: ${paged.match(/<nav.*<\/nav>/)?.[0]}`)

  // The address as the browser's catalogue reads and writes it (src/lib/catalog-search-params.ts):
  // the format the plain form has always used, so old links mean what they meant.
  const read = (address: string) => loadCatalogSearchParams(new URLSearchParams(address))
  ok(isEqual(read('species=cat&status=&page=2'), { species: 'cat', ageGroup: null, sex: null, size: null, status: '', location: null, page: 2 }), `an old link reads as before: ${JSON.stringify(read('species=cat&status=&page=2'))}`)
  ok(read('').status === null && read('status=').status === '' && read('status=pending').status === 'pending' && read('').page === 1, 'no status, an empty status ("Any") and a named one are three different answers; no page is page 1')
  ok(isEqual(loadCatalogSearchParams({ species: ['cat', 'dog'], page: '3', utm_source: 'x' }), { ...read('species=cat'), page: 3 }) && read('species=cat&species=dog').species === 'cat', 'the first of a repeated name counts, as queryCatalog reads it; unknown names are left out')
  ok(catalogQuery(read('')) === '' && catalogQuery(read('page=1')) === '' && catalogQuery(read('status=available')) === '' && catalogQuery(read('species=&sex=&location=')) === '' && catalogQuery(read('page=-4')) === '' && catalogQuery(read('page=x')) === '', `a plain /pets, however it is spelled, has the empty key (page 1 and the usual status are never written): ${JSON.stringify(catalogQuery(read('status=available&page=1')))}`)
  ok(catalogQuery(read('status=')) === '?status=' && catalogQuery(read('status=&page=2&species=cat')) === '?species=cat&status=&page=2', `"Any" is written as an empty status, and the order is fixed: ${catalogQuery(read('status=&page=2&species=cat'))}`)
  ok(catalogQuery(read('page=2&location=Kuala+Lumpur&size=small&sex=female&ageGroup=baby&utm_source=x')) === '?ageGroup=baby&sex=female&size=small&location=Kuala+Lumpur&page=2', `every filter is kept and an unknown name is not: ${catalogQuery(read('page=2&location=Kuala+Lumpur&size=small&sex=female&ageGroup=baby&utm_source=x'))}`)
  for (const address of ['', 'species=cat&status=&page=2', 'status=adopted', 'ageGroup=baby&sex=female&size=small&location=Ipoh+Garden&page=7', 'species=guinea-pig&status=']) {
    const key = catalogQuery(read(address))
    ok(catalogQuery(read(key.slice(1))) === key && isEqual(read(key.slice(1)), read(address)), `"${address}" survives being written and read again: ${key}`)
  }
  ok(catalogFiltersQuery(read('species=cat&page=3')) === catalogFiltersQuery(read('species=cat')) && catalogFiltersQuery(read('species=cat&page=3')) !== catalogFiltersQuery(read('species=dog&page=3')), 'two pages of one search share their filters key; two searches do not')
  ok(isEqual(catalogCacheKey('?species=cat'), [CATALOG_CACHE_KEY, '?species=cat', '']) && !isEqual(catalogCacheKey('?species=cat', 'a'), catalogCacheKey('?species=cat', 'b')) && !isEqual(catalogCacheKey(catalogQuery(read('species=cat'))), catalogCacheKey(catalogQuery(read('species=cat&page=2')))) && isEqual(catalogCacheKey(catalogQuery(read('page=1&species=cat&status=available'))), catalogCacheKey(catalogQuery(read('species=cat')))), 'the browser cache has one entry per search and page, however the address spells it')
  // The key is also the query sent to the catalogue route: it must mean to queryCatalog what the address meant.
  const asParams = (address: string) => Object.fromEntries(new URLSearchParams(address))
  for (const address of ['', 'status=', 'status=pending&page=2', 'species=Guinea+Pig&sex=female&status=available', 'size=huge&page=0']) {
    const [direct, viaKey] = await Promise.all([queryCatalog(asParams(address)), queryCatalog(asParams(catalogQuery(read(address)).slice(1)))])
    ok(isEqual(direct.filters, viaKey.filters) && direct.page === viaKey.page, `queryCatalog reads the key of "${address}" as it reads the address: ${JSON.stringify(viaKey.filters)}`)
  }
  // The block is the plain form and links unless the public Pets page says otherwise (no address
  // writes or fetches in the page builder or its preview).
  // A stand-in for the browser's catalogue (it needs a browser's address to run).
  const BrowserCatalog = () => null
  const drawn = (puck: Record<string, unknown>) => catalogBlock.render({ id: 'c', showFilters: true, catalog: listed({}), headingLevel: 1, puck }) as unknown as { props: { children: unknown[] } }
  const catalogPart = (puck: Record<string, unknown>) => (drawn(puck).props.children.at(-1) as { type: unknown; props: Record<string, unknown> })
  ok(catalogPart({ isEditing: false }).type === PetCatalog && catalogPart({ isEditing: false, metadata: {} }).type === PetCatalog && catalogPart({ isEditing: true, metadata: { liveCatalog: { query: '', Catalog: BrowserCatalog } } }).type === PetCatalog, 'without the Pets page\'s flag, and always while editing, the block draws the plain catalogue')
  const livePart = catalogPart({ isEditing: false, metadata: { liveCatalog: { query: '?species=cat', Catalog: BrowserCatalog } } })
  ok(livePart.type === BrowserCatalog && livePart.props.seedQuery === '?species=cat' && isEqual(livePart.props.seed, listed({})), 'on the Pets page it hands the browser\'s catalogue the list and the search it was drawn for')
  const siteMeta = await buildSiteMetadata({ species: 'cat', status: '', page: '2', utm_source: 'x' }, undefined, BrowserCatalog)
  ok(siteMeta.liveCatalog?.query === '?species=cat&status=&page=2' && siteMeta.liveCatalog.Catalog === BrowserCatalog && (await buildSiteMetadata({}, undefined, BrowserCatalog)).liveCatalog?.query === '', `the Pets page's query string and catalogue become the flag: ${JSON.stringify(siteMeta.liveCatalog?.query)}`)
  ok((await buildSiteMetadata()).liveCatalog === undefined && (await buildSiteMetadata({ species: 'cat' })).liveCatalog === undefined && (await buildSiteMetadata(undefined, undefined, BrowserCatalog)).liveCatalog === undefined, 'a page that does not hand over both (every other page, the builder\'s preview) gets no flag')

  // The address still filters, whatever is shown (the owner's decision): the block reads the address
  // the same way with a filter hidden, with all of them hidden, and with the old switch off.
  const photo = await saveUpload({ data: png, alt: 'Filter check' })
  const capy = await savePet(null, { name: 'Filter Capy', species: 'capybara', sex: 'female', photoIds: [photo.id], location: 'Ipoh' })
  const okapi = await savePet(null, { name: 'Filter Okapi', species: 'okapi', sex: 'male', photoIds: [photo.id], location: 'Ipoh' })
  const names = (catalog: unknown) => (catalog as CatalogData).pets.map((pet) => pet.name).filter((name) => name.startsWith('Filter ')).sort()
  ok(isEqual(names(await queryCatalog({})), ['Filter Capy', 'Filter Okapi']), 'both pets are in the catalogue')
  for (const [what, options] of [['one filter hidden', { showFilters: true, filters: { species: false } }], ['every filter hidden', { showFilters: true, filters: everyFilter(false) }], ['the old switch off', { showFilters: false }], ['nothing hidden', { showFilters: true }]] as const) {
    const resolved = await catalogBlock.resolveData({ props: { id: 'c', heading: 'Pets', ...options } }, { metadata: { fetchCatalog: queryCatalog, searchParams: { species: 'capybara', sex: 'female' } } })
    const catalog = resolved.props.catalog as CatalogData
    ok(catalog.filters.species === 'capybara' && catalog.filters.sex === 'female' && isEqual(names(catalog), ['Filter Capy']) && catalog.pets.every((pet) => pet.species === 'capybara'), `with ${what}, /pets?species=capybara&sex=female still lists only those pets: ${catalog.pets.map((pet) => pet.name)}`)
    ok(isEqual(resolved.props.filters, 'filters' in options ? options.filters : undefined) && resolved.props.showFilters === options.showFilters, 'and the saved choices are untouched')
    // The block's own form for that address (drawn without the pet cards: next/image does not load outside Next.js).
    const html = renderToStaticMarkup(catalogBlock.render({ ...resolved.props, catalog: { ...catalog, pets: [] }, headingLevel: 1, puck: { isEditing: false } }))
    if (what === 'nothing hidden') ok(isEqual(controls(html), [...CATALOG_FILTER_KEYS]) && hiddenInputs(html).length === 0, `the block's form has every filter with ${what}`)
    if (what === 'one filter hidden') ok(!controls(html).includes('species') && controls(html).includes('sex') && isEqual(hiddenInputs(html), ['species=capybara']), `the block's form leaves the hidden filter out and carries its value: ${controls(html)} / ${hiddenInputs(html)}`)
    if (what === 'every filter hidden' || what === 'the old switch off') ok(!html.includes('<form'), `no form with ${what}`)
  }
  const plain = await catalogBlock.resolveData({ props: { id: 'c', showFilters: true, filters: { species: false } } }, { metadata: { fetchCatalog: queryCatalog, searchParams: {} } })
  ok(isEqual(names(plain.props.catalog), ['Filter Capy', 'Filter Okapi']), 'without a value in the address a hidden filter filters nothing')
  await deletePet(capy.id)
  await deletePet(okapi.id)
  await removeUpload(photo.id)
})


await check('the catalogue version changes on every pet write and on nothing else, comes with every catalogue answer, and is sent as ?v= after the search', async () => {
  const before = await petsVersion()
  ok(/^[A-Za-z0-9_-]{16}$/.test(before) && (await petsVersion()) === before, `the same twice with no write in between: ${before}`)
  // Visitors see it, so it must not spell out the number of pets (drafts and link-only ones count)
  // or when one was last saved: a keyed hash, not the plain values.
  const secret = process.env.BETTER_AUTH_SECRET
  try {
    process.env.BETTER_AUTH_SECRET = `${secret ?? ''}-another-site`
    ok((await petsVersion()) !== before, 'the same pets under another secret give another word: it is keyed, not a plain hash')
  } finally {
    if (secret === undefined) delete process.env.BETTER_AUTH_SECRET
    else process.env.BETTER_AUTH_SECRET = secret
  }
  ok((await petsVersion()) === before, 'and the same word again with the site\'s own secret')
  ok((await queryCatalog({})).version === before, 'the catalogue answer carries it')
  const photo = await saveUpload({ data: png, alt: 'Version check' })
  const pet = await savePet(null, { name: 'Version Vole', species: 'vole', photoIds: [photo.id] })
  const added = await petsVersion()
  ok(added !== before, 'adding a pet changes it')
  await new Promise((resolve) => setTimeout(resolve, 5))
  await savePet(pet.id, { location: 'Ipoh' })
  const saved = await petsVersion()
  ok(saved !== added, 'saving a pet changes it')
  await deletePet(pet.id)
  const deleted = await petsVersion()
  ok(deleted !== saved && deleted !== added, 'deleting a pet changes it')
  await removeUpload(photo.id)
  ok(catalogFetchPath('', 'a1.b') === '/api/catalog?v=a1.b' && catalogFetchPath('?species=cat&page=2', 'a1.b') === '/api/catalog?species=cat&page=2&v=a1.b', 'v follows the search')
  ok(catalogFetchPath('?species=cat', '') === '/api/catalog?species=cat', 'no version, no v')
  ok(!('v' in loadCatalogSearchParams(new URLSearchParams('species=cat&v=a1.b'))) && catalogQuery(loadCatalogSearchParams(new URLSearchParams('species=cat&v=a1.b'))) === '?species=cat', 'v is never part of the search itself')
})
await check('plugin blocks: a plugin\'s block becomes a page builder block under "Plugins", its options are checked, what it loads is never saved, a failing loader or render gives nothing, names cannot clash', async () => {
  type Shown = { greeting: string }
  const testBlock = definePluginBlock<{ heading: string; note: string; count: number; layout: string; flag: boolean }, Shown>({
    name: 'CheckGreeting',
    label: 'Check greeting',
    plugin: 'check-plugin',
    fields: {
      heading: { type: 'text', label: 'Heading' },
      note: { type: 'textarea', label: 'Note' },
      count: { type: 'number', label: 'How many', min: 1, max: 10 },
      layout: { type: 'select', label: 'Layout', options: [{ label: 'Grid', value: 'grid' }, { label: 'List', value: 'list' }] },
    },
    defaultProps: { heading: 'Hello', note: '', count: 6, layout: 'grid', flag: true },
    css: '.check-greeting > p{color:var(--primary)}',
    render: ({ heading, count, layout, flag, data, editing, headingLevel }) => {
      if (heading === 'throw') throw new Error('render failed')
      return createElement('section', { className: 'check-greeting', 'data-count': count, 'data-layout': layout, 'data-flag': String(flag), 'data-editing': String(editing) },
        createElement(headingLevel === 1 ? 'h1' : 'h2', null, heading),
        createElement('p', null, data ? data.greeting : 'nothing loaded'))
    },
  })
  type Loose = {
    label: string
    fields: Record<string, { type: string; min?: number; max?: number; options?: unknown[] }>
    defaultProps: Record<string, unknown>
    resolveData: (data: { props: Record<string, unknown> }, params: { metadata?: unknown; lastData?: { props: Record<string, unknown> } | null; trigger?: string }) => Promise<{ props: Record<string, unknown> }>
    render: (props: Record<string, unknown>) => Parameters<typeof renderToStaticMarkup>[0]
  }

  // Into the page builder's config: a "Plugins" category that exists only with at least one block.
  const base = { root: { fields: {} }, categories: { layout: { title: 'Sections', components: ['Hero'] } }, components: { Hero: pageBlocks.components.Hero } } as unknown as Parameters<typeof sanitizeLayout>[1]
  ok(withPluginBlocks(base, []) === base, 'no plugin blocks: the config is as it was, with no Plugins category')
  const merged = withPluginBlocks(base, [testBlock]) as unknown as { categories: Record<string, { title: string; components: string[] }>; components: Record<string, Loose> }
  ok(merged.categories.plugins?.title === 'Plugins' && isEqual(merged.categories.plugins.components, ['CheckGreeting']) && merged.categories.layout, 'a Plugins category lists the block')
  const pageCategories = (pageBlocks as unknown as { categories: Record<string, { components: string[] }> }).categories
  ok(Boolean(pageCategories.plugins) === siteBlocks.length > 0, 'the site\'s own config has the category exactly when pet-adopt.blocks.ts lists a block')
  ok(siteBlocks.every((block) => block.name in pageBlocks.components && (block.name in petPageBlocks.components) === (block.petPage === true)), 'listed blocks are in the page builder, and in the Pet page template only when they ask (petPage)')
  for (const block of siteBlocks) {
    ok('padding' in ((pageBlocks.components as unknown as Record<string, Loose>)[block.name].fields), `${block.name} has the Padding option`)
  }

  // As a Puck block: fields, defaults.
  const puck = merged.components.CheckGreeting
  ok(puck === (toPuckComponent(testBlock) as unknown as Loose) || puck.label === 'Check greeting', 'label')
  ok(puck.fields.heading.type === 'text' && puck.fields.note.type === 'textarea' && puck.fields.count.type === 'number' && puck.fields.count.min === 1 && puck.fields.count.max === 10, `fields: ${JSON.stringify(puck.fields)}`)
  ok(puck.fields.layout.type === 'select' && isEqual(puck.fields.layout.options, [{ label: 'Grid', value: 'grid' }, { label: 'List', value: 'list' }]) && !('flag' in puck.fields), 'choices are copied; an option without a field has none')
  ok(isEqual(puck.defaultProps, testBlock.defaultProps) && puck.defaultProps !== testBlock.defaultProps, 'defaults are copied')

  // Loading: through the metadata, with checked options only; a failure or no way to ask gives null.
  let asked: unknown[] = []
  const metadata = { fetchPluginBlock: async (name: string, props: Record<string, unknown>) => { asked = [name, props]; return { greeting: 'hi' } } }
  const resolved = await puck.resolveData({ props: { id: 'g1', heading: 'Hi', count: 99, layout: 'grid fixed', padding: { top: 'lg' }, pluginData: { old: true }, extra: { x: 1 } } }, { metadata })
  ok(isEqual(resolved.props.pluginData, { greeting: 'hi' }) && resolved.props.id === 'g1' && resolved.props.count === 99, 'the result lands in pluginData; saved options are not rewritten')
  ok(asked[0] === 'CheckGreeting' && isEqual(asked[1], { heading: 'Hi', note: '', count: 10, layout: 'grid', flag: true }), `the loader is sent the block's own options, checked: ${JSON.stringify(asked[1])}`)
  ok((await puck.resolveData({ props: { id: 'g1' } }, { metadata: { fetchPluginBlock: async () => { throw new Error('down') } } })).props.pluginData === null, 'a failing fetch gives null')
  ok((await puck.resolveData({ props: { id: 'g1' } }, { metadata: {} })).props.pluginData === null && (await puck.resolveData({ props: { id: 'g1' } }, {})).props.pluginData === null, 'no way to ask gives null')

  // In the editor Puck resolves a block again after every change to it. A block that names the
  // options its loader reads keeps what it loaded while those are the same.
  const lazy = toPuckComponent({ ...testBlock, dataOptions: ['count', 'layout'] }) as unknown as Loose
  let loads = 0
  const counting = { fetchPluginBlock: async () => ({ greeting: `load ${++loads}` }) }
  const shown = { id: 'g5', heading: 'Hi', count: 3, layout: 'grid' }
  const first = await lazy.resolveData({ props: shown }, { metadata: counting, lastData: null, trigger: 'load' })
  ok(loads === 1 && isEqual(first.props.pluginData, { greeting: 'load 1' }), 'the first time a block is shown its loader runs')
  const retitled = await lazy.resolveData({ props: { ...first.props, heading: 'Hi there', note: 'x', flag: false } }, { metadata: counting, lastData: { props: shown }, trigger: 'replace' })
  ok(loads === 1 && isEqual(retitled.props.pluginData, { greeting: 'load 1' }) && retitled.props.heading === 'Hi there', 'a change to an option the loader does not read keeps what was loaded')
  ok(loads === 1 && (await lazy.resolveData({ props: { ...first.props, count: 3.0, layout: 'made up' } }, { metadata: counting, lastData: { props: shown }, trigger: 'replace' })).props.pluginData !== null && loads === 1, 'and so does a value that is checked into the same option')
  const recounted = await lazy.resolveData({ props: { ...first.props, count: 4 } }, { metadata: counting, lastData: { props: shown }, trigger: 'replace' })
  ok(loads === 2 && isEqual(recounted.props.pluginData, { greeting: 'load 2' }), 'a change to an option the loader reads runs it again')
  await lazy.resolveData({ props: { ...first.props } }, { metadata: counting, lastData: { props: shown }, trigger: 'force' })
  ok(loads === 3, 'a forced run always loads')
  await lazy.resolveData({ props: { ...shown, pluginData: null } }, { metadata: counting, lastData: { props: shown }, trigger: 'replace' })
  await lazy.resolveData({ props: shown }, { metadata: counting, lastData: { props: shown }, trigger: 'replace' })
  ok(loads === 5, 'a block with nothing loaded asks again')
  await lazy.resolveData({ props: { ...first.props } }, { metadata: counting })
  ok(loads === 6, 'without a last run (the public site) the loader always runs')
  await puck.resolveData({ props: { ...first.props, heading: 'x' } }, { metadata: counting, lastData: { props: shown }, trigger: 'replace' })
  ok(loads === 7, 'a block that names no options loads on every change, as before')
  ok((await lazy.resolveData({ props: { ...first.props } }, { metadata: {}, lastData: { props: shown }, trigger: 'replace' })).props.pluginData === null, 'no way to ask still gives null')

  // Options: wrong kinds and made-up choices fall back to the defaults, numbers stay in their limits.
  ok(isEqual(pluginBlockOptions(testBlock, { heading: { evil: true }, note: 7, count: -4, layout: 'list', flag: 'yes', puck: {}, other: 1 }), { heading: 'Hello', note: '7', count: 1, layout: 'list', flag: true }), 'options are checked one by one')
  ok(isEqual(pluginBlockOptions(testBlock, { count: Number.NaN, layout: null, flag: false }), { heading: 'Hello', note: '', count: 6, layout: 'grid', flag: false }), 'missing values are the defaults')

  // Drawing: the CSS as it was written, the heading level, the data, and whether it is the editor.
  const html = renderToStaticMarkup(puck.render({ id: 'g1', heading: 'Cats', count: 3, layout: 'list', headingLevel: 1, pluginData: { greeting: 'hi <b>' }, puck: { isEditing: false } }))
  ok(html.includes('<style>.check-greeting > p{color:var(--primary)}</style>'), `the block's CSS is drawn untouched: ${html}`)
  ok(html.includes('<h1>Cats</h1>') && html.includes('hi &lt;b&gt;') && html.includes('data-count="3"') && html.includes('data-layout="list"') && html.includes('data-editing="false"'), `drawn: ${html}`)
  const inEditor = renderToStaticMarkup(puck.render({ id: 'g1', heading: 'Cats', layout: 'made up', count: 'x', puck: { isEditing: true } }))
  ok(inEditor.includes('<h2>Cats</h2>') && inEditor.includes('nothing loaded') && inEditor.includes('data-editing="true"') && inEditor.includes('data-layout="grid"') && inEditor.includes('data-count="6"'), `in the editor, with no data and bad options: ${inEditor}`)
  const quietConsole = console.error
  let complained = ''
  console.error = (message: unknown) => { complained = String(message) }
  let broken = '', brokenInEditor = ''
  try {
    broken = renderToStaticMarkup(puck.render({ id: 'g1', heading: 'throw', puck: { isEditing: false } }))
    brokenInEditor = renderToStaticMarkup(puck.render({ id: 'g1', heading: 'throw', puck: { isEditing: true } }))
  } finally {
    console.error = quietConsole
  }
  ok(broken === '' && /CheckGreeting/.test(complained), `a render that throws draws nothing on the site, not even the block's CSS: ${broken}`)
  const hidden = toPuckComponent({ ...testBlock, render: ({ editing }) => (editing ? createElement('p', null, 'nothing yet') : null) }) as unknown as Loose
  ok(renderToStaticMarkup(hidden.render({ id: 'g6', puck: { isEditing: false } })) === '' && renderToStaticMarkup(hidden.render({ id: 'g6', puck: { isEditing: true } })).startsWith('<style>'), 'a block that draws nothing adds no CSS to the page; in the editor its note is styled')
  ok(brokenInEditor.includes('could not be drawn'), 'and says so in the editor')

  // Saved options are untrusted: the layout check covers plugin blocks because they are in the config.
  const withBlock = { components: { ...pageBlocks.components, CheckGreeting: toPuckComponent(testBlock) } } as unknown as Parameters<typeof sanitizeLayout>[1]
  const hostile = { root: { props: {} }, zones: {}, content: [{ type: 'CheckGreeting', props: { id: 'g1', heading: { evil: true }, note: ['x'], count: '12', layout: 'grid fixed inset-0', flag: { no: 1 }, pluginData: { greeting: 'forged' } } }] }
  const cleaned = sanitizeLayout(stripTransient(hostile as unknown as Parameters<typeof stripTransient>[0]), withBlock).content[0].props as Record<string, unknown>
  ok(isEqual(cleaned, { id: 'g1' }), `wrong kinds of value, a made-up choice and forged data are removed: ${JSON.stringify(cleaned)}`)
  ok(isEqual(sanitizeLayout(hostile as unknown as Parameters<typeof sanitizeLayout>[0], withBlock).content[0].props, { id: 'g1' }), 'forged data does not survive the check even without the strip')
  const fine = { root: { props: {} }, zones: {}, content: [{ type: 'CheckGreeting', props: { id: 'g2', ...testBlock.defaultProps, layout: 'list' } }] }
  ok(isEqual(sanitizeLayout(fine as unknown as Parameters<typeof sanitizeLayout>[0], withBlock), fine), 'a correct block is untouched')
  const stripped = stripTransient({ ...fine, content: [{ type: 'CheckGreeting', props: { ...fine.content[0].props, pluginData: { greeting: 'hi' }, headingLevel: 1 } }] } as unknown as Parameters<typeof stripTransient>[0])
  ok(isEqual(stripped, fine), 'what a block loaded is never saved with the page')
  const leveled = assignHeadingLevels({ ...fine, content: [fine.content[0], { type: 'CheckGreeting', props: { id: 'g3', heading: 'Second' } }, { type: 'CheckGreeting', props: { id: 'g4', heading: '' } }] } as unknown as Parameters<typeof assignHeadingLevels>[0])
  ok(leveled.hasH1 && isEqual(leveled.data.content.map((item) => (item.props as { headingLevel?: number }).headingLevel), [1, 2, 2]), 'a heading option makes the first block the page heading')

  // The list of blocks is checked when the config loads.
  const problems = (blocks: unknown[], builtIn = ['Hero']) => pluginBlockProblems(blocks as Parameters<typeof pluginBlockProblems>[0], builtIn).join(' ')
  ok(problems([testBlock]) === '', `a good block has no problems: ${problems([testBlock])}`)
  ok(/built-in/.test(problems([{ ...testBlock, name: 'Hero' }])), 'a built-in block\'s name is refused')
  ok(/twice/.test(problems([testBlock, testBlock])), 'the same name twice is refused')
  ok(/capital/.test(problems([{ ...testBlock, name: 'check-greeting' }])) && /capital/.test(problems([{ ...testBlock, name: '' }])), 'names are letters and digits starting with a capital')
  ok(/cannot be named "pluginData"/.test(problems([{ ...testBlock, defaultProps: { ...testBlock.defaultProps, pluginData: 1 } }])) && /cannot be named "id"/.test(problems([{ ...testBlock, fields: { id: { type: 'text', label: 'Id' } } }])), 'reserved option names are refused')
  ok(/unknown type/.test(problems([{ ...testBlock, fields: { heading: { type: 'custom', label: 'x' } } }])) && /choices/.test(problems([{ ...testBlock, fields: { layout: { type: 'select', label: 'x', options: [] } } }])), 'only the field kinds the SDK offers')
  ok(problems([{ ...testBlock, dataOptions: ['count', 'flag'] }]) === '' && /dataOptions/.test(problems([{ ...testBlock, dataOptions: ['nope'] }])) && /dataOptions/.test(problems([{ ...testBlock, dataOptions: 'count' }])), 'dataOptions names the block\'s own options')
  ok(/default of "heading"/.test(problems([{ ...testBlock, defaultProps: { heading: { a: 1 } } }])) && /render/.test(problems([{ ...testBlock, render: null }])), 'defaults are plain values and a block draws itself')
  let clash = ''
  try {
    withPluginBlocks(base, [{ ...testBlock, name: 'Hero' }])
  } catch (error) {
    clash = String(error)
  }
  ok(/pet-adopt\.blocks\.ts/.test(clash) && /built-in/.test(clash), `a clash stops the config from loading: ${clash}`)

  // Loaders: checked in the registry against the plugins and the list of blocks.
  const plugin = (name: string, blockLoaders: unknown): SdkPlugin => ({ name, blockLoaders }) as SdkPlugin
  const load = async () => ({ greeting: 'hi' })
  const refused = (plugins: SdkPlugin[], blocks: unknown[] = []) => {
    try {
      collectBlockLoaders(plugins, blocks as Parameters<typeof collectBlockLoaders>[1])
      return ''
    } catch (error) {
      return String(error)
    }
  }
  const loaders = collectBlockLoaders([plugin('check-plugin', { CheckGreeting: load }), plugin('other', undefined)], [testBlock])
  ok(loaders.get('CheckGreeting')?.plugin === 'check-plugin' && loaders.get('CheckGreeting')?.load === load, 'a loader is found by its block\'s name')
  ok(refused([plugin('check-plugin', {})], [testBlock]) === '', 'a block needs no loader')
  ok(refused([plugin('check-plugin', { CheckGreeting: load })]) === '', 'a loader whose block the site does not list is fine')
  ok(/capital/.test(refused([plugin('check-plugin', { 'check-greeting': load })])), 'a loader\'s name must be a block name')
  ok(/must be a function/.test(refused([plugin('check-plugin', { CheckGreeting: 'nope' })])) && /must be an object/.test(refused([plugin('check-plugin', [load])])), 'a loader must be a function')
  ok(/already does/.test(refused([plugin('check-plugin', { CheckGreeting: load }), plugin('other', { CheckGreeting: load })])), 'two plugins cannot load the same block')
  ok(/not in pet-adopt\.config\.ts/.test(refused([plugin('other', {})], [testBlock])), 'a listed block must belong to a configured plugin')
  ok(/its loader comes from "other"/.test(refused([plugin('check-plugin', {}), plugin('other', { CheckGreeting: load })], [testBlock])), 'and its loader must be that plugin\'s')

  // Running a loader: plain JSON out, null on any failure, and the error object is never logged.
  ok(isEqual(await runPluginBlockLoader('CheckGreeting', async (props) => ({ greeting: `hi ${String(props.count)}`, when: new Date(0), skip: undefined, fn: () => 1 }), { count: 3 }), { greeting: 'hi 3', when: '1970-01-01T00:00:00.000Z' }), 'the result is plain JSON')
  ok((await runPluginBlockLoader('CheckGreeting', async () => undefined, {})) === null && (await runPluginBlockLoader('CheckGreeting', async () => null, {})) === null, 'nothing is null')
  const logged: unknown[][] = []
  console.error = (...args: unknown[]) => { logged.push(args) }
  let failed: unknown, circular: unknown, huge: unknown
  try {
    const secret = Object.assign(new Error('Failed query: select 1\nparams: hunter2-secret'), { query: 'select 1', params: ['hunter2-secret'] })
    failed = await runPluginBlockLoader('CheckGreeting', async () => { throw secret }, {})
    const loop: Record<string, unknown> = {}
    loop.self = loop
    circular = await runPluginBlockLoader('CheckGreeting', async () => loop, {})
    huge = await runPluginBlockLoader('CheckGreeting', async () => ({ text: 'x'.repeat(1_000_001) }), {})
  } finally {
    console.error = quietConsole
  }
  ok(failed === null && circular === null && huge === null, 'a loader that throws, a result that is not JSON and a huge result all give null')
  ok(logged.length === 3 && logged.every((args) => args.every((arg) => typeof arg === 'string')) && !JSON.stringify(logged).includes('hunter2-secret') && /CheckGreeting/.test(JSON.stringify(logged)), `failures are logged without the error object or its parameters: ${JSON.stringify(logged).slice(0, 300)}`)

  // What a browser may send as options, and blocks the site does not list.
  ok(isEqual(plainBlockProps({ a: 'x', b: 2, c: true, d: null, e: { deep: 1 }, f: [1], g: Number.NaN }), { a: 'x', b: 2, c: true, d: null }), 'options are one flat object of plain values')
  ok(plainBlockProps('x') === null && plainBlockProps([1]) === null && plainBlockProps(null) === null && plainBlockProps({ big: 'x'.repeat(30_000) }) === null, 'anything else, or too much, is refused')
  ok((await fetchPluginBlockData('NoSuchBlock', {})) === null && (await fetchPluginBlockData({ name: 'x' }, {})) === null && (await fetchPluginBlockData('CheckGreeting', 'props')) === null, 'an unknown block and bad input give null')

  // A `choice` option (choices from a server action): an id as text or a number, never an object.
  const listChoices = async (): Promise<ActionResult<Array<{ label: string; value: string | number }>>> => ({ ok: true, data: [{ label: 'One', value: 1 }] })
  const picking = definePluginBlock<{ pick: number | string | null }>({ name: 'CheckPick', label: 'Check pick', plugin: 'check-plugin', fields: { pick: { type: 'choice', label: 'Pick', load: listChoices } }, defaultProps: { pick: null }, render: () => null })
  ok(problems([picking]) === '' && /load function/.test(problems([{ ...picking, fields: { pick: { type: 'choice', label: 'Pick' } } }])) && /empty must be text/.test(problems([{ ...picking, fields: { pick: { type: 'choice', label: 'Pick', load: listChoices, empty: 3 } } }])), 'a choice option needs a load function')
  ok(/headingFromData must be true or false/.test(problems([{ ...picking, headingFromData: 'yes' }])) && /petPage must be true or false/.test(problems([{ ...picking, petPage: 1 }])), 'the block\'s flags are true or false')
  ok(pluginBlockOptions(picking, { pick: 7 }).pick === 7 && pluginBlockOptions(picking, { pick: '7' }).pick === '7' && pluginBlockOptions(picking, { pick: { id: 7 } }).pick === null && pluginBlockOptions(picking, { pick: [7] }).pick === null && pluginBlockOptions(picking, { pick: true }).pick === null && pluginBlockOptions(picking, { pick: 'x'.repeat(201) }).pick === null, 'a choice keeps an id as text or a number; an object, a list, true or a long text falls back')
  const pickConfig = { components: { CheckPick: toPuckComponent(picking) } } as unknown as Parameters<typeof sanitizeLayout>[1]
  const pickField = (pickConfig.components as unknown as Record<string, Loose>).CheckPick.fields.pick
  ok(pickField.type === 'custom', 'a choice option is drawn by the site (a custom field)')
  const pickSaved = (pick: unknown) => sanitizeLayout({ root: { props: {} }, zones: {}, content: [{ type: 'CheckPick', props: { id: 'p1', pick } }] } as unknown as Parameters<typeof sanitizeLayout>[0], pickConfig).content[0].props as Record<string, unknown>
  ok(pickSaved(3).pick === 3 && pickSaved('3').pick === '3' && !('pick' in pickSaved({ id: 3, url: 'x' })) && !('pick' in pickSaved([3])) && !('pick' in pickSaved(false)), 'a saved choice keeps an id and loses an object, on save and when drawn')

  // Real plugin blocks (the form builder's Form block, the Instagram feed) are checked end to end in their own checks.
})

await check('Form block (form builder plugin): pages saved with the built-in block draw the form through the plugin block, the loader gives public data or null, the heading falls back to the form, the picker lists forms for the page builder, and the Pet page template offers it', async () => {
  type Loose = {
    label: string
    fields: Record<string, { type: string }>
    resolveData: (data: { props: Record<string, unknown> }, params: { metadata?: unknown; lastData?: { props: Record<string, unknown> } | null; trigger?: string }) => Promise<{ props: Record<string, unknown> }>
    render: (props: Record<string, unknown>) => Parameters<typeof renderToStaticMarkup>[0]
  }
  const block = siteBlocks.find((entry) => entry.name === 'FormBlock')
  ok(block?.plugin === 'form-builder' && block.needsData === true && block.headingFromData === true && block.petPage === true && isEqual(block.dataOptions, ['formId']), 'pet-adopt.blocks.ts lists the form builder\'s Form block, with its data rules')
  ok(isEqual(Object.keys(block!.fields).sort(), ['background', 'formId', 'heading', 'showDescription']) && isEqual(block!.defaultProps, { formId: null, heading: '', showDescription: true, background: 'none' }), 'the options pages were saved with, and their defaults')
  const pageForm = (pageBlocks.components as unknown as Record<string, Loose>).FormBlock
  const petForm = (petPageBlocks.components as unknown as Record<string, Loose>).FormBlock
  ok(Boolean(pageForm) && Boolean(petForm) && 'padding' in pageForm.fields && 'padding' in petForm.fields, 'in the page builder and in the Pet page template, with the Padding option')
  const petCategories = (petPageBlocks as unknown as { categories: Record<string, { title: string; components: string[] }> }).categories
  ok(isEqual(petCategories.plugins?.components, ['FormBlock']) && petCategories.plugins?.title === 'Plugins' && !petCategories.sections.components.includes('FormBlock'), 'the Pet page template offers it under Plugins, and only the blocks that ask (not the Instagram feed)')

  const realHost = host()
  const globals = globalThis as { React?: unknown }
  const hadReact = 'React' in globals
  if (!hadReact) globals.React = ReactForChecks
  const form = await forms.createForm({ name: 'Block check form', description: 'First paragraph.\n\nSecond one.', fields: [{ id: 'name', type: 'text', label: 'Your name', required: true }, { id: 'mail', type: 'email', label: 'Email' }] })
  const privacyPage = await savePageDetails(null, { title: 'Privacy for forms', slug: 'privacy-form-check' })
  try {
    // The loader: through the site's path, as the page builder and the public site call it.
    const loaded = (await fetchPluginBlockData('FormBlock', { formId: form.id })) as { form: { id: number; name: string; fields: unknown[]; spamTrap: boolean }; privacy: unknown } | null
    ok(loaded?.form.id === form.id && loaded.form.name === 'Block check form' && loaded.form.fields.length === 2 && loaded.form.spamTrap === true && loaded.privacy === null, `a saved number loads that form, with no privacy policy yet: ${JSON.stringify(loaded)?.slice(0, 200)}`)
    ok(!JSON.stringify(loaded).includes('notifyEmail') && !('settings' in (loaded?.form ?? {})), 'public data only')
    ok(((await fetchPluginBlockData('FormBlock', { formId: String(form.id) })) as { form?: { id: number } } | null)?.form?.id === form.id, 'its digits as text load it too')
    ok((await fetchPluginBlockData('FormBlock', { formId: 2_000_000 })) === null && (await fetchPluginBlockData('FormBlock', { formId: null })) === null && (await fetchPluginBlockData('FormBlock', { formId: -1 })) === null && (await fetchPluginBlockData('FormBlock', { formId: '1; drop' })) === null && (await fetchPluginBlockData('FormBlock', { formId: { id: form.id } })) === null, 'a missing form, none, a bad id or an object give null')
    await saveDraft(privacyPage.id, { root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'p', heading: 'Your data' } }] })
    await updateSettings({ privacyPageId: privacyPage.id })
    await publishPage(privacyPage.id)
    const withPolicy = (await fetchPluginBlockData('FormBlock', { formId: form.id })) as { privacy: { title: string; href: string } | null } | null
    ok(isEqual(withPolicy?.privacy, { title: 'Privacy for forms', href: '/privacy-form-check' }), `the live privacy policy comes with it: ${JSON.stringify(withPolicy?.privacy)}`)

    // A page saved with the built-in block, in its old shape, draws the form through the plugin block.
    const old = { root: { props: {} }, zones: {}, content: [{ type: 'FormBlock', props: { id: 'FormBlock-1', formId: form.id, heading: '', showDescription: true, background: 'none' } }] }
    const blocks = { components: { ...pageBlocks.components, ...petPageBlocks.components } } as unknown as Parameters<typeof sanitizeLayout>[1]
    ok(isEqual(sanitizeLayout(old as unknown as Parameters<typeof sanitizeLayout>[0], blocks), old), 'the saved block passes the layout check untouched')
    const page = await savePageDetails(null, { title: 'Form block check', slug: 'form-block-check' })
    await publishPage(page.id, old)
    const stored = (await getPageById(page.id))?.puckPublished as typeof old | undefined
    ok(isEqual(stored?.content[0], old.content[0]), `saved and published unchanged: ${JSON.stringify(stored?.content[0])}`)
    const metadata = { fetchPluginBlock: fetchPluginBlockData }
    const resolved = await pageForm.resolveData({ props: old.content[0].props }, { metadata })
    const leveled = assignHeadingLevels({ ...old, content: [{ type: 'FormBlock', props: resolved.props }] } as unknown as Parameters<typeof assignHeadingLevels>[0])
    ok(leveled.hasH1 && (leveled.data.content[0].props as { headingLevel?: number }).headingLevel === 1, 'with a blank heading and a form, the block is the page heading (its heading is the form\'s name)')
    const html = renderToStaticMarkup(pageForm.render({ ...leveled.data.content[0].props, puck: { isEditing: false } }))
    ok(html.includes('<h1 class="block-heading">Block check form</h1>') && html.includes('<p class="fb-form-intro">First paragraph.</p>') && html.includes('<p class="fb-form-intro">Second one.</p>'), `the heading falls back to the form's name, with its description: ${html.slice(0, 400)}`)
    ok(html.includes('class="section section-none spacing-md align-left"') && html.includes('<style>') && html.includes('.fb-form-hp'), 'the site\'s section band, and the block\'s own CSS')
    ok(/<input type="text" name="website" tabindex="-1" autoComplete="off" value=""\/>|name="website"/.test(html) && html.includes('class="fb-form-hp" aria-hidden="true"'), 'the spam trap is drawn, hidden from people')
    ok(html.includes('We use your answers as described in our <a href="/privacy-form-check">Privacy for forms</a>.'), 'the privacy line sits under the button')
    ok(html.includes('Your name') && html.includes('(required)') && html.includes('type="email"') && !html.includes('Preview: the form works'), 'the questions, and no preview note on the site')
    const titled = renderToStaticMarkup(pageForm.render({ ...resolved.props, heading: '  Apply here ', showDescription: false, background: 'tint', headingLevel: 2, puck: { isEditing: false } }))
    ok(titled.includes('<h2 class="block-heading">Apply here</h2>') && !titled.includes('class="fb-form-intro"') && titled.includes('section-tint'), 'a heading of its own, no description, another background')
    const preview = renderToStaticMarkup(pageForm.render({ ...resolved.props, puck: { isEditing: true } }))
    ok(preview.includes('Preview: the form works on the live page.') && preview.includes('aria-disabled="true"'), 'in the page builder it is a preview that never sends')

    // Gone or not chosen: nothing on the site; a note in the page builder. No heading then.
    const gone = await pageForm.resolveData({ props: { ...old.content[0].props, formId: 2_000_000 } }, { metadata })
    ok(gone.props.pluginData === null && renderToStaticMarkup(pageForm.render({ ...gone.props, puck: { isEditing: false } })) === '', 'a deleted form hides the block on the site')
    ok(renderToStaticMarkup(pageForm.render({ ...gone.props, puck: { isEditing: true } })).includes('This form could not be found') && renderToStaticMarkup(pageForm.render({ id: 'x', formId: null, puck: { isEditing: true } })).includes('Choose a form'), 'and says why in the page builder')
    const noHeading = assignHeadingLevels({ ...old, content: [{ type: 'FormBlock', props: gone.props }, { type: 'TextSection', props: { id: 't', heading: 'About us' } }] } as unknown as Parameters<typeof assignHeadingLevels>[0])
    ok(isEqual(noHeading.data.content.map((item) => (item.props as { headingLevel?: number }).headingLevel), [2, 1]), 'without its form the block has no heading, so the next block is the page heading')
    const hostile = sanitizeLayout({ ...old, content: [{ type: 'FormBlock', props: { id: 'f', formId: { id: form.id }, heading: { evil: 1 }, background: 'dark fixed', showDescription: 'yes' } }] } as unknown as Parameters<typeof sanitizeLayout>[0], blocks)
    ok(isEqual(hostile.content[0].props, { id: 'f' }), `an object for the form, and other wrong values, are removed: ${JSON.stringify(hostile.content[0].props)}`)

    // dataOptions: a new heading or background redraws with what was loaded; a new form loads again.
    let loads = 0
    const counting = { fetchPluginBlock: async (name: string, props: Record<string, unknown>) => { loads++; return fetchPluginBlockData(name, props) } }
    const first = await pageForm.resolveData({ props: old.content[0].props }, { metadata: counting, lastData: null, trigger: 'load' })
    await pageForm.resolveData({ props: { ...first.props, heading: 'New heading', background: 'dark' } }, { metadata: counting, lastData: { props: old.content[0].props }, trigger: 'replace' })
    ok(loads === 1, `changing the heading does not load the form again (${loads} loads)`)
    const other = await forms.createForm({ name: 'Second block form' })
    const switched = await pageForm.resolveData({ props: { ...first.props, formId: other.id } }, { metadata: counting, lastData: { props: old.content[0].props }, trigger: 'replace' })
    ok(loads === 2 && (switched.props.pluginData as { form?: { name: string } }).form?.name === 'Second block form', 'picking another form loads it')

    // The Pet page template draws it too (one of its saved layouts holds the old block).
    const petHtml = renderToStaticMarkup(petForm.render({ ...resolved.props, puck: { isEditing: false } }))
    ok(petHtml.includes('Block check form') && petHtml.includes('fb-form'), 'the Pet page template draws the Form block')

    // The picker's list: a server action for the page builder (pages:view), names only.
    let actor: PluginUser | null = null
    provideHost({
      ...realHost,
      requirePermission: async (permission) => {
        if (!actor) throw new UserError('You need to be signed in.')
        if (!can(actor.role, permission)) throw new UserError(`Your role does not have access to this (${permission}).`)
        return actor
      },
    })
    const choices = async (role: Role | null) => {
      actor = role ? { id: `form-check-${role}`, email: `form-${role}@example.test`, name: 'Form check', role } : null
      try {
        return await formActions.listFormChoicesAction()
      } finally {
        actor = null
      }
    }
    const nobody = await choices(null)
    ok(!nobody.ok, 'nobody signed in gets no list')
    for (const role of ROLES) {
      const result = await choices(role)
      ok(result.ok && result.data.some((entry) => entry.value === form.id && entry.label === 'Block check form') && result.data.every((entry) => typeof entry.value === 'number' && typeof entry.label === 'string'), `${role} (who can open the page builder) gets the forms by name`)
    }
    await forms.updateForm(other.id, { isOpen: false })
    const closed = await choices('editor')
    ok(closed.ok && closed.data.find((entry) => entry.value === other.id)?.note === 'closed' && closed.data.find((entry) => entry.value === form.id)?.note === undefined, 'a closed form is marked')
    await archivePage(page.id)
    await deletePage(page.id)
    await forms.deleteForm(other.id)
  } finally {
    provideHost(realHost)
    if (!hadReact) delete globals.React
    await updateSettings({ privacyPageId: null })
    await unpublishPage(privacyPage.id).catch(() => undefined)
    await archivePage(privacyPage.id).catch(() => undefined)
    await deletePage(privacyPage.id).catch(() => undefined)
    await forms.deleteForm(form.id)
  }
})

await check('form builder: each change visitors can see (a form changed or deleted, spam protection saved) asks the site to redraw its pages; a new form, reads, checking the keys, a save that changes nothing and a refused one do not', async () => {
  // The site keeps what the Form block loads: a page showing an old form would refuse what visitors send.
  const realHost = host()
  const { db, t } = await openFormsDatabase()
  await db.delete(t.settings)
  let actor: PluginUser | null = null
  let redraws = 0
  provideHost({
    ...realHost,
    requirePermission: async (permission) => {
      if (!actor) throw new UserError('You need to be signed in.')
      if (!can(actor.role, permission)) throw new UserError(`Your role does not have access to this (${permission}).`)
      return actor
    },
    clientAddress: async () => null,
    recordActivity: async () => undefined,
    revalidateSite: () => {
      redraws += 1
      realHost.revalidateSite()
    },
  })
  captcha.setCaptchaFetchForChecks(async () => ({ ok: true, json: async () => ({ success: true }) }))
  const actorOf = (role: Role) => ({ id: `redraw-check-${role}`, email: `redraw-${role}@example.test`, name: 'Redraw check', role })
  let formId: number | null = null
  try {
    actor = actorOf('admin')
    const created = await formActions.createFormAction({ name: 'Redraw check form', fields: [{ id: 'name', type: 'text', label: 'Name' }] })
    ok(created.ok && redraws === 0, `a new form is on no page yet: ${JSON.stringify(created)} (${redraws})`)
    formId = created.ok ? created.data.id : null
    ok((await formActions.listFormsAction()).ok && (await formActions.getFormAction(formId!)).ok && redraws === 0, 'reading forms does not redraw')
    ok((await formActions.updateFormAction(formId!, { name: 'Redraw check form' })).ok && redraws === 0, `saving it unchanged does not (${redraws})`)
    ok((await formActions.updateFormAction(formId!, { isOpen: false })).ok && redraws === 1, `closing it does (${redraws})`)
    actor = actorOf('audit')
    ok(!(await formActions.updateFormAction(formId!, { isOpen: true })).ok && redraws === 1, 'a refused change does not')
    actor = actorOf('admin')
    const keys = { provider: 'turnstile', siteKey: '0x4AAAAAAAsitekey', secret: '0x4AAAAAAAsecret-key-123' }
    ok((await formActions.saveCaptchaSettingsAction(keys)).ok && redraws === 2, `saving spam protection keys does (${redraws})`)
    ok((await formActions.saveCaptchaSettingsAction({ provider: 'turnstile', siteKey: '0x4AAAAAAAsitekey' })).ok && redraws === 2, `saving them unchanged does not (${redraws})`)
    ok((await formActions.checkCaptchaKeysAction('tok')).ok && redraws === 2, `checking them does not: protection only starts with a save that switches it on (${redraws})`)
    ok((await formActions.saveCaptchaSettingsAction({ ...keys, secret: undefined, enabled: true })).ok && redraws === 3, `switching it on does (${redraws})`)
    ok((await formActions.deleteFormAction(formId!)).ok && redraws === 4, `deleting the form does (${redraws})`)
    formId = null
  } finally {
    provideHost(realHost)
    captcha.setCaptchaFetchForChecks(null)
    await db.delete(t.settings)
    if (formId !== null) await forms.deleteForm(formId).catch(() => undefined)
  }
})

await check('Instagram feed plugin: keys and tokens are sealed and never shown or logged, a sign-in state works once for one person, only professional accounts connect, unsafe addresses are dropped, pins lead and count, the cache outlives failures, tokens are renewed, changes are logged, and the block gets public data only', async () => {
  // Instagram is a fake here (setInstagramFetchForChecks): no real account is ever called. The fake
  // puts tokens and the app secret into its error texts and thrown errors, to prove none get out.
  const APP_ID = '1234567890'
  const APP_SECRET = 'Zq7APPKEYcheck0123456789abcdefXY'
  const TOKEN_SHORT = 'IGshortTOKEN_aaaaaaaaaaaaaaaaaaaaaaaa'
  const TOKEN_LONG = 'IGlongTOKEN_bbbbbbbbbbbbbbbbbbbbbbbbbb'
  const TOKEN_FRESH = 'IGfreshTOKEN_cccccccccccccccccccccccc'
  const TOKEN_PASTED = 'IGpastedTOKEN_dddddddddddddddddddddddd'
  const TOKEN_WRONG = 'IGwrongTOKEN_eeeeeeeeeeeeeeeeeeeeeeee'
  const TOKEN_OTHER = 'IGotherTOKEN_ffffffffffffffffffffffff'
  const OTHER_SECRET = 'Zq7OTHERKEYcheck9876543210fedcbaXY'
  const ACCOUNT_ID = '17841400000000001'
  const OTHER_ID = '17841400000000002'
  const NEVER_SHOWN = [APP_SECRET, OTHER_SECRET, TOKEN_SHORT, TOKEN_LONG, TOKEN_FRESH, TOKEN_PASTED, TOKEN_WRONG, TOKEN_OTHER, 'access_token', 'client_secret', 'graph.instagram.com', 'api.instagram.com']
  const SECRET_PURPOSE = 'plugin:instagram-feed:app-secret'
  const TOKEN_PURPOSE = 'plugin:instagram-feed:access-token'

  // `delayMs` makes every answer slow; `hook` runs once a call has arrived and before it is answered
  // (it clears itself), to change something while a read from Instagram is under way.
  const fake = { accountType: 'BUSINESS', down: false, refuses: false, refreshFails: false, wrapProfile: true, nameless: false, delayMs: 0, hook: null as null | ((call: string) => Promise<void>), calls: [] as string[], redirectSeen: '' }
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const during = (path: string, change: () => Promise<unknown>) => {
    fake.hook = async (call) => {
      if (!call.endsWith(path)) return
      fake.hook = null
      await change()
    }
  }
  const post = (n: number, extra: Record<string, unknown> = {}) => ({
    id: String(1000 + n),
    caption: `Post ${n} first line\nsecond line`,
    media_type: 'IMAGE',
    media_url: `https://scontent-abc.cdninstagram.com/v/p${n}.jpg?sig=1`,
    permalink: `https://www.instagram.com/p/code${n}/`,
    timestamp: `2026-11-${String(28 - n).padStart(2, '0')}T10:00:00+0000`,
    ...extra,
  })
  const media = [
    post(1),
    post(2, { media_type: 'VIDEO', media_url: 'https://video.cdninstagram.com/v.mp4', thumbnail_url: 'https://scontent.xx.fbcdn.net/cover2.jpg' }),
    post(3, { media_url: 'https://evil.example.com/p3.jpg' }), // a picture on another host
    post(4, { permalink: 'https://instagram.com.evil.example/p/x/' }), // a look-alike host
    post(5, { media_type: 'VIDEO', media_url: 'https://video.cdninstagram.com/v.mp4', thumbnail_url: undefined }), // a video with no still picture
    post(6, { caption: `${'word '.repeat(60)}\u0007` }),
    post(7, { media_type: 'CAROUSEL_ALBUM' }),
    post(8, { media_url: 'http://scontent.cdninstagram.com/p8.jpg' }), // not https
    ...Array.from({ length: 10 }, (_, i) => post(9 + i)),
  ]
  const older = post(40, { username: 'happy.paws', timestamp: '2025-01-05T10:00:00+0000' })
  const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
  const fakeInstagram: instagram.InstagramFetch = async (address, init) => {
    const url = new URL(address)
    const call = `${init.method} ${url.host}${url.pathname}`
    fake.calls.push(call)
    if (init.redirect !== 'manual') throw new Error('redirects must not be followed')
    if (!['api.instagram.com', 'graph.instagram.com'].includes(url.host)) throw new Error(`unexpected host ${url.host}`)
    if (fake.down) throw new TypeError(`fetch failed for ${address}`)
    if (fake.delayMs) await pause(fake.delayMs)
    if (fake.hook) await fake.hook(call)
    const token = url.searchParams.get('access_token')
    if (url.host === 'api.instagram.com') {
      fake.redirectSeen = init.body?.get('redirect_uri') ?? ''
      if (init.body?.get('client_secret') !== APP_SECRET) return answer(400, { error_type: 'OAuthException', code: 400, error_message: 'Invalid client_secret' })
      if (init.body?.get('code') !== 'good-code') return answer(400, { error_type: 'OAuthException', code: 400, error_message: `Matching code was not found or was already used (${APP_SECRET})` })
      return answer(200, { data: [{ access_token: TOKEN_SHORT, user_id: ACCOUNT_ID, permissions: 'instagram_business_basic' }] })
    }
    if (url.pathname === '/access_token') return answer(200, { access_token: TOKEN_LONG, token_type: 'bearer', expires_in: 5183944 })
    if (url.pathname === '/refresh_access_token') {
      if (fake.refreshFails) return answer(400, { error: { message: `Cannot refresh ${token}`, type: 'OAuthException', code: 190 } })
      return answer(200, { access_token: TOKEN_FRESH, token_type: 'bearer', expires_in: 5183944 })
    }
    if (![TOKEN_LONG, TOKEN_FRESH, TOKEN_PASTED, TOKEN_OTHER].includes(token ?? '')) return answer(400, { error: { message: `Invalid OAuth access token ${token}`, type: 'OAuthException', code: 190 } })
    if (url.pathname.endsWith('/me/media')) {
      if (fake.refuses) return answer(400, { error: { message: `Error validating access token ${token} at ${address}`, type: 'OAuthException', code: 190 } })
      return answer(200, { data: media, paging: {} })
    }
    if (url.pathname.endsWith('/me')) {
      if (url.searchParams.get('fields') === 'biography') return answer(200, { biography: 'We rehome cats.\nOpen daily.', id: '1' })
      if (token === TOKEN_OTHER) return answer(200, { user_id: OTHER_ID, username: 'other.paws', name: 'Other Paws', account_type: 'MEDIA_CREATOR', followers_count: 7, media_count: 3 })
      const profile = { user_id: ACCOUNT_ID, username: 'happy.paws', name: 'Happy Paws', account_type: fake.accountType, profile_picture_url: 'https://scontent.cdninstagram.com/pic.jpg', followers_count: 1234, media_count: 56 }
      return answer(200, fake.wrapProfile ? { data: [profile] } : profile)
    }
    if (url.pathname.endsWith('/1040')) return answer(200, fake.nameless ? { ...older, username: undefined } : older)
    if (url.pathname.endsWith('/9999')) return answer(200, { ...post(99), id: '9999', username: 'someone.else' })
    return answer(400, { error: { message: 'Unsupported get request', type: 'IGApiException', code: 100, error_subcode: 33 } })
  }

  // The team. Server actions find the signed-in person through the request's cookies, which a script
  // does not have, so the host's sign-in and activity services are stood in for here: the same
  // permission table (`can`) and the site's real activity log, with `actor` as the person signed in.
  const person = (id: string, role: Role): PluginUser => ({ id: `ig-check-${id}`, email: `ig-${id}@example.test`, name: `Ig ${id}`, role })
  const admin = person('admin', 'admin'), otherAdmin = person('other', 'admin'), editor = person('editor', 'editor'), audit = person('audit', 'audit')
  let actor: PluginUser | null = null
  const as = async <T>(user: PluginUser | null, action: () => Promise<T>): Promise<T> => {
    actor = user
    try {
      return await action()
    } finally {
      actor = null
    }
  }
  // Everything a browser, a page or a log could be given, collected to be searched at the end.
  const seen: string[] = []
  const note = <T>(value: T): T => (seen.push(JSON.stringify(value) ?? ''), value)
  const done = <T>(result: ActionResult<T>): T => {
    note(result)
    if (!result.ok) throw new Error(`an action that should work was refused: ${result.error}`)
    return result.data
  }
  const refused = <T>(result: ActionResult<T>) => {
    note(result)
    if (result.ok) throw new Error('an action that should be refused worked')
    return result
  }
  const saidTo = async (promise: Promise<unknown>) => note(await userError(promise))
  const fieldsOf = async (promise: Promise<unknown>) => note(await fieldErrors(promise))
  const stateOf = (address: string) => new URL(address).searchParams.get('state') ?? ''
  const idsOf = (posts: FeedPost[] | undefined) => (posts ?? []).map((item) => item.id).join()
  const blockData = async (props: Record<string, unknown>) => note((await fetchPluginBlockData('InstagramFeed', props)) as InstagramFeedData | null)

  forgetPluginStorageStatus()
  const status = (await getPluginStorageStatus()).find((entry) => entry.plugin === 'instagram-feed')
  ok(status?.ready, `the plugin's tables are set up by migrate: ${status?.problem}`)
  const store = await instagram.instagramFeedStorage.open()
  const settingsRow = async () => (await store.db.select().from(store.t.settings))[0]
  const cacheRows = () => store.db.select().from(store.t.cache)
  const activity = async () => (await db.select().from(t.activityLog).where(like(t.activityLog.action, 'instagram-feed.%'))).sort((a, b) => a.id - b.id)
  const cleanUp = async () => {
    await store.db.delete(store.t.cache)
    await store.db.delete(store.t.settings)
    await db.delete(t.activityLog).where(like(t.activityLog.action, 'instagram-feed.%'))
    await db.delete(t.rateLimits).where(like(t.rateLimits.key, 'plugin:instagram-feed:%'))
  }
  await cleanUp()

  const siteBlock = siteBlocks.find((block) => block.name === 'InstagramFeed')
  ok(siteBlock?.plugin === 'instagram-feed' && siteBlock.needsData === true && !siteBlock.petPage && isEqual(siteBlock.dataOptions, ['count', 'pinned']), 'pet-adopt.blocks.ts lists the Instagram feed block; only the number of posts and the pins reload its feed in the editor, and it is not offered in the Pet page template')
  const puck = toPuckComponent(siteBlock!) as unknown as {
    resolveData: (data: { props: Record<string, unknown> }, params: { metadata?: unknown }) => Promise<{ props: Record<string, unknown> }>
    render: (props: Record<string, unknown>) => Parameters<typeof renderToStaticMarkup>[0]
  }
  const metadata = { fetchPluginBlock: fetchPluginBlockData }

  const realHost = host()
  let revalidated = 0
  const realConsoleError = console.error
  const logged: string[] = []
  let loggedSomethingElse = false
  console.error = (...args: unknown[]) => {
    if (args.some((arg) => typeof arg !== 'string')) loggedSomethingElse = true
    logged.push(args.map((arg) => (typeof arg === 'string' ? arg : arg instanceof Error ? `${arg.stack ?? arg.message}` : (JSON.stringify(arg) ?? String(arg)))).join(' '))
  }
  // tsx compiles a plugin's JSX to React.createElement (the plugin's tsconfig says "preserve", which
  // Next turns into the automatic runtime), so drawing the block in this script needs a global React.
  const globals = globalThis as { React?: unknown }
  const hadReact = 'React' in globals
  if (!hadReact) globals.React = ReactForChecks
  provideHost({
    ...realHost,
    requirePermission: async (permission) => {
      if (!actor) throw new UserError('You need to be signed in.')
      if (!can(actor.role, permission)) throw new UserError(`Your role does not have access to this (${permission}).`)
      return actor
    },
    revalidateSite: () => {
      revalidated += 1
      realHost.revalidateSite()
    },
    recordActivity: async (entry) => {
      if (!actor || !entry.action.startsWith('instagram-feed.')) return
      await recordActivity({ actor, action: entry.action, area: 'plugins', summary: entry.summary, fields: entry.fields ?? null, client: null })
    },
  })
  instagram.setInstagramFetchForChecks(fakeInstagram)
  try {
    // --- Before anything is connected ----------------------------------------------------------
    ok((await blockData({ count: 6, pinned: 'include' })) === null && (await instagram.loadInstagramFeed({})) === null, 'no feed before an account is connected')
    ok((await puck.resolveData({ props: { id: 'ig1', count: 6 } }, { metadata })).props.pluginData === null, 'the block is given nothing')
    const emptyOnSite = renderToStaticMarkup(puck.render({ id: 'ig1', heading: 'Follow us', puck: { isEditing: false } }))
    const emptyInEditor = renderToStaticMarkup(puck.render({ id: 'ig1', heading: 'Follow us', puck: { isEditing: true } }))
    ok(emptyOnSite === '' && /No Instagram account is connected yet/.test(emptyInEditor) && emptyInEditor.startsWith('<style>') && logged.length === 0, `with no account the block draws nothing on the site, not even its CSS, and a note in the editor: ${emptyOnSite.slice(0, 200)} ${logged[0] ?? ''}`)
    ok(/Save the app ID/.test(refused(await as(admin, () => instagramActions.startAuthorizationAction())).error), 'starting the sign-in without keys is refused')
    ok(/signed in/.test(refused(await as(null, () => instagramActions.getConnectionAction())).error), 'nobody signed in sees nothing')
    ok(done(await as(audit, () => instagramActions.getConnectionAction())).canEdit === false && done(await as(admin, () => instagramActions.getConnectionAction())).canEdit === true, 'audit views the connection; canEdit follows the role')
    refused(await as(editor, () => instagramActions.getConnectionAction()))
    refused(await as(audit, () => instagramActions.saveAppKeysAction({ appId: APP_ID, appSecret: APP_SECRET })))
    refused(await as(editor, () => instagramActions.saveAppKeysAction({ appId: APP_ID, appSecret: APP_SECRET })))
    refused(await as(editor, () => instagramActions.connectWithTokenAction({ token: TOKEN_PASTED })))
    ok(!(await settingsRow())?.appId && fake.calls.length === 0, 'an editor or an audit account cannot save keys or connect; Instagram was not called')

    // --- The Meta app's keys -------------------------------------------------------------------
    ok(refused(await as(admin, () => instagramActions.saveAppKeysAction({ appId: 'abc', appSecret: APP_SECRET }))).fieldErrors?.appId, 'an app ID that is not a number is a field error')
    ok(refused(await as(admin, () => instagramActions.saveAppKeysAction({ appId: APP_ID, appSecret: 'short' }))).fieldErrors?.appSecret, 'a secret that is not one is a field error')
    let view = done(await as(admin, () => instagramActions.saveAppKeysAction({ appId: APP_ID, appSecret: APP_SECRET })))
    ok(view.appId === APP_ID && view.appSecretSet && !view.connected, 'keys saved')
    ok(!JSON.stringify(view).includes(APP_SECRET), 'the view never holds the secret')
    ok(view.redirectUri === `${SITE_URL}/admin/plugins/instagram-feed/callback`, `the redirect address is built from the site's own address: ${view.redirectUri}`)
    const keysRow = await settingsRow()
    ok(keysRow.appSecretEncrypted && !JSON.stringify(keysRow).includes(APP_SECRET) && open(keysRow.appSecretEncrypted, SECRET_PURPOSE) === APP_SECRET, 'the secret is stored sealed, under the plugin\'s own purpose')
    ok(open(keysRow.appSecretEncrypted, 'instagram-feed:app-secret') === null && open(keysRow.appSecretEncrypted, TOKEN_PURPOSE) === null, 'and opens for no other purpose')
    view = done(await as(admin, () => instagramActions.saveAppKeysAction({ appId: APP_ID })))
    ok(view.appSecretSet && (await settingsRow()).appSecretEncrypted === keysRow.appSecretEncrypted && (await activity()).length === 1, 'a blank secret keeps the saved one, and saving nothing new is not logged')

    // --- The sign-in's one-time state ----------------------------------------------------------
    let start = done(await as(admin, () => instagramActions.startAuthorizationAction()))
    const authorize = new URL(start.url)
    ok(authorize.origin === 'https://www.instagram.com' && authorize.pathname === '/oauth/authorize' && authorize.searchParams.get('client_id') === APP_ID && authorize.searchParams.get('scope') === 'instagram_business_basic' && authorize.searchParams.get('response_type') === 'code' && authorize.searchParams.get('redirect_uri') === view.redirectUri, `the sign-in address: ${authorize.origin}${authorize.pathname}`)
    ok(!start.url.includes(APP_SECRET), 'the sign-in address holds no secret')
    const stateRow = await settingsRow()
    ok(/^[A-Za-z0-9_-]{43}$/.test(stateOf(start.url)) && stateRow.oauthStateHash === createHash('sha256').update(stateOf(start.url)).digest('hex') && !JSON.stringify(stateRow).includes(stateOf(start.url)), 'only the sha256 of the state is stored')
    const callsBefore = fake.calls.length
    ok(/could not be finished/.test(await saidTo(instagram.completeAuthorization(admin, { code: 'good-code', state: 'x'.repeat(43) }))), 'a wrong state is refused')
    ok(/could not be finished/.test(await saidTo(instagram.completeAuthorization(otherAdmin, { code: 'good-code', state: 'not a state' }))) && /could not be finished/.test(await saidTo(instagram.completeAuthorization(admin, { code: 'good-code' }))), 'and so is one of the wrong shape, or none')
    ok((await settingsRow()).oauthStateHash === stateRow.oauthStateHash, 'a made-up callback does not end the sign-in that is under way')
    ok(/could not be finished/.test(await saidTo(instagram.completeAuthorization(otherAdmin, { code: 'good-code', state: stateOf(start.url) }))), 'another person cannot finish a sign-in they did not start')
    ok((await settingsRow()).oauthStateHash === null && /could not be finished/.test(await saidTo(instagram.completeAuthorization(admin, { code: 'good-code', state: stateOf(start.url) }))), 'and the real state is spent by that try: it works once, whoever brings it')
    start = await instagram.startAuthorization(admin)
    await instagram.backdateForChecks(11 * 60_000)
    ok(/could not be finished/.test(await saidTo(instagram.completeAuthorization(admin, { code: 'good-code', state: stateOf(start.url) }))) && (await settingsRow()).oauthStateHash === null, 'a state older than 10 minutes is refused, and spent')
    ok(fake.calls.length === callsBefore, 'a refused state never reaches Instagram')
    start = await instagram.startAuthorization(admin)
    ok(/sign-in answer could not be used/.test(await saidTo(instagram.completeAuthorization(admin, { code: 'used-code', state: stateOf(start.url) }))), 'a code Instagram refuses gets a fixed sentence')
    ok(!(await instagram.getConnection(admin)).connected, 'still not connected')

    // --- A personal account --------------------------------------------------------------------
    fake.accountType = 'PERSONAL'
    start = await instagram.startAuthorization(admin)
    ok(/Only Business and Creator/.test(await saidTo(instagram.completeAuthorization(admin, { code: 'good-code', state: stateOf(start.url) }))), 'a personal account is refused')
    const personalRow = await settingsRow()
    ok(!(await instagram.getConnection(admin)).connected && personalRow.accessTokenEncrypted === null && personalRow.accountId === null && (await cacheRows()).length === 0 && (await blockData({})) === null, 'and nothing of it was kept')
    fake.accountType = 'BUSINESS'

    // --- Connecting through Instagram's sign-in ------------------------------------------------
    start = await instagram.startAuthorization(admin)
    refused(await as(audit, () => instagramActions.completeAuthorizationAction({ code: 'good-code', state: stateOf(start.url) })))
    view = done(await as(admin, () => instagramActions.completeAuthorizationAction({ code: 'good-code#_', state: stateOf(start.url) })))
    ok(view.connected && view.method === 'oauth' && view.account?.username === 'happy.paws' && view.account.accountType === 'BUSINESS', 'connected through the sign-in')
    ok(fake.redirectSeen === view.redirectUri, 'the same redirect address is sent with the code')
    ok(view.tokenExpiresAt !== null && view.lastFetchedAt !== null && view.lastError === null, 'the expiry is known and the first feed was read')
    const connectedRow = await settingsRow()
    ok(connectedRow.accessTokenEncrypted && !JSON.stringify(connectedRow).includes(TOKEN_LONG) && !JSON.stringify(connectedRow).includes(TOKEN_SHORT) && !JSON.stringify(await cacheRows()).includes(TOKEN_LONG), 'the raw token is in no row')
    ok(open(connectedRow.accessTokenEncrypted, TOKEN_PURPOSE) === TOKEN_LONG && open(connectedRow.accessTokenEncrypted, SECRET_PURPOSE) === null, 'the long-lived token is stored sealed')
    ok(!JSON.stringify(view).includes(ACCOUNT_ID), 'the view does not hold the account id')
    ok(/could not be finished/.test(await saidTo(instagram.completeAuthorization(admin, { code: 'good-code', state: stateOf(start.url) }))), 'a state works once')
    ok(refused(await as(admin, () => instagramActions.saveAppKeysAction({ appId: '99999999' }))).fieldErrors?.appId, 'the app ID cannot change while an account is connected through it')

    // --- The feed: only what is safe to draw ---------------------------------------------------
    let feed = note(await instagram.loadInstagramFeed({}))
    ok(feed?.posts.length === DEFAULT_POSTS, 'the default number of posts')
    ok(feed?.profile.username === 'happy.paws' && feed.profile.followers === 1234 && feed.profile.posts === 56 && feed.profile.profileUrl === 'https://www.instagram.com/happy.paws/' && feed.profile.biography === 'We rehome cats.\nOpen daily.', 'the profile')
    const all = done(await as(audit, () => instagramActions.listRecentPostsAction()))
    const byId = (id: string) => all.find((item) => item.id === id)
    ok(!byId('1003') && !byId('1008'), 'pictures on another host, or not on https, are dropped')
    ok(!byId('1004'), 'a look-alike permalink host is dropped')
    ok(!byId('1005') && byId('1002')?.imageUrl === 'https://scontent.xx.fbcdn.net/cover2.jpg' && byId('1002')?.kind === 'video', 'a video without a still picture is dropped; one with a cover uses it')
    ok(all.length === 14 && all.every((item) => /^https:\/\/[a-z0-9.-]+\.(cdninstagram\.com|fbcdn\.net)\//.test(item.imageUrl) && item.permalink.startsWith('https://www.instagram.com/')), 'every address kept is https on Instagram\'s own hosts')
    const longAlt = byId('1006')?.alt ?? ''
    ok(all[0].alt === 'Post 1 first line' && Array.from(longAlt).length <= 120 && longAlt.endsWith('…') && !longAlt.includes('\u0007'), 'the text alternative is the caption\'s first line, cut, without control characters')
    ok(all[0].postedAt === '2026-11-27T10:00:00.000Z' && byId('1007')?.kind === 'album', 'dates are ISO; albums are named')

    // --- How many, and the pins ----------------------------------------------------------------
    ok((await instagram.loadInstagramFeed({ count: 99 }))?.posts.length === MAX_POSTS && (await instagram.loadInstagramFeed({ count: 1 }))?.posts.length === MIN_POSTS && (await instagram.loadInstagramFeed({ count: '7' }))?.posts.length === 7, `the number of posts stays between ${MIN_POSTS} and ${MAX_POSTS}`)
    ok((await instagram.loadInstagramFeed({ count: { evil: 1 }, pinned: ['x'] }))?.posts.length === DEFAULT_POSTS, 'nonsense options fall back to the defaults')
    ok((await fieldsOf(instagram.setPinnedPosts(['1001', '1002', '1007', '1009']))).ids, 'more than three pins are refused')
    ok((await fieldsOf(instagram.setPinnedPosts(['abc']))).ids && (await fieldsOf(instagram.setPinnedPosts(['1001; drop table']))).ids && (await fieldsOf(instagram.setPinnedPosts('1001'))).ids, 'ids are digits, in a list')
    ok((await fieldsOf(instagram.setPinnedPosts(['9999']))).ids, 'a post of another account cannot be pinned')
    ok((await fieldsOf(instagram.setPinnedPosts(['5555']))).ids, 'a post Instagram does not know cannot be pinned')
    refused(await as(audit, () => instagramActions.setPinnedPostsAction({ ids: ['1001'] })))
    ok((await settingsRow()).pinnedIds.length === 0, 'nothing was pinned by the refused tries')
    const pinned = done(await as(editor, () => instagramActions.setPinnedPostsAction({ ids: ['1040', '1007', '1001'] })))
    ok(idsOf(pinned.slice(0, 3)) === '1040,1007,1001' && pinned.slice(0, 3).every((item) => item.pinned) && !pinned[3].pinned, 'an editor pins posts; they lead in the order chosen (an older one is confirmed with Instagram)')
    feed = note(await instagram.loadInstagramFeed({ count: 5 }))
    ok(idsOf(feed?.posts) === '1040,1007,1001,1002,1006', `pins count towards the limit and no post shows twice: ${idsOf(feed?.posts)}`)
    feed = note(await instagram.loadInstagramFeed({ count: 5, pinned: 'exclude' }))
    ok(idsOf(feed?.posts) === '1001,1002,1006,1007,1009' && feed?.posts.every((item) => !item.pinned), `a block can leave the pins out: ${idsOf(feed?.posts)}`)

    // --- Through the page builder's block path -------------------------------------------------
    // The site checks a block's options before its loader sees them: a number the choices do not offer
    // (99) reaches the loader as the default, not clamped by the loader.
    ok((await blockData({ count: 99, pinned: 'include' }))?.posts.length === DEFAULT_POSTS, 'a number of posts the block does not offer reaches the loader as the default')
    const forBlock = await blockData({ count: MAX_POSTS, pinned: 'include' })
    ok(forBlock?.posts.length === MAX_POSTS && idsOf(forBlock.posts.slice(0, 3)) === '1040,1007,1001' && forBlock.posts.filter((item) => item.pinned).length === 3, `the block loader gives at most ${MAX_POSTS} posts, pins first`)
    ok(isEqual(Object.keys(forBlock ?? {}).sort(), ['fetchedAt', 'posts', 'profile']), `the block gets the feed and nothing else: ${Object.keys(forBlock ?? {}).join()}`)
    ok(isEqual(Object.keys(forBlock?.profile ?? {}).sort(), ['biography', 'followers', 'name', 'pictureUrl', 'posts', 'profileUrl', 'username']) && forBlock?.posts.every((item) => isEqual(Object.keys(item).sort(), ['alt', 'id', 'imageUrl', 'kind', 'permalink', 'pinned', 'postedAt'])), 'a profile and posts hold public fields only')
    ok(!JSON.stringify(forBlock).includes(ACCOUNT_ID) && !/token|secret|error|appId/i.test(JSON.stringify(forBlock)), 'no account id, token, key or error is in it')
    const withoutPins = await blockData({ count: MAX_POSTS, pinned: 'exclude' })
    ok(withoutPins?.posts.length === MAX_POSTS && withoutPins.posts.every((item) => !item.pinned) && !idsOf(withoutPins.posts).includes('1040'), 'the block can leave the pins out')
    ok((await blockData({ count: 'many', pinned: 'maybe' }))?.posts.length === DEFAULT_POSTS && (await fetchPluginBlockData('InstagramFeed', { count: { deep: 1 } })) !== null, 'options the block does not offer fall back')
    const resolved = await puck.resolveData({ props: { id: 'ig1', heading: 'Follow us', count: MAX_POSTS, columns: 4, pinned: 'include' } }, { metadata })
    ok((resolved.props.pluginData as InstagramFeedData | null)?.posts.length === MAX_POSTS && resolved.props.count === MAX_POSTS, 'the page builder block loads it; the saved options are not rewritten')
    // "Number of posts" and "Columns" are selects with numbers as values (a number field could not be
    // typed into): a number saved by the older number field is still one of the choices.
    const asSaved = (props: Record<string, unknown>) => sanitizeLayout({ root: { props: {} }, zones: {}, content: [{ type: 'InstagramFeed', props: { id: 'ig2', ...props } }] } as unknown as Parameters<typeof sanitizeLayout>[0], pageBlocks).content[0].props as Record<string, unknown>
    ok(isEqual(pluginBlockOptions(siteBlock!, { count: 7, columns: 5 }), { ...siteBlock!.defaultProps, count: 7, columns: 5 }) && asSaved({ count: 7, columns: 5 }).count === 7 && asSaved({ count: 7, columns: 5 }).columns === 5, 'a saved number of posts and of columns is kept')
    ok(pluginBlockOptions(siteBlock!, { count: 99, columns: '4' }).count === DEFAULT_POSTS && pluginBlockOptions(siteBlock!, { count: 99, columns: '4' }).columns === siteBlock!.defaultProps.columns && !('count' in asSaved({ count: 99 })) && !('count' in asSaved({ count: '7' })), 'a number the choices do not offer, or text, falls back to the default')
    ok(((await puck.resolveData({ props: { id: 'ig1', count: 7 } }, { metadata })).props.pluginData as InstagramFeedData | null)?.posts.length === 7, 'and the loader is asked for the chosen number')
    const drawn = note(renderToStaticMarkup(puck.render({ ...resolved.props, headingLevel: 2, puck: { isEditing: false } })))
    ok(drawn.split('class="ig-feed-tile"').length - 1 === MAX_POSTS && drawn.includes('Follow us') && drawn.includes('happy.paws') && drawn.includes('href="https://www.instagram.com/happy.paws/"'), 'the block draws the profile, the posts and the link to the profile')
    ok(!drawn.includes('evil.example') && !drawn.includes(ACCOUNT_ID), 'and nothing that was dropped')

    // --- The cache, and Instagram failing ------------------------------------------------------
    let before = fake.calls.length
    await blockData({})
    ok(fake.calls.length === before, 'a fresh cache is served without calling Instagram')
    await instagram.backdateForChecks(2 * 3_600_000)
    fake.down = true
    before = fake.calls.length
    feed = await blockData({ count: 5 })
    ok(feed?.posts.length === 5 && fake.calls.length > before, 'a cache older than an hour is read again; when Instagram cannot be reached the old feed is served')
    view = note(await instagram.getConnection(admin))
    ok(view.lastError === 'Instagram could not be reached. Try again in a moment.', `the failure is recorded as a fixed sentence: ${view.lastError}`)
    before = fake.calls.length
    ok((await blockData({}))?.posts.length === DEFAULT_POSTS && fake.calls.length === before, 'during the retry pause the old feed is served and Instagram is not called')
    ok(/could not be reached/.test(await saidTo(instagram.refreshFeed())), 'a manual refresh says why it failed')
    fake.down = false
    fake.refuses = true
    const refusal = await saidTo(instagram.refreshFeed())
    ok(/no longer accepts the saved access token/.test(refusal) && (await instagram.getConnection(admin)).lastError === refusal && (await blockData({}))?.posts.length === DEFAULT_POSTS, 'an answer of Instagram\'s with the token in it becomes a fixed sentence too, and the feed stays')
    fake.refuses = false
    refused(await as(audit, () => instagramActions.refreshFeedAction()))
    const refreshed = done(await as(editor, () => instagramActions.refreshFeedAction()))
    ok(refreshed?.posts.length === MAX_POSTS && refreshed.posts[0].id === '1040' && (await instagram.getConnection(admin)).lastError === null, 'an editor refreshes the feed; it works again and keeps the older pinned post')

    // --- Renewing the token --------------------------------------------------------------------
    await instagram.backdateForChecks(8 * 86_400_000)
    fake.refreshFails = true
    before = fake.calls.length
    await instagram.refreshFeed()
    view = note(await instagram.getConnection(admin))
    ok(fake.calls.slice(before).some((call) => call.includes('refresh_access_token')) && /could not be renewed/.test(view.lastError ?? ''), 'a token over a week old is renewed during a read; a failed renewal is recorded')
    ok(open((await settingsRow()).accessTokenEncrypted, TOKEN_PURPOSE) === TOKEN_LONG && view.connected && (await blockData({ count: 5 }))?.posts.length === 5 && new Date(view.lastFetchedAt ?? 0).getTime() > Date.now() - 60_000, 'and it keeps the old token, so the feed still loads')
    fake.refreshFails = false
    before = fake.calls.length
    await instagram.refreshFeed()
    ok(!fake.calls.slice(before).some((call) => call.includes('refresh_access_token')), 'a failed renewal is tried again a day later, not at once')
    await instagram.backdateForChecks(2 * 86_400_000)
    await instagram.refreshFeed()
    const renewedRow = await settingsRow()
    ok(open(renewedRow.accessTokenEncrypted, TOKEN_PURPOSE) === TOKEN_FRESH && !JSON.stringify(renewedRow).includes(TOKEN_FRESH) && (await instagram.getConnection(admin)).lastError === null, 'the renewed token replaces the old one, sealed')

    // --- A pasted access token -----------------------------------------------------------------
    ok((await fieldsOf(instagram.connectWithToken(admin, 'short'))).token && (await fieldsOf(instagram.connectWithToken(admin, ''))).token && (await fieldsOf(instagram.connectWithToken(admin, { token: TOKEN_PASTED }))).token, 'a token that is not one is a field error')
    const notAccepted = refused(await as(admin, () => instagramActions.connectWithTokenAction({ token: TOKEN_WRONG })))
    ok(notAccepted.fieldErrors?.token && !JSON.stringify(notAccepted).includes(TOKEN_WRONG), 'a token Instagram refuses is a field error that does not repeat it')
    ok(open((await settingsRow()).accessTokenEncrypted, TOKEN_PURPOSE) === TOKEN_FRESH, 'a refused token leaves the connection as it was')
    fake.wrapProfile = false
    view = done(await as(admin, () => instagramActions.connectWithTokenAction({ token: `  ${TOKEN_PASTED}\n` })))
    const pastedRow = await settingsRow()
    ok(view.connected && view.method === 'token' && view.tokenExpiresAt === null && view.account?.username === 'happy.paws', 'connected with a pasted token')
    ok(open(pastedRow.accessTokenEncrypted, TOKEN_PURPOSE) === TOKEN_PASTED && !JSON.stringify(pastedRow).includes(TOKEN_PASTED) && !JSON.stringify(view).includes(TOKEN_PASTED), 'it is stored sealed and not sent back')
    ok(idsOf((await instagram.listRecentPosts()).slice(0, 3)) === '1040,1007,1001', 'the same account keeps its pins')

    // --- Disconnecting -------------------------------------------------------------------------
    refused(await as(audit, () => instagramActions.disconnectAction()))
    refused(await as(editor, () => instagramActions.disconnectAction()))
    ok((await instagram.getConnection(admin)).connected, 'an editor or an audit account cannot disconnect')
    view = done(await as(admin, () => instagramActions.disconnectAction()))
    ok(!view.connected && view.account === null && view.method === null && view.lastError === null, 'disconnected')
    const goneRow = await settingsRow()
    ok(goneRow.accessTokenEncrypted === null && goneRow.accountId === null && goneRow.accountUsername === null && goneRow.pinnedIds.length === 0 && (await cacheRows()).length === 0, 'the token, the account, the cache and the pins are gone')
    ok(view.appId === APP_ID && view.appSecretSet && open(goneRow.appSecretEncrypted, SECRET_PURPOSE) === APP_SECRET, 'the app\'s keys stay')
    ok((await blockData({ count: 99, pinned: 'include' })) === null && done(await as(editor, () => instagramActions.getFeedPreviewAction())) === null && (await instagram.listRecentPosts()).length === 0, 'no feed after disconnecting')
    done(await as(admin, () => instagramActions.disconnectAction()))

    // The sections from here to the activity log call the plugin's rules directly (no action), so
    // they add nothing to the log that is counted below.

    // --- A saved secret belongs to its app ID ---------------------------------------------------
    ok((await fieldsOf(instagram.saveAppKeys(admin, { appId: '99999999' }))).appSecret, 'a new app ID without its secret is a field error on the secret')
    const unmoved = await settingsRow()
    ok(unmoved.appId === APP_ID && unmoved.appSecretEncrypted === goneRow.appSecretEncrypted, 'and nothing was saved: the secret stays with the app it was typed for')
    let moved = note((await instagram.saveAppKeys(admin, { appId: '99999999', appSecret: OTHER_SECRET })).view)
    ok(moved.appId === '99999999' && open((await settingsRow()).appSecretEncrypted, SECRET_PURPOSE) === OTHER_SECRET, 'a new app ID with its own secret is saved')
    moved = note((await instagram.saveAppKeys(admin, { appId: '88888888', clearSecret: true })).view)
    ok(moved.appId === '88888888' && !moved.appSecretSet && (await settingsRow()).appSecretEncrypted === null, 'or the saved secret is removed with the change')
    moved = note((await instagram.saveAppKeys(admin, { appId: APP_ID, appSecret: APP_SECRET })).view)
    ok(moved.appId === APP_ID && moved.appSecretSet, 'the keys are back')

    // --- A first feed that is slow --------------------------------------------------------------
    const until = async (condition: () => Promise<boolean>) => {
      for (let tries = 0; tries < 250 && !(await condition()); tries++) await pause(20)
    }
    fake.refuses = true
    view = note(await instagram.connectWithToken(admin, TOKEN_PASTED))
    fake.refuses = false
    ok(view.connected && /no longer accepts/.test(view.lastError ?? '') && (await cacheRows()).length === 0, 'connected, but the first read failed: there is no feed yet')
    await instagram.backdateForChecks(6 * 60_000)
    fake.delayMs = 150
    instagram.setPageWaitForChecks(20)
    before = fake.calls.length
    ok((await blockData({})) === null && fake.calls.length > before && (await cacheRows()).length === 0, 'a page does not wait for a slow first read: the block shows nothing this time')
    await until(async () => (await cacheRows()).length === 1)
    before = fake.calls.length
    ok((await blockData({}))?.posts.length === DEFAULT_POSTS && fake.calls.length === before, 'the read finished on its own, and the next page has the feed')
    await store.db.delete(store.t.cache)
    await instagram.backdateForChecks(6 * 60_000)
    ok((await instagram.getFeedPreview())?.posts.length === MAX_POSTS, 'the team\'s own screens wait for a first feed')
    fake.delayMs = 0
    instagram.setPageWaitForChecks(null)

    // --- While the site is being built ----------------------------------------------------------
    // `next build` draws pages ahead of time. Its fetch stores every answer with its address, and
    // the access token is in the address, so a build must never reach Instagram.
    await instagram.backdateForChecks(2 * 3_600_000)
    const attemptBefore = (await settingsRow()).lastAttemptAt?.getTime()
    const phase = process.env.NEXT_PHASE
    process.env.NEXT_PHASE = 'phase-production-build'
    try {
      before = fake.calls.length
      ok((await blockData({}))?.posts.length === DEFAULT_POSTS && fake.calls.length === before && (await settingsRow()).lastAttemptAt?.getTime() === attemptBefore, 'during a build a feed older than an hour is served as it is: Instagram is not called and no read is started')
      ok(/could not be updated/.test(await saidTo(instagram.refreshFeed())) && fake.calls.length === before, 'not even when a read is asked for')
      await store.db.delete(store.t.cache)
      ok((await blockData({})) === null && (await instagram.getFeedPreview()) === null && fake.calls.length === before && (await settingsRow()).lastError === null, 'and with nothing cached a build draws nothing, without calling Instagram')
    } finally {
      if (phase === undefined) delete process.env.NEXT_PHASE
      else process.env.NEXT_PHASE = phase
    }
    const { readFileSync: readSource } = await import('node:fs')
    const withoutComments = (file: string) => readSource(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const apiSource = withoutComments('../../plugins/instagram-feed/src/instagram-api.ts')
    const callsFetch = /(^|[^A-Za-z0-9_.$])fetch\s*\(|globalThis\.fetch|_nextOriginalFetch/
    ok(apiSource.includes("from 'node:https'") && !callsFetch.test(apiSource) && !callsFetch.test(withoutComments('../../plugins/instagram-feed/src/server.ts')), 'the plugin calls Instagram through node:https, never the global fetch (which Next wraps, caches and traces)')

    // --- A read belongs to the connection it started with ---------------------------------------
    ok((await instagram.refreshFeed())?.posts.length === MAX_POSTS, 'the feed is read again')
    await instagram.backdateForChecks(2 * 3_600_000)
    during('/me/media', () => instagram.disconnect(admin))
    await saidTo(instagram.refreshFeed())
    let raced = await settingsRow()
    ok(raced.accessTokenEncrypted === null && raced.accountId === null && raced.lastFetchedAt === null && raced.lastAttemptAt === null && raced.lastError === null && (await cacheRows()).length === 0 && (await blockData({})) === null, 'a disconnect while the feed is being read stays a disconnect: the read stores no feed and no dates')
    await instagram.connectWithToken(admin, TOKEN_PASTED)
    await instagram.backdateForChecks(8 * 86_400_000)
    during('/refresh_access_token', () => instagram.disconnect(admin))
    before = fake.calls.length
    await saidTo(instagram.refreshFeed())
    raced = await settingsRow()
    ok(fake.calls.slice(before).some((call) => call.includes('refresh_access_token')) && raced.accessTokenEncrypted === null && raced.tokenExpiresAt === null && raced.accountId === null && (await cacheRows()).length === 0, 'a token renewed while the account was being disconnected is not put back in the row')
    await instagram.connectWithToken(admin, TOKEN_PASTED)
    await instagram.backdateForChecks(8 * 86_400_000)
    during('/refresh_access_token', () => instagram.connectWithToken(otherAdmin, TOKEN_OTHER))
    await saidTo(instagram.refreshFeed())
    raced = await settingsRow()
    ok(open(raced.accessTokenEncrypted, TOKEN_PURPOSE) === TOKEN_OTHER && raced.accountId === OTHER_ID && raced.accountUsername === 'other.paws' && raced.connectedBy === otherAdmin.id && raced.lastError === null && Date.now() - (raced.tokenIssuedAt?.getTime() ?? 0) < 60_000, 'another account connected while a token was being renewed keeps its own token: the first account\'s renewed one is dropped')
    ok((await cacheRows())[0]?.profile.username === 'other.paws' && (await blockData({}))?.profile.username === 'other.paws', 'and the feed is the new account\'s, read by a read of its own')

    // --- A pin made while the feed is being read ------------------------------------------------
    await instagram.disconnect(admin)
    await instagram.connectWithToken(admin, TOKEN_PASTED)
    await instagram.backdateForChecks(2 * 3_600_000)
    during('/me/media', () => instagram.setPinnedPosts(['1040']))
    await instagram.refreshFeed()
    ok(idsOf((await instagram.listRecentPosts()).slice(0, 1)) === '1040' && (await cacheRows())[0].pinnedPosts.some((item) => item.id === '1040'), 'an older post pinned while the feed was being read is still in the feed after that read')
    fake.nameless = true
    await instagram.refreshFeed()
    ok(!idsOf(await instagram.listRecentPosts()).includes('1040') && (await settingsRow()).pinnedIds.join() === '1040', 'a pinned post that Instagram no longer names the owner of is left out, as it would be refused when pinning')
    fake.nameless = false
    await instagram.refreshFeed()
    ok(idsOf((await instagram.listRecentPosts()).slice(0, 1)) === '1040', 'and is back when Instagram names its owner again')
    await instagram.disconnect(admin)

    // --- The activity log ----------------------------------------------------------------------
    const entries = note(await activity())
    ok(isEqual(entries.map((entry) => entry.action), [
      'instagram-feed.keys.update',
      'instagram-feed.account.authorize',
      'instagram-feed.account.connect',
      'instagram-feed.pins.update',
      'instagram-feed.feed.refresh',
      'instagram-feed.account.connect',
      'instagram-feed.account.disconnect',
    ]), `each change is logged once, and a refused or repeated one is not: ${entries.map((entry) => entry.action).join()}`)
    ok(revalidated === 5, `each change that visitors can see (two connections, the pins, a refresh, the disconnect) asks the site to redraw its pages, and a refused or repeated one does not: ${revalidated}`)
    ok(entries.every((entry) => entry.area === 'plugins' && (entry.actorId === admin.id || entry.actorId === editor.id)) && entries[3].actorId === editor.id && entries[4].actorId === editor.id, 'under Plugins, by the person who did it')
    ok(isEqual(entries[0].fields, ['app ID', 'app secret']) && isEqual(entries[2].fields, ['account', 'access token']) && isEqual(entries[3].fields, ['pinned posts']) && isEqual(entries[6].fields, ['account', 'access token', 'pinned posts']), 'entries name what changed, never a value')
    ok(entries[2].summary === 'Connected the Instagram account @happy.paws' && entries[3].summary === 'Pinned 3 Instagram posts to the start of the feed' && entries[5].summary === 'Connected the Instagram account @happy.paws with an access token' && entries[6].summary === 'Disconnected the Instagram account @happy.paws', `summaries: ${entries.map((entry) => entry.summary).join(' | ')}`)

    // --- Nothing secret, anywhere --------------------------------------------------------------
    const rows = JSON.stringify([await settingsRow(), await cacheRows()])
    const everything = [...seen, ...logged, rows].join('\n')
    const leaked = NEVER_SHOWN.filter((secret) => everything.includes(secret))
    // Named by position: the message of a failed check must not repeat what leaked.
    ok(leaked.length === 0, `a token, the app secret or an Instagram API address reached a view, a feed, an error, the activity log, a row or the server log (items ${leaked.map((secret) => NEVER_SHOWN.indexOf(secret)).join()} of NEVER_SHOWN)`)
    ok(!loggedSomethingElse, 'only text is logged, never an error object')
    const CODES_ONLY = /^instagram-feed: the "[a-z-]+" call to Instagram failed: Error: status (\d+|-), code (\d+|-), subcode (\d+|-), thrown [A-Za-z-]+$/
    const odd = logged.filter((line) => !CODES_ONLY.test(line))
    ok(logged.length >= 6 && odd.length === 0, `failed calls are logged as the step, the status and Instagram's numeric codes, nothing else (${logged.length} lines; ${odd.length} others, the first is ${odd[0]?.length ?? 0} characters long)`)
    ok(logged.some((line) => line.endsWith('thrown TypeError')) && logged.some((line) => line.includes('status 400, code 190')), 'a thrown error is logged by its name, a refusal by its code')
  } finally {
    console.error = realConsoleError
    provideHost(realHost)
    instagram.setInstagramFetchForChecks(null)
    instagram.setPageWaitForChecks(null)
    if (!hadReact) delete globals.React
    await cleanUp()
  }
})

await check('small rules from the security review: an archived page cannot be unpublished, an image in an email template is in use, form responses are routed only by people who may see them', async () => {
  const placeholder = () => s3Settings({ S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'your-access-key-id', S3_SECRET_ACCESS_KEY: 'your-secret-access-key' } as unknown as NodeJS.ProcessEnv)
  let keyError = ''
  try {
    placeholder()
  } catch (error) {
    keyError = String(error)
  }
  ok(/placeholders/.test(keyError), 'the example file\'s storage key placeholders are refused')
  const devKeys = { S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'GK0123456789abcdef01234567', S3_SECRET_ACCESS_KEY: '0123456789abcdef'.repeat(4) }
  const tryKeys = (env: Record<string, string>) => {
    try {
      s3Settings(env as unknown as NodeJS.ProcessEnv)
      return ''
    } catch (error) {
      return String(error)
    }
  }
  ok(/development keys/.test(tryKeys({ ...devKeys, NODE_ENV: 'production', S3_ENDPOINT: 'https://storage.example.com' })) && /development keys/.test(tryKeys({ ...devKeys, NODE_ENV: 'production' })), 'production refuses the development storage keys')
  ok(tryKeys({ ...devKeys, NODE_ENV: 'production', S3_ENDPOINT: 'http://localhost:9000' }) === '' && tryKeys({ ...devKeys, S3_ENDPOINT: 'https://storage.example.com' }) === '', 'except for storage on this machine; development is unchanged')

  const page = await savePageDetails(null, { title: 'Archive me', slug: 'archive-me' })
  await publishPage(page.id, { root: { props: {} }, zones: {}, content: [{ type: 'TextSection', props: { id: 'a', heading: 'Archive me' } }] })
  await archivePage(page.id)
  ok(/archived/.test(await userError(unpublishPage(page.id))), 'an archived page is read-only')
  ok(/not found/i.test(await userError(unpublishPage(987654))), 'a missing page is still "not found"')
  await restorePage(page.id)
  await unpublishPage(page.id)
  await archivePage(page.id)
  await deletePage(page.id)

  // "Email new responses to" decides who receives personal data.
  const stored = { settings: { notifyEmail: 'team@example.test' } } as Parameters<typeof forms.assertMayRouteResponses>[2]
  const refused = (role: Parameters<typeof forms.assertMayRouteResponses>[0], input: unknown, before: typeof stored) => {
    try {
      forms.assertMayRouteResponses(role, input, before)
      return false
    } catch (error) {
      return error instanceof ValidationError && 'settings.notifyEmail' in error.fieldErrors
    }
  }
  ok(refused('developer', { settings: { notifyEmail: 'me@developer.test' } }, stored) && refused('developer', { name: 'New', settings: { notifyEmail: 'me@developer.test' } }, null), 'a developer cannot send responses to an address')
  ok(!refused('developer', { settings: { notifyEmail: ' Team@Example.test ' } }, stored) && !refused('developer', { settings: { notifyEmail: '' } }, stored) && !refused('developer', { name: 'Only the name' }, stored), 'unchanged, cleared or untouched is fine')
  ok(!refused('admin', { settings: { notifyEmail: 'new@example.test' } }, stored) && !refused('editor', { settings: { notifyEmail: 'new@example.test' } }, stored), 'admins and editors may')
})

await check('email changes: yourself with your password and a link to the new address (the old one is told), confirmed once; an admin at once with notices to both; addresses stay unique; the two emails need their links', async () => {
  const email = 'mover@example.test'
  const password = 'mover-password-123'
  const { id } = await createUser({ email, name: 'Mo Ver', password, role: 'editor' })
  const auth = await getAuth()
  const inbox: EmailMessage[] = []
  const sender = { send: async (message: EmailMessage) => void inbox.push(message) }
  const tokenIn = (message: EmailMessage) => /token=([A-Za-z0-9_-]{43})/.exec(message.text)?.[1] ?? ''

  // Checks first: password, a real and different address that nobody uses, and the site must email.
  ok(/cannot send email/.test(await userError(requestEmailChange(id, { email: 'new@example.test', password }, null))), 'without email: ask an admin')
  ok((await fieldErrors(requestEmailChange(id, { email: 'new@example.test', password: 'wrong-password-1' }, sender))).password, 'the current password is required')
  ok((await fieldErrors(requestEmailChange(id, { email: 'not an email', password }, sender))).email, 'a real address')
  ok((await fieldErrors(requestEmailChange(id, { email: email.toUpperCase(), password }, sender))).email, 'a different address')
  ok((await fieldErrors(requestEmailChange(id, { email: process.env.SEED_ADMIN_EMAIL!, password }, sender))).email, 'nobody else may have it')
  ok(inbox.length === 0, 'nothing sent for refused requests')

  // A request: the link goes to the new address, a notice to the old one; nothing changes yet.
  const first = await requestEmailChange(id, { email: 'Mover.New@Example.test', password }, sender)
  ok(first.email === 'mover.new@example.test', 'stored in lower case')
  ok(inbox.length === 2 && inbox[0].to === 'mover.new@example.test' && tokenIn(inbox[0]), 'a confirmation link to the new address')
  ok(inbox[1].to === email && inbox[1].text.includes('mover.new@example.test') && !tokenIn(inbox[1]), 'a notice without the link to the old address')
  ok((await listUsers()).find((u) => u.id === id)?.email === email, 'nothing changes before it is confirmed')
  ok((await pendingEmailChange(id))?.email === 'mover.new@example.test', 'the change waits')
  const stored = (await db.select().from(t.verifications)).filter((row) => row.identifier.startsWith('email-change:'))
  ok(stored.length === 1 && !stored[0].identifier.includes(tokenIn(inbox[0])), 'one pending change, its token stored as a hash')

  // A second request cancels the first link.
  const firstToken = tokenIn(inbox[0])
  await requestEmailChange(id, { email: 'mover.second@example.test', password }, sender)
  const secondToken = tokenIn(inbox[2])
  ok(!(await emailChangeFor(firstToken)) && (await emailChangeFor(secondToken))?.email === 'mover.second@example.test', 'a new request cancels the older link')

  // Confirming: once; then the new address signs in and the old one does not.
  const oldAddressReset = new URL((await createResetLink(id)).url).searchParams.get('token')!
  const changed = await confirmEmailChange(secondToken)
  ok(changed.from === email && changed.to === 'mover.second@example.test', 'confirmed')
  ok(!(await isResetTokenValid(oldAddressReset)), 'a reset link sent to the old address stops working')
  ok(/expired or was already used/.test(await userError(confirmEmailChange(secondToken))), 'a link works once')
  ok((await auth.api.signInEmail({ body: { email: 'mover.second@example.test', password }, headers: ip(98) })).user.id === id, 'signs in with the new address')
  ok((await authCode(auth.api.signInEmail({ body: { email, password }, headers: ip(98) }))) !== '', 'not with the old one')
  ok(!(await pendingEmailChange(id)), 'nothing pending any more')

  // Expired and cancelled links.
  await requestEmailChange(id, { email: 'mover.third@example.test', password }, sender)
  const third = tokenIn(inbox[inbox.length - 2])
  await db.update(t.verifications).set({ expiresAt: new Date(Date.now() - 1000) }).where(like(t.verifications.identifier, 'email-change:%'))
  ok(!(await emailChangeFor(third)) && /expired/.test(await userError(confirmEmailChange(third))), 'an expired link does nothing')
  await requestEmailChange(id, { email: 'mover.fourth@example.test', password }, sender)
  await cancelEmailChange(id)
  ok(!(await pendingEmailChange(id)), 'cancelled')

  // An admin: at once, unique, and both addresses are told. The person's own form cannot do it.
  await updateUser(id, { name: 'Mo Ver', email: 'sneaky@example.test' }, { canChangeRole: false })
  ok((await listUsers()).find((u) => u.id === id)?.email === 'mover.second@example.test', 'the name form ignores an email')
  ok((await fieldErrors(updateUser(id, { name: 'Mo Ver', email: process.env.SEED_ADMIN_EMAIL! }, { canChangeRole: true }))).email, 'an admin cannot pick a taken address')
  ok((await fieldErrors(updateUser(id, { name: 'Mo Ver', email: '' }, { canChangeRole: true }))).email, 'or an empty one')
  const unchanged = await updateUser(id, { name: 'Mo Ver', email: 'MOVER.second@example.test' }, { canChangeRole: true })
  ok(unchanged.email === null, 'the same address in other case is no change')
  const byAdmin = await updateUser(id, { name: 'Mo Ver', email: 'mover.admin@example.test' }, { canChangeRole: true })
  ok(byAdmin.email?.from === 'mover.second@example.test' && byAdmin.email.to === 'mover.admin@example.test', 'changed at once')
  const before = inbox.length
  ok((await sendEmailChangeNotice({ name: 'Mo Ver' }, byAdmin.email!, 'Ad Min', [byAdmin.email!.from, byAdmin.email!.to], sender)) === 2, 'both addresses are told')
  ok(inbox.slice(before).every((message) => message.text.includes('Ad Min')), 'who asked for it')

  // The two emails: the confirmation must carry {{confirmLink}}, which no other email may use.
  ok(validateTemplate(DEFAULT_TEMPLATES['email-change'], 'email-change').ok && validateTemplate(DEFAULT_TEMPLATES['email-changed'], 'email-changed').ok, 'the built-in emails are valid')
  const missing = validateTemplate({ root: { props: { subject: 'Hi' } }, content: [{ type: 'Text', props: { text: 'No link' } }] }, 'email-change')
  ok(!missing.ok && missing.errors.some((e) => /confirmLink/.test(e)), 'a confirmation must contain {{confirmLink}}')
  ok(!validateTemplate({ root: { props: { subject: 'Hi' } }, content: [{ type: 'Button', props: { label: 'Go', url: '{{confirmLink}}' } }] }, 'email-changed').ok, 'the notice cannot carry the link')

  await removeAccount(id)
})

await check('deleting accounts: your own request closes it at once and deletes it after 30 days (an admin can restore it); every deletion anonymises the activity log, removes the picture and counters, and leaves other people alone', async () => {
  const owner = (await listUsers()).find((u) => u.role === 'admin' && !u.archivedAt)!
  const ownerActor = { id: owner.id, name: owner.name, role: owner.role }
  const email = 'leaver@example.test'
  const password = 'leaver-password-123'
  const { id } = await createUser({ email, name: 'Lee Ver', password, role: 'editor' })
  const auth = await getAuth()

  // History about them: their own entries, an admin's entry about them, a failed sign-in on them (with
  // an address), then a rename, so their entries carry two names. Another person shares the old name.
  const twin = await createUser({ email: 'twin@example.test', name: 'Lee Ver', password, role: 'editor' })
  await recordActivity({ actor: { id, name: 'Lee Ver', role: 'editor' }, action: 'pet.update', area: 'pets', summary: 'Updated the pet “Rex”', subject: { id: 42, label: 'Rex' }, fields: ['name'], client: '203.0.113.7' })
  await recordActivity({ actor: ownerActor, action: 'user.create', area: 'users', summary: 'Added the account “Lee Ver” as Editor', subject: { id, label: 'Lee Ver' } })
  await recordActivity({ actor: null, action: 'auth.sign-in-failed', area: 'sign-in', summary: 'Failed sign-in to the account “Lee Ver” (wrong password)', subject: { id, label: 'Lee Ver' }, client: '198.51.100.9' })
  await updateUser(id, { name: 'Lee Renamed' }, { canChangeRole: false })
  await recordActivity({ actor: { id, name: 'Lee Renamed', role: 'editor' }, action: 'page.update', area: 'pages', summary: 'Saved a draft of “About”', client: '203.0.113.7' })
  await recordActivity({ actor: { id: twin.id, name: 'Lee Ver', role: 'editor' }, action: 'pet.update', area: 'pets', summary: 'Updated the pet “Lee Ver”', subject: { id: 43, label: 'Lee Ver' } })
  const signedIn = withCookies(ip(99), (await auth.api.signInEmail({ body: { email, password }, headers: ip(99), returnHeaders: true })).headers)
  const picture = await saveAvatar(id, await sharp({ create: { width: 20, height: 20, channels: 3, background: '#0a0' } }).png().toBuffer(), { x: 0, y: 0, size: 20 })
  await consumeAttempt(`chpw:${id}`, PASSWORD_CHANGE_RULE)

  // Asking: the password, not the last admin; then closed at once with a date.
  ok((await fieldErrors(requestOwnDeletion(id, { password: 'wrong-password-12' }))).password, 'the password is checked')
  // The last active admin cannot delete their own account: made certain here (other admins are made
  // editors for the moment), not left to whoever happens to be an admin at this point of the run.
  const otherAdmins = (await listUsers()).filter((u) => u.role === 'admin' && !u.archivedAt && u.id !== owner.id)
  for (const other of otherAdmins) await updateUser(other.id, { name: other.name, role: 'editor' }, { canChangeRole: true })
  ok(/last admin/.test(await userError(requestOwnDeletion(owner.id, { password: process.env.SEED_ADMIN_PASSWORD! }))), 'the last admin cannot delete their account')
  ok(!(await listUsers()).find((u) => u.id === owner.id)?.archivedAt, 'and stays active')
  // Two admins asking at the same moment: exactly one gets through, one admin stays.
  await updateUser(twin.id, { name: 'Lee Ver', role: 'admin' }, { canChangeRole: true })
  const both = await Promise.allSettled([requestOwnDeletion(owner.id, { password: process.env.SEED_ADMIN_PASSWORD! }), requestOwnDeletion(twin.id, { password })])
  ok(both.filter((r) => r.status === 'fulfilled').length === 1, 'two admins deleting themselves at once: only one gets through')
  ok((await listUsers()).filter((u) => u.role === 'admin' && !u.archivedAt).length === 1, 'one active admin remains')
  for (const user of await listUsers()) if (user.deleteAfter && (user.id === owner.id || user.id === twin.id)) await restoreUser(user.id)
  await updateUser(twin.id, { name: 'Lee Ver', role: 'editor' }, { canChangeRole: true })
  for (const other of otherAdmins) await updateUser(other.id, { name: other.name, role: 'admin' }, { canChangeRole: true })
  const asked = await requestOwnDeletion(id, { password })
  const days = (asked.deleteAfter.getTime() - Date.now()) / 86_400_000
  ok(days > DELETION_GRACE_DAYS - 0.01 && days <= DELETION_GRACE_DAYS, `deleted in ${DELETION_GRACE_DAYS} days`)
  const listed = (await listUsers()).find((u) => u.id === id)!
  ok(listed.archivedAt && listed.deleteAfter, 'closed now, with its date')
  ok(!(await auth.api.getSession({ headers: signedIn })), 'signed out everywhere')
  ok((await authCode(auth.api.signInEmail({ body: { email, password }, headers: ip(99) }))) === 'ACCOUNT_ARCHIVED', 'cannot sign in')

  // An admin can restore it (cancelling the deletion), and the person can ask again.
  await restoreUser(id)
  ok(!(await listUsers()).find((u) => u.id === id)?.deleteAfter, 'restoring cancels the deletion')
  await requestOwnDeletion(id, { password })
  ok((await purgeDueDeletions()) === 0 && (await listUsers()).some((u) => u.id === id), 'nothing is deleted before its date')

  // After the 30 days: deleted, and the log is anonymised.
  ok((await purgeDueDeletions(new Date(Date.now() + (DELETION_GRACE_DAYS + 1) * 86_400_000))) === 1, 'deleted on its date')
  ok(!(await listUsers()).some((u) => u.id === id), 'the account is gone')
  ok(!(await getStorage().then((s) => s.exists(picture.replace('/media/', '')))), 'its picture is gone')
  ok((await db.select().from(t.rateLimits).where(like(t.rateLimits.key, `%${id}%`))).length === 0, 'its attempt counters are gone')
  const log = await db.select().from(t.activityLog)
  const mentions = (row: (typeof log)[number]) => [row.actorName, row.subjectLabel, row.summary].some((text) => text?.includes('Lee Renamed'))
  ok(!log.some((row) => row.actorId === id || row.subjectId === id), 'no entry points at the account any more')
  ok(!log.some(mentions), 'their newer name is nowhere in the log')
  // Earlier checks deleted accounts too: find this person's label from their own entry.
  const label = log.find((row) => row.action === 'pet.update' && row.summary === 'Updated the pet “Rex”' && row.actorName?.startsWith('Deleted user'))?.actorName
  const theirs = log.filter((row) => label && (row.actorName === label || row.subjectLabel === label))
  ok(label && theirs.length === 5, `their entries carry one anonymous label: ${label} (${theirs.length} entries)`)
  ok(new Set(theirs.map((row) => (row.actorName === label ? row.actorId : row.subjectId))).size === 1, 'and one id that links to nothing, so they still group together')
  ok(theirs.every((row) => row.client === null), 'their client addresses are cleared')
  ok(theirs.some((row) => row.action === 'pet.update' && row.summary === 'Updated the pet “Rex”' && (row.fields ?? []).includes('name')), 'what was done stays')
  ok(theirs.some((row) => row.action === 'user.create' && row.summary === `Added the account “${label}” as Editor`), 'names inside summaries are replaced')
  ok(theirs.some((row) => row.action === 'auth.sign-in-failed' && !row.summary.includes('Lee Ver')), 'including under their older name')
  ok(theirs.some((row) => row.action === 'user.delete' && row.actorId === null && row.summary.includes(label!)), 'the automatic deletion is logged without the name')
  const twinRows = log.filter((row) => row.actorId === twin.id)
  ok(twinRows.length === 1 && twinRows[0].actorName === 'Lee Ver' && twinRows[0].summary === 'Updated the pet “Lee Ver”', 'someone else with the same name is untouched')

  // An admin's deletion anonymises the same way.
  await archiveUser(twin.id, { by: owner.id })
  const ghost = await deleteUser(twin.id)
  const after = await db.select().from(t.activityLog).where(eq(t.activityLog.actorId, ghost.id))
  ok(after.length === 1 && after[0].actorName === ghost.label && !after[0].summary.includes('Lee Ver'), 'an admin deletion anonymises too')

  ok(validateTemplate(DEFAULT_TEMPLATES['account-deletion'], 'account-deletion').ok, 'the Account deletion email is valid')
})

await check('confirmed emails: new accounts start unconfirmed and cannot change anything until they confirm (only while the site can send email); the link, an accepted invite or a confirmed change confirm; an admin email change unconfirms', async () => {
  const inbox: EmailMessage[] = []
  const sender = { send: async (message: EmailMessage) => void inbox.push(message) }
  const tokenIn = (message: EmailMessage) => /token=([A-Za-z0-9_-]{43})/.exec(message.text)?.[1] ?? ''
  const verified = async (id: string) => (await listUsers()).find((u) => u.id === id)!.emailVerified

  const { id } = await createUser({ email: 'confirmme@example.test', name: 'Con Firm', password: 'confirm-password-1', role: 'editor' })
  ok(!(await verified(id)), 'a new account starts unconfirmed')
  ok(await needsEmailConfirmation({ emailVerified: false }, true), 'unconfirmed and the site can email: changes wait')
  ok(!(await needsEmailConfirmation({ emailVerified: false }, false)), 'without email the rule is paused (nobody could confirm)')
  ok(!(await needsEmailConfirmation({ emailVerified: true }, true)), 'confirmed: nothing waits')
  ok(!(await needsEmailConfirmation({}, true)), 'sessions without the field count as confirmed')

  // The link: to the current address, once.
  ok(/cannot send email/.test(await userError(requestEmailVerification(id, null))), 'no link without email')
  const asked = await requestEmailVerification(id, sender)
  ok(asked.email === 'confirmme@example.test' && inbox.at(-1)?.to === 'confirmme@example.test' && /Confirm your email/.test(inbox.at(-1)!.subject), 'a "Confirm your email" link to their address')
  const token = tokenIn(inbox.at(-1)!)
  const page = await emailChangeFor(token)
  ok(page?.email === 'confirmme@example.test' && page.isChange === false, 'the page knows it is a confirmation, not a change')
  const done = await confirmEmailChange(token)
  ok(done.from === done.to && (await verified(id)), 'confirmed, same address')
  ok(/expired or was already used/.test(await userError(confirmEmailChange(token))), 'a link works once')
  ok(/already confirmed/.test(await userError(requestEmailVerification(id, sender))), 'nothing to confirm twice')

  // An admin's new address is not confirmed; confirming a change confirms it.
  await updateUser(id, { name: 'Con Firm', email: 'confirm.admin@example.test' }, { canChangeRole: true })
  ok(!(await verified(id)), 'an admin email change unconfirms')
  await requestEmailChange(id, { email: 'confirm.self@example.test', password: 'confirm-password-1' }, sender)
  const changeToken = tokenIn(inbox.find((m) => m.to === 'confirm.self@example.test')!)
  await confirmEmailChange(changeToken)
  ok(await verified(id), 'confirming a change confirms the new address')

  // An accepted invite confirms.
  const invited = await createUser({ email: 'confirm.invite@example.test', name: 'In Vite', role: 'editor', invite: true })
  const invite = await sendInvite(invited.id, 'Ad Min', null)
  await acceptInvite({ token: new URL(invite.url).searchParams.get('token')!, password: 'invited-password-9' })
  ok(await verified(invited.id), 'accepting an invite confirms the address')

  ok(validateTemplate(DEFAULT_TEMPLATES['email-verify'], 'email-verify').ok, 'the Confirm your email email is valid')
  await removeAccount(id)
  await removeAccount(invited.id)
})

await check('sample content: example pets and an About page are added once, never next to real pets, and taken out again', async () => {
  const removed = await removeSampleContent()
  void removed
  const realPets = (await queryPets({ includeUnlisted: true, limit: 1 })).totalDocs
  if (realPets === 0) {
    const added = await addSamplePets()
    ok(added > 0 && (await hasSampleContent()), `added ${added} example pets`)
    ok((await addSamplePets()) === 0, 'running it again adds nothing')
    await addSampleAboutPage()
    ok((await removeSampleContent()).pets === added && !(await hasSampleContent()), 'all taken out again')
  } else {
    ok((await addSamplePets()) === 0 && !(await hasSampleContent()), 'never next to real pets')
  }
})

await check('sample content: removing it never deletes a real pet with a sample name or an About page someone changed', async () => {
  await removeSampleContent()
  // Real pets that share a sample's name: one with its own photo, one with a placeholder made for
  // another pet. Neither is a sample.
  const own = await saveUpload({ data: png, alt: 'Bella on the sofa' })
  const borrowed = await saveUpload({ data: png, alt: 'Placeholder picture for Bella' })
  const bella = await savePet(null, { name: 'Bella', species: 'cat', photoIds: [own.id] })
  const max = await savePet(null, { name: 'Max', species: 'dog', photoIds: [borrowed.id] })
  try {
    ok(!(await hasSampleContent()), 'real pets with sample names are not samples')
    ok((await removeSampleContent()).pets === 0, 'nothing to remove')
    ok(!!(await getPetById(bella.id)) && !!(await getPetById(max.id)), 'both pets are still there')
    ok((await listMedia({ search: 'Bella', limit: 100 })).docs.filter((m) => m.id === own.id || m.id === borrowed.id).length === 2, 'and their photos')
    ok((await addSamplePets()) === 0, 'no samples are added next to them')
  } finally {
    await deletePet(bella.id)
    await deletePet(max.id)
    await removeUpload(own.id)
    await removeUpload(borrowed.id)
  }

  // The About page: only the untouched sample goes. Skipped when the site has a page at /about.
  if (!(await listPages()).some((page) => page.slug === 'about')) {
    await addSampleAboutPage()
    const about = (await listPages()).find((page) => page.slug === 'about')!
    const layout = structuredClone((await getPageById(about.id))!.puckDraft) as { content: Array<{ props: Record<string, unknown> }> }
    layout.content[0].props.body = 'Our own story, written by the shelter.'
    await saveDraft(about.id, layout)
    await publishPage(about.id)
    await removeSampleContent()
    ok(!!(await getPageById(about.id)), 'an About page someone changed stays')
    await archivePage(about.id)
    await deletePage(about.id)

    await addSampleAboutPage()
    const fresh = (await listPages()).find((page) => page.slug === 'about')!
    await removeSampleContent()
    ok(!(await getPageById(fresh.id)), 'the untouched sample About page goes')
  }
})

// FK enforcement is on (SQLite needs a pragma)
await check('AI assistant keys: off unless the server turns them on; made with the password by admins, editors and developers (not audit); only a hash is stored; a key never signs in, is checked on every call, and never outlives a password reset, an archive, a two-factor reset or the right to hold one; the assistant\'s ceiling is fixed; the log says "via an AI assistant"', async () => {
  const mk = async (name: string, role: Role, password = `${name}-password-1`) => {
    const email = `${name}@example.test`
    const created = await createUser({ email, name: `Key ${name}`, password, role })
    return { user: { id: created.id, email, name: `Key ${name}`, role, twoFactorEnabled: false, signInMethod: 'password', emailVerified: true } as SessionUser, password }
  }
  const { db, t } = await getDatabase()
  const rowsOf = async (userId: string) => db.select().from(t.apikeys).where(eq(t.apikeys.referenceId, userId))
  const keyFor = async (who: Awaited<ReturnType<typeof mk>>, name = 'Key') => (await createAgentKey(who.user, { name, password: who.password })).key

  const adminA = await mk('agent-admin', 'admin')
  const editorA = await mk('agent-editor', 'editor')
  const auditA = await mk('agent-audit', 'audit')
  try {
    // Off by default: whoever runs the server turns it on.
    setAgentSwitchForChecks(false)
    ok(/^not found\.$/i.test(await userError(createAgentKey(adminA.user, { name: 'Laptop', password: adminA.password }))), 'with the switch off no key can be made, and the answer does not say the feature exists')
    setAgentSwitchForChecks(true)

    // Making one: the password, the name, the expiry, who may.
    const missing = await fieldErrors(createAgentKey(adminA.user, {}))
    ok(missing.name && missing.password, `name and password are required: ${JSON.stringify(missing)}`)
    ok((await fieldErrors(createAgentKey(adminA.user, { name: 'Laptop', password: 'wrong-password-123' }))).password, 'a wrong password is refused')
    ok((await fieldErrors(createAgentKey(adminA.user, { name: 'Laptop', password: adminA.password, expiresInDays: 400 }))).expiresInDays, 'at most a year')
    ok(/role cannot/i.test(await userError(createAgentKey(auditA.user, { name: 'Laptop', password: auditA.password }))), 'audit cannot make keys')
    const made = await createAgentKey(adminA.user, { name: 'Laptop', password: adminA.password, expiresInDays: 30 })
    ok(made.key.startsWith('pa_') && made.key.length >= 40, `a recognisable, long key: ${made.key.length} characters`)
    ok(made.info.start !== null && made.key.startsWith(made.info.start), 'the first characters are kept to tell keys apart')
    const [stored] = await rowsOf(adminA.user.id)
    ok(stored!.key !== made.key && !JSON.stringify(stored).includes(made.key), 'only a hash of the key is stored')
    ok(stored!.rateLimitEnabled === false && isEqual(toolsOf(stored!.permissions), []), 'the plugin\'s counters are off and no tool is allowed yet')
    ok(Math.abs(stored!.expiresAt!.getTime() - Date.now() - 30 * 86_400_000) < 120_000, 'it expires in 30 days')
    ok(!JSON.stringify(await listAgentKeys(adminA.user.id)).includes(made.key), 'the list never shows the key')
    ok((await fieldErrors(createAgentKey(adminA.user, { name: 'laptop', password: adminA.password }))).name, 'a name is used once per person, whatever its case')
    ok((await createAgentKey(editorA.user, { name: 'Editor laptop', password: editorA.password })).info.name === 'Editor laptop', 'editors can make keys')
    for (let i = 2; i <= 10; i++) await keyFor(adminA, `Key ${i}`)
    ok(/up to 10/i.test(await userError(createAgentKey(adminA.user, { name: 'One too many', password: adminA.password }))), 'ten keys at most')

    // Checking one: the person behind it, nothing else, and everything alike when it is wrong.
    const verified = await verifyAgentKey(made.key)
    ok(verified?.user.id === adminA.user.id && verified.user.signInMethod === 'agent' && verified.key.name === 'Laptop', 'a good key gives its person, as an agent')
    ok((await verifyAgentKey(made.key + 'x')) === null && (await verifyAgentKey('pa_' + 'a'.repeat(48))) === null && (await verifyAgentKey('not-a-key')) === null, 'a changed, made-up or foreign key gives nothing')
    // A well-formed key nobody made is refused without a trace in the log (the plugin logs every key it refuses).
    const logged: unknown[][] = []
    const originals = { error: console.error, warn: console.warn, log: console.log }
    console.error = (...args: unknown[]) => void logged.push(args)
    console.warn = (...args: unknown[]) => void logged.push(args)
    console.log = (...args: unknown[]) => void logged.push(args)
    try {
      for (let i = 0; i < 5; i++) await verifyAgentKey('pa_' + 'b'.repeat(47) + String(i))
    } finally {
      Object.assign(console, originals)
    }
    ok(logged.length === 0, `guessing keys leaves nothing in the server log: ${JSON.stringify(logged).slice(0, 160)}`)
    const [expired] = await rowsOf(editorA.user.id)
    await db.update(t.apikeys).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(t.apikeys.id, expired!.id))
    ok((await verifyAgentKey((await keyFor(editorA, 'Second')))) !== null, 'another key of the same person still works')
    ok((await listAgentKeys(editorA.user.id)).find((k) => k.id === expired!.id)?.expired === true, 'an expired key is marked as such')

    // The assistant's ceiling: a constant, narrowed per call, and never beyond it.
    ok(isEqual([...AGENT_CEILING], ['pets:view', 'pets:edit', 'pages:view', 'pages:edit', 'media:view', 'pluginContent:view', 'pluginContent:edit']), 'the ceiling is the agreed one')
    const as = (permissions: Permission[]) => ({ user: verified!.user, key: { id: verified!.key.id, name: verified!.key.name }, permissions: narrowToCeiling(permissions) })
    ok(isEqual([...narrowToCeiling(['pets:view', 'settings:edit', 'personalData:view', 'users:edit'])], ['pets:view']), 'what a tool asks for is cut down to the ceiling')
    await runAsAgent(as(['pets:view', 'settings:edit', 'personalData:view']), async () => {
      ok((await getSessionUser())?.id === adminA.user.id, 'during a call the signed-in person is the key\'s')
      ok((await requirePermission('pets:view')).id === adminA.user.id, 'a permission in the call passes')
      for (const permission of ['pets:edit', 'settings:edit', 'personalData:view', 'personalData:export', 'users:edit', 'media:edit', 'activity:view', 'plugins:edit', 'theme:edit'] as Permission[]) {
        ok(/not available to AI assistants/.test(await userError(requirePermission(permission))), `${permission} is refused`)
      }
      ok(/not available to AI assistants/.test(await userError(requireUser())), 'a person\'s own account is refused')
    })
    ok(currentAgentCall() === null, 'outside a call there is no agent')

    // It says so in the log, in plain words.
    const label = 'Updated the pet “Keyed”'
    await runAsAgent(as(['pets:view']), () => recordActivity({ actor: verified!.user, action: 'pet.update', area: 'pets', summary: label }))
    await recordActivity({ actor: verified!.user, action: 'pet.update', area: 'pets', summary: 'Updated the pet “By hand”' })
    const log = await listActivity({ id: adminA.user.id, all: true }, {})
    const viaEntry = log.entries.find((e) => e.summary === label)
    ok(viaEntry?.via === `agent:${made.info.id}` && viaEntry.viaLabel === 'Laptop', 'an entry made through a key names the key')
    ok(log.entries.find((e) => e.summary === 'Updated the pet “By hand”')?.via === null, 'an entry made by a person does not')
    ok(viaText(viaEntry!.via, viaEntry!.viaLabel) === 'via an AI assistant (Laptop)' && viaText(null, null) === null && !/mcp/i.test(viaText('agent:1', 'x') ?? ''), 'the words are plain: "via an AI assistant"')
    const csv = (await exportActivityCsv({ id: adminA.user.id, all: true })).csv
    ok(csv.includes('Made through') && csv.includes('An AI assistant (Laptop)'), 'the CSV says so too')

    // A key never signs anyone in, and the plugin's own endpoints are closed.
    const route = await import('../src/app/api/auth/[...all]/route')
    const headers = { 'x-api-key': made.key, authorization: `Bearer ${made.key}`, origin: 'http://localhost:3000', 'x-forwarded-for': '192.0.2.71', 'content-type': 'application/json' }
    const session = await route.GET(new Request('http://localhost:3000/api/auth/get-session', { headers }))
    ok(!(await session.json())?.user, 'a key is not a session')
    ok((await route.GET(new Request('http://localhost:3000/api/auth/api-key/list', { headers }))).status === 404, 'the plugin\'s list endpoint is closed')
    ok((await route.POST(new Request('http://localhost:3000/api/auth/api-key/create', { method: 'POST', headers, body: JSON.stringify({ name: 'x' }) }))).status === 404, 'the plugin\'s create endpoint is closed')

    // A key never outlives what it was made under.
    const gone = async (who: Awaited<ReturnType<typeof mk>>, key: string, what: string) => {
      ok((await rowsOf(who.user.id)).length === 0 && (await verifyAgentKey(key)) === null, `${what}: its keys are gone`)
    }
    const v1 = await mk('agent-v1', 'editor'), k1 = await keyFor(v1)
    await archiveUser(v1.user.id, { by: adminA.user.id })
    await gone(v1, k1, 'archiving')
    await restoreUser(v1.user.id)
    ok((await rowsOf(v1.user.id)).length === 0 && (await verifyAgentKey(k1)) === null, 'restoring does not bring a key back')
    const v2 = await mk('agent-v2', 'editor'), k2 = await keyFor(v2)
    await updateUser(v2.user.id, { name: v2.user.name, role: 'developer' }, { canChangeRole: true })
    ok((await verifyAgentKey(k2))?.user.role === 'developer', 'moving to another role that may hold keys keeps the key, with the new role')
    await updateUser(v2.user.id, { name: v2.user.name, role: 'audit' }, { canChangeRole: true })
    await gone(v2, k2, 'a role that may not hold keys')
    const v3 = await mk('agent-v3', 'editor'), k3 = await keyFor(v3)
    await resetPassword(v3.user.id, { password: 'brand-new-password-1' })
    await gone(v3, k3, 'an admin\'s new password')
    const v4 = await mk('agent-v4', 'editor'), k4 = await keyFor(v4)
    const link = await createResetLink(v4.user.id)
    await resetPasswordWithToken({ token: new URL(link.url).searchParams.get('token'), password: 'another-new-password-1' })
    await gone(v4, k4, 'a reset by link')
    const v5 = await mk('agent-v5', 'editor'), k5 = await keyFor(v5)
    await resetTwoFactor(v5.user.id)
    await gone(v5, k5, 'a two-factor reset')
    const v6 = await mk('agent-v6', 'editor'), k6 = await keyFor(v6)
    await forgetAgentKeys(v6.user.id)
    await gone(v6, k6, 'changing your own password')
    // If deleting it failed then, a key made before the latest password change is still refused.
    const v7 = await mk('agent-v7', 'editor'), k7 = await keyFor(v7)
    await db.update(t.accounts).set({ updatedAt: new Date(Date.now() + 5000) }).where(and(eq(t.accounts.userId, v7.user.id), eq(t.accounts.providerId, 'credential')))
    ok((await rowsOf(v7.user.id)).length === 1 && (await verifyAgentKey(k7)) === null, 'a key older than the password is refused even while its row is still there')
    // The backstop for the real thing: Better Auth changes the password, and only then is the key deleted.
    const v10 = await mk('agent-v10', 'editor'), k10 = await keyFor(v10)
    const betterAuth = await getAuth()
    const v10session = await betterAuth.api.signInEmail({ body: { email: 'agent-v10@example.test', password: v10.password }, headers: ip(72), returnHeaders: true })
    const v10cookie = v10session.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    await betterAuth.api.changePassword({ body: { currentPassword: v10.password, newPassword: 'changed-password-123', revokeOtherSessions: true }, headers: new Headers({ cookie: v10cookie }) })
    ok((await rowsOf(v10.user.id)).length === 1 && (await verifyAgentKey(k10)) === null, 'after Better Auth changes the password, the older key is refused even before the deletion runs')
    // Archived and about-to-be-deleted people do not count, with or without their keys.
    const v8 = await mk('agent-v8', 'editor'), k8 = await keyFor(v8)
    await db.update(t.users).set({ deleteAfter: new Date(Date.now() + 86_400_000) }).where(eq(t.users.id, v8.user.id))
    ok((await verifyAgentKey(k8)) === null, 'someone asking to be deleted is not served')
    await db.update(t.users).set({ deleteAfter: null }).where(eq(t.users.id, v8.user.id))
    // Deleting the account removes the keys and the names typed on its entries.
    const v9 = await mk('agent-v9', 'editor'), k9 = await keyFor(v9, 'Gone soon')
    const v9call = { user: (await verifyAgentKey(k9))!.user, key: { id: (await rowsOf(v9.user.id))[0]!.id, name: 'Gone soon' }, permissions: narrowToCeiling(['pets:view']) }
    await runAsAgent(v9call, () => recordActivity({ actor: v9call.user, action: 'pet.update', area: 'pets', summary: 'Updated the pet “Soon forgotten”' }))
    await archiveUser(v9.user.id, { by: adminA.user.id })
    await deleteUser(v9.user.id)
    ok((await rowsOf(v9.user.id)).length === 0, 'deleting the account deletes its keys')
    const [after] = await db.select().from(t.activityLog).where(like(t.activityLog.summary, '%Soon forgotten%'))
    ok(after?.viaLabel === null && after?.via !== null, 'the entry stays, without the name of the key')
  } finally {
    setAgentSwitchForChecks(null)
  }
})

await check('AI assistant tools: the inventory is the agreed one; the gateway checks ticks, limits, permissions and size and cuts output to declared fields; pets, timeline and pages are drafts only; the block catalogue covers every field; a person\'s page draft and an assistant\'s are never folded together', async () => {
  setAgentSwitchForChecks(true)
  const { db, t } = await getDatabase()
  const mk = async (name: string, role: Role) => {
    const email = `${name}@example.test`
    const created = await createUser({ email, name: `Tool ${name}`, password: `${name}-password-1`, role })
    await db.update(t.users).set({ emailVerified: true }).where(eq(t.users.id, created.id))
    return { user: { id: created.id, email, name: `Tool ${name}`, role, twoFactorEnabled: false, signInMethod: 'password', emailVerified: true } as SessionUser, password: `${name}-password-1` }
  }
  const everyTool = toolInventory().map((tool) => tool.name)
  const keyOf = async (who: Awaited<ReturnType<typeof mk>>, tools: string[], name = 'Tools') => {
    const made = await createAgentKey(who.user, { name, tools, password: who.password }, new Set([...everyTool, 'site_check_spy', 'site_check_outside', 'site_check_draft', 'site_check_slow', 'site_check_linger']))
    return (await verifyAgentKey(made.key))!
  }
  const run = async (verified: Awaited<ReturnType<typeof keyOf>>, name: string, args: Record<string, unknown>) => callTool(verified, allTools().find((tool) => tool.name === name)!, args)
  const okData = (outcome: Awaited<ReturnType<typeof run>>) => {
    if (!outcome.ok) throw new Error(`expected a result: ${JSON.stringify(outcome)}`)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON read from a tool result
    return outcome.data as Record<string, any>
  }
  const photo = await saveUpload({ data: png, alt: 'Tool photo' })
  const admin = await mk('tool-admin', 'admin')
  const all = await keyOf(admin, everyTool, 'Everything')
  try {
    // The inventory: a new tool is a deliberate, reviewed change to this list.
    ok(
      isEqual(
        toolInventory().map((tool) => `${tool.name}:${tool.kind}`),
        [
          'site_list_pets:read', 'site_get_pet:read', 'site_create_pet_draft:draft', 'site_update_pet_draft:draft',
          'site_list_pet_timeline:read', 'site_add_pet_timeline_draft:draft', 'site_update_pet_timeline_draft:draft',
          'site_list_pages:read', 'site_get_page:read', 'site_create_page:draft', 'site_save_page_draft:draft', 'site_save_page_settings:draft',
          'site_list_blocks:read', 'site_list_media:read', 'site_get_media:read',
        ],
      ),
      `the tool inventory: ${toolInventory().map((tool) => tool.name).join(', ')}`,
    )
    ok(allTools().every((tool) => /^[a-z][a-z0-9_]{2,62}$/.test(tool.name) && tool.description.length >= 20 && tool.title.length <= 80), 'names, titles and descriptions are well-formed')
    ok(allTools().every((tool) => toolPermissions(tool).every((permission) => AGENT_CEILING.includes(permission as never))), 'every tool needs only permissions inside the ceiling')
    ok(!allTools().some((tool) => /publish|delete|archive|restore|unpublish|upload/.test(tool.name)), 'no tool publishes, deletes, archives, restores or uploads')
    ok(toolsFor({ tools: ['site_list_pets', 'no_such_tool'] }).map((tool) => tool.name).join() === 'site_list_pets', 'a key lists only the tools that exist and it ticks')

    // The gateway on a tool built for the check.
    const spy = defineTool({
      name: 'site_check_spy', title: 'Spy', group: 'Check', area: 'pets', kind: 'read', description: 'A tool the check builds to look at the gateway itself.',
      input: z.strictObject({ n: z.number().int().optional(), big: z.boolean().optional() }),
      output: z.object({ n: z.number().int(), pad: z.string().optional() }),
      async run(input: { n?: number; big?: boolean }) { return { n: input.n ?? 0, secret: 'must not leave', ...(input.big ? { pad: 'x'.repeat(300_000) } : {}) } as never },
    })
    const spyKey = await keyOf(admin, ['site_check_spy'], 'Spy')
    const viaGateway = (args: unknown) => callTool(spyKey, spy, args)
    const first = await viaGateway({ n: 3 })
    ok(first.ok && isEqual(first.data, { n: 3 }), `output keeps only the declared fields: ${JSON.stringify(first)}`)
    const unknownKey = await viaGateway({ n: 1, extra: true })
    ok(!unknownKey.ok && Object.keys(unknownKey.fieldErrors ?? {}).length > 0, `an unknown input key is a field error: ${JSON.stringify(unknownKey)}`)
    const tooLarge = await viaGateway({ big: true })
    ok(!tooLarge.ok && /too large/i.test(tooLarge.error), 'an answer over the cap is an error, never cut off')
    const notTicked = await callTool(await keyOf(admin, ['site_list_pets'], 'Narrow'), spy, {})
    ok(!notTicked.ok && /may not use/i.test(notTicked.error), 'a tool the key does not tick is refused')
    // Outside the ceiling: a draft tool on an area the ceiling leaves out.
    const outside = defineTool({ name: 'site_check_outside', title: 'Outside', group: 'Check', area: 'media', kind: 'draft', description: 'Needs media:edit, which no assistant has.', input: z.strictObject({}), output: z.object({}), async run() { return {} } })
    const outsideKey = await keyOf(admin, ['site_check_outside'], 'Outside')
    const refused = await callTool(outsideKey, outside, {})
    ok(!refused.ok && /not available to AI assistants/.test(refused.error), `a permission outside the ceiling is refused: ${JSON.stringify(refused)}`)
    // Per-minute limit of a draft tool (10), shared by every call of that tool.
    const draftSpy = defineTool({ name: 'site_check_draft', title: 'Draft spy', group: 'Check', area: 'pets', kind: 'draft', description: 'A draft tool the check builds to count calls.', input: z.strictObject({}), output: z.object({ ok: z.boolean() }), async run() { return { ok: true } } })
    const draftKey = await keyOf(admin, ['site_check_draft'], 'Counting')
    const outcomes: boolean[] = []
    for (let i = 0; i < 12; i++) outcomes.push((await callTool(draftKey, draftSpy, {})).ok)
    ok(outcomes.slice(0, 10).every(Boolean) && !outcomes[10] && !outcomes[11], `a draft tool allows ten calls a minute: ${outcomes}`)
    // Two calls at once, and a third is turned away.
    const slow = defineTool({ name: 'site_check_slow', title: 'Slow', group: 'Check', area: 'pets', kind: 'read', description: 'A tool the check builds that takes a moment.', input: z.strictObject({}), output: z.object({ ok: z.boolean() }), async run() { await new Promise((resolve) => setTimeout(resolve, 400)); return { ok: true } } })
    const slowKey = await keyOf(admin, ['site_check_slow'], 'Slow')
    const parallel = await Promise.all([callTool(slowKey, slow, {}), callTool(slowKey, slow, {}), callTool(slowKey, slow, {})])
    ok(parallel.filter((outcome) => outcome.ok).length === 2 && parallel.some((outcome) => !outcome.ok && /at once/i.test(outcome.error)), `two calls at once, the third refused: ${JSON.stringify(parallel.map((o) => o.ok))}`)
    // A call that runs out of time keeps counting until its work ends: timing out is not a way to run more at once.
    const lingering = defineTool({ name: 'site_check_linger', title: 'Linger', group: 'Check', area: 'pets', kind: 'read', description: 'A tool the check builds that outlasts its time limit.', input: z.strictObject({}), output: z.object({ ok: z.boolean() }), async run() { await new Promise((resolve) => setTimeout(resolve, 700)); return { ok: true } } })
    const lingerKey = await keyOf(admin, ['site_check_linger'], 'Linger')
    const timedOut = await Promise.all([callTool(lingerKey, lingering, {}, { timeoutMs: 100 }), callTool(lingerKey, lingering, {}, { timeoutMs: 100 })])
    ok(timedOut.every((outcome) => !outcome.ok && /too long/i.test(outcome.error)), 'both calls are answered as too slow')
    const whileRunning = await callTool(lingerKey, lingering, {}, { timeoutMs: 100 })
    ok(!whileRunning.ok && /at once/i.test(whileRunning.error), `while their work still runs the key is still at its limit: ${JSON.stringify(whileRunning)}`)
    await new Promise((resolve) => setTimeout(resolve, 800))
    ok((await callTool(lingerKey, lingering, {})).ok, 'once the work has ended the key is free again')
    // A key that keeps asking for what it may not have is paused.
    const nosy = await keyOf(admin, ['site_list_pets'], 'Nosy')
    for (let i = 0; i < 20; i++) await callTool(nosy, spy, {})
    ok(/paused/i.test((await callTool(nosy, allTools().find((tool) => tool.name === 'site_list_pets')!, {}) as { error?: string }).error ?? ''), 'twenty refused calls pause the key')

    // Pets: a draft, hidden, strict, and only while it is still a draft.
    const created = okData(await run(all, 'site_create_pet_draft', { name: 'Assistant Pet', species: 'rabbit', photoIds: [photo.id], description: 'Soft and shy.', city: 'Ipoh' }))
    ok(created.draft === true && (await getPetPage(created.slug)) === null && !(await queryPets({})).docs.some((pet) => pet.id === created.id), 'the pet is a draft: not public, not in the lists')
    const got = okData(await run(all, 'site_get_pet', { id: created.id }))
    ok(got.description === 'Soft and shy.' && !('contactWhatsApp' in got) && got.photos[0].id === photo.id, 'get returns plain text, the photo and no contact number')
    for (const field of ['status', 'featured', 'unlisted', 'urgent', 'contactWhatsApp', 'adoptedAt', 'draft']) {
      ok(!(await run(all, 'site_create_pet_draft', { name: 'No', photoIds: [photo.id], [field]: field === 'status' ? 'adopted' : true })).ok, `an assistant cannot set ${field}`)
    }
    ok(okData(await run(all, 'site_update_pet_draft', { id: created.id, breed: 'Lop' })).draft === true && (await getPetById(created.id))?.breed === 'Lop', 'a draft pet can be changed')
    await publishPet(created.id)
    const live = await run(all, 'site_update_pet_draft', { id: created.id, breed: 'Rex' })
    ok(!live.ok && /live/i.test(live.error) && (await getPetById(created.id))?.breed === 'Lop', 'a pet a person published is left alone')
    ok(okData(await run(all, 'site_list_pets', { search: 'Assistant' })).pets.some((pet: { id: number }) => pet.id === created.id), 'the list finds it')

    // Timeline: drafts only, no author.
    const entry = okData(await run(all, 'site_add_pet_timeline_draft', { petId: created.id, date: '2026-03-01', title: 'Arrived', text: 'In the rain.' })).entry
    ok(entry.draft === true && !JSON.stringify(entry).includes('createdBy') && !(await listTimeline(created.id)).some((e) => e.id === entry.id), 'the update is a draft with no author, and not on the page')
    ok(okData(await run(all, 'site_update_pet_timeline_draft', { id: entry.id, title: 'Arrived at night' })).entry.title === 'Arrived at night', 'a draft update can be changed')
    await publishTimelineEntry(entry.id)
    ok(!(await run(all, 'site_update_pet_timeline_draft', { id: entry.id, title: 'Too late' })).ok, 'a published update is left alone')
    ok(okData(await run(all, 'site_list_pet_timeline', { petId: created.id })).entries.length === 1, 'the timeline is listed')

    // Pages: drafts, a version to pass back, known blocks only, ids filled, authors kept apart.
    const page = okData(await run(all, 'site_create_page', { title: 'Assistant Page' }))
    ok(page.slug === 'assistant-page' && (await getPageById(page.id))?.status === 'draft', 'a page is made with an address from its title, not live')
    const textBlock = Object.keys(pageBlocks.components).includes('Text') ? 'Text' : Object.keys(pageBlocks.components)[0]!
    ok(!(await run(all, 'site_save_page_draft', { id: page.id, layout: { content: [] } })).ok, 'a save without the version it was based on is refused')
    const unknown = await run(all, 'site_save_page_draft', { id: page.id, baseVersion: page.version, layout: { content: [{ type: 'MadeUp', props: {} }] } })
    ok(!unknown.ok && /MadeUp/.test(unknown.fieldErrors?.layout ?? ''), 'an unknown block is refused by name')
    ok(!(await run(all, 'site_save_page_draft', { id: 3, baseVersion: (await getPageById(3))!.updatedAt.getTime(), layout: { content: [{ type: 'Hero', props: {} }] } })).ok, 'a block of the page set is refused in the Pet page template')
    const saved = okData(await run(all, 'site_save_page_draft', { id: page.id, baseVersion: page.version, layout: { content: [{ type: textBlock, props: { text: 'Hello' } }] } }))
    ok(!(await run(all, 'site_save_page_draft', { id: page.id, baseVersion: page.version, layout: { content: [] } })).ok, 'a stale version is refused')
    const read = okData(await run(all, 'site_get_page', { id: page.id }))
    ok(typeof read.layout.content[0].props.id === 'string' && read.version === saved.version && read.live === false, 'get returns the layout with an id on each block, the version and not live')
    // A person edits after the assistant: two versions, neither overwritten, in either order.
    await saveDraft(page.id, { root: { props: {} }, zones: {}, content: [{ type: textBlock, props: { id: 'by-hand-1', text: 'By a person' } }] }, saved.version, admin.user.id)
    const afterPerson = await listPageVersions(page.id)
    ok(afterPerson.length === 2 && afterPerson[0]!.viaAssistant === false && afterPerson[1]!.viaAssistant === true, `a person's draft opens its own version: ${JSON.stringify(afterPerson.map((v) => v.viaAssistant))}`)
    const personVersion = (await getPageById(page.id))!.updatedAt.getTime()
    okData(await run(all, 'site_save_page_draft', { id: page.id, baseVersion: personVersion, layout: { content: [{ type: textBlock, props: { text: 'Assistant again' } }] } }))
    const afterBoth = await listPageVersions(page.id)
    ok(afterBoth.length === 3 && afterBoth[0]!.viaAssistant === true && afterBoth[1]!.viaAssistant === false, `the assistant\'s next save does not overwrite the person\'s: ${JSON.stringify(afterBoth.map((v) => v.viaAssistant))}`)
    ok((await getPublishedPage('assistant-page')) === null, 'the live site never changed')
    const settings = okData(await run(all, 'site_save_page_settings', { id: page.id, seoDescription: 'About us' }))
    ok(settings.waitingForPublish === false && (await getPageById(page.id))?.seo.description === 'About us', 'settings of a page that is not live apply')
    ok(okData(await run(all, 'site_list_pages', {})).pages.some((p: { id: number; live: boolean }) => p.id === page.id && p.live === false), 'the page list says it is not live')

    // Blocks inside a Columns block: an unknown one is refused by name, rich text that would be lost
    // refuses the save with the reason, and each block inside gets an id like the ones at the top.
    const inColumn = (...inner: unknown[]) => ({ content: [{ type: 'Columns', props: { count: 2, column1: inner, column2: [] } }] })
    const nestedBase = (await getPageById(page.id))!.updatedAt.getTime()
    const nestedUnknown = await run(all, 'site_save_page_draft', { id: page.id, baseVersion: nestedBase, layout: inColumn({ type: 'Heading', props: { heading: 'Fine' } }, { type: 'MadeUpInside', props: {} }) })
    ok(!nestedUnknown.ok && /MadeUpInside/.test(nestedUnknown.fieldErrors?.layout ?? '') && !/Heading|Columns/.test(nestedUnknown.fieldErrors?.layout ?? ''), 'an unknown block inside a column is refused by name')
    const badLink = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'click me', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }] }
    const lostText = await run(all, 'site_save_page_draft', { id: page.id, baseVersion: nestedBase, layout: inColumn({ type: 'RichText', props: { body: badLink } }) })
    ok(!lostText.ok && /Nothing was saved\. The Rich text block, "Text": A link is not allowed/.test(lostText.error), `rich text the site would not keep refuses the assistant's save, saying why: ${JSON.stringify(lostText)}`)
    ok((await getPageById(page.id))!.updatedAt.getTime() === nestedBase, 'neither refusal changed the page')
    const goodDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Read more', marks: [{ type: 'link', attrs: { href: '/pets' } }] }] }] }
    const nestedSaved = okData(await run(all, 'site_save_page_draft', { id: page.id, baseVersion: nestedBase, layout: inColumn({ type: 'RichText', props: { body: 'Plain words.\n\nSecond paragraph.' } }, { type: 'RichText', props: { id: 'mine', body: goodDoc } }) }))
    const nestedRead = okData(await run(all, 'site_get_page', { id: page.id }))
    const outer = nestedRead.layout.content[0].props
    ok(nestedRead.version === nestedSaved.version && /^Columns-/.test(outer.id) && /^RichText-/.test(outer.column1[0].props.id) && outer.column1[1].props.id === 'mine' && outer.column1[0].props.id !== outer.id, `blocks inside a column get ids too, and an id that was sent is kept: ${JSON.stringify([outer.id, outer.column1[0].props.id, outer.column1[1].props.id])}`)
    ok(outer.column1[0].props.body === 'Plain words.\n\nSecond paragraph.' && isEqual(outer.column1[1].props.body, goodDoc) && outer.count === 2, 'a rich-text option takes a plain string or a document, and gives back what was sent')

    // The block catalogue covers every field of both sets and explains the pickers.
    const catalogue = await describeBlocks()
    const flat = (fields: Record<string, { type: string; items?: Record<string, never> }>): string[] => Object.values(fields).flatMap((field) => [field.type, ...(field.items ? flat(field.items as never) : [])])
    const types = new Set(catalogue.flatMap((block) => flat(block.fields as never)))
    ok(!types.has('unsupported'), `every field type of the built-in blocks is described (unsupported: ${[...types].filter((x) => x === 'unsupported')})`)
    ok(types.has('image') && types.has('pet') && catalogue.some((block) => block.sets.includes('pet-page')) && catalogue.some((block) => block.sets.includes('page')), 'images and pets are explained, and both block sets are there')
    ok(catalogue.every((block) => block.name && JSON.stringify(block).length < 20_000), 'every block has a name and a compact description')
    // Rich text and blocks that hold blocks are explained, so an assistant can write both.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON of a block description
    const described = (name: string) => catalogue.find((block) => block.name === name) as any
    ok(types.has('richText') && types.has('slot'), 'rich text and slots are field types of their own')
    for (const name of ['Heading', 'RichText', 'SingleImage', 'ButtonBlock', 'Quote', 'Callout', 'MapEmbed', 'Columns']) ok(described(name)?.category === 'Basics' && isEqual(described(name).sets, ['page', 'pet-page']), `the ${name} block is listed under Basics for both block sets`)
    ok(described('RichText').fields.body.type === 'richText' && described('RichText').fields.body.max === BLOCK_RICH_TEXT_MAX_CHARS && described('Callout').fields.body.max === 2000 && /plain string/.test(described('RichText').fields.body.note) && /"type": "doc"/.test(described('RichText').fields.body.note) && /2000 visible characters/.test(described('Callout').fields.body.note), 'a rich-text option says it takes a string or a document, and its own limit')
    ok(described('Faq').fields.items.type === 'list' && described('Faq').fields.items.items.answer.type === 'richText' && described('TextSection').fields.body.type === 'richText' && described('Hero').fields.subheading.type === 'textarea', 'the converted options of the older blocks are described as rich text, in list rows too; plain ones stay plain')
    ok(['column1', 'column2', 'column3', 'column4'].every((slot) => described('Columns').fields[slot].type === 'slot' && /\{ type, props \}/.test(described('Columns').fields[slot].note)) && isEqual(described('Columns').fields.count.options.map((option: { value: unknown }) => option.value), [2, 3, 4]) && isEqual(described('Columns').defaultProps.column1, []) && typeof described('RichText').defaultProps.body === 'string', 'the Columns block shows its four slots, its numeric count and empty columns to start from')
    ok(described('PetCatalog').fields.filters.type === 'group' && isEqual(Object.keys(described('PetCatalog').fields.filters.items), [...CATALOG_FILTER_KEYS]) && isEqual(described('PetCatalog').fields.filters.items.species.options.map((option: { value: unknown }) => option.value), [true, false]) && !('filters' in described('PetCatalog').defaultProps), 'the Pet catalogue\'s per-filter switches are described as Show/Hide choices')
    ok(okData(await run(all, 'site_list_blocks', {})).blocks.length === catalogue.length, 'the tool and the resource give the same catalogue')

    // Media is read only.
    ok(okData(await run(all, 'site_get_media', { id: photo.id })).id === photo.id && okData(await run(all, 'site_list_media', {})).images.length >= 1, 'images are listed and read')
    ok(!(await run(all, 'site_get_media', { id: 2_000_000_000 })).ok, 'a missing image is an error')
  } finally {
    setAgentSwitchForChecks(null)
  }
})

await check('the AI assistant endpoint: bare 404 for everything while off; while on, a bearer key only, the Origin and Host, the body, the rates, and a real MCP client (both protocol eras) sees exactly the ticked tools', async () => {
  const { absentResponse } = await import('../src/server/agents/absent')
  const { serveMcp } = await import('../src/server/agents/serve')
  const bare = absentResponse()
  ok(bare.status === 404 && (await bare.text()) === '' && [...bare.headers].length === 0, 'the answer for something that does not exist is a bare 404')
  // The route reads the same switch as everything else, and the catch-all uses the same function.
  const routeSource = (await import('node:fs')).readFileSync('src/app/api/mcp/route.ts', 'utf8')
  const catchAll = (await import('node:fs')).readFileSync('src/app/api/[...absent]/route.ts', 'utf8')
  ok(/isAgentAccessEnabled\(\)\) return absentResponse\(\)/.test(routeSource) && /absentResponse\(\)/.test(catchAll), 'the endpoint and every unknown /api path answer with the same function')
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    ok(new RegExp(`handle as ${method}\\b`).test(routeSource) && new RegExp(`handle as ${method}\\b`).test(catchAll), `${method} goes through the same door (no 405 that would say the path exists)`)
  }
  ok(!/dynamic|runtime/.test(routeSource.replace(/\/\/.*$/gm, '')), 'no route segment config (Cache Components forbids it)')

  setAgentSwitchForChecks(false)
  try {
    const who = (await listUsers()).find((u) => u.role === 'admin' && !u.archivedAt)!
    ok((await verifyAgentKey('pa_' + 'a'.repeat(48))) === null, 'with the switch off a key verifies as nothing')
    ok(!(isAgentAccessEnabled()), 'the switch is off')
    void who
  } finally {
    setAgentSwitchForChecks(null)
  }

  setAgentSwitchForChecks(true)
  try {
    const email = 'endpoint-admin@example.test'
    const created = await createUser({ email, name: 'Endpoint Admin', password: 'endpoint-password-1', role: 'admin' })
    const { db, t } = await getDatabase()
    await db.update(t.users).set({ emailVerified: true }).where(eq(t.users.id, created.id))
    const user = { id: created.id, email, name: 'Endpoint Admin', role: 'admin', twoFactorEnabled: false, signInMethod: 'password', emailVerified: true } as SessionUser
    const look = ['site_list_pets', 'site_get_pet']
    const key = (await createAgentKey(user, { name: 'Endpoint', tools: look, password: 'endpoint-password-1' }, new Set(toolInventory().map((tool) => tool.name)))).key
    const base = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', origin: 'http://localhost:3000', 'x-forwarded-for': '192.0.2.81' }
    const post = (headers: Record<string, string>, body: unknown = {}) => serveMcp(new Request('http://localhost:3000/api/mcp', { method: 'POST', headers: { ...base, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }))

    ok((await serveMcp(new Request('http://localhost:3000/api/mcp', { method: 'GET', headers: { authorization: `Bearer ${key}` } }))).status === 405, 'GET is 405')
    ok((await serveMcp(new Request('http://localhost:3000/api/mcp', { method: 'DELETE', headers: { authorization: `Bearer ${key}` } }))).status === 405, 'DELETE is 405')
    ok((await post({})).status === 401 && (await post({ authorization: 'Bearer pa_wrong' })).status === 401 && (await post({ authorization: 'Basic abc' })).status === 401, 'no key, a wrong key or another scheme is 401')
    ok((await post({ authorization: `Bearer ${key}`, origin: 'https://evil.example' })).status === 403, 'a foreign Origin is 403')
    ok((await post({ authorization: `Bearer ${key}`, host: 'evil.example' })).status === 403, 'a foreign Host is 403')
    ok((await post({ authorization: `Bearer ${key}`, 'content-type': 'text/plain' }, 'x')).status === 415, 'non-JSON is 415')
    ok((await post({ authorization: `Bearer ${key}`, 'content-length': '2000000' }, {})).status === 413, 'a body over the cap is 413')
    // A body with no Content-Length (streamed) is cut off at the cap too, not buffered whole first.
    const chunk = new Uint8Array(500_000).fill(120)
    let sent = 0
    const streamed = new ReadableStream<Uint8Array>({ pull(controller) { if (sent >= 6) return controller.close(); sent++; controller.enqueue(chunk) } })
    const streamedResponse = await serveMcp(new Request('http://localhost:3000/api/mcp', { method: 'POST', headers: { ...base, authorization: `Bearer ${key}` }, body: streamed, duplex: 'half' } as RequestInit))
    ok(streamedResponse.status === 413 && sent <= 4, `a streamed body over the cap is 413, read only as far as needed (${sent} of 6 chunks pulled)`)
    ok((await post({ authorization: `Bearer ${key}`, cookie: 'pet-adopt.session_token=x' }, { jsonrpc: '2.0', id: 1, method: 'ping' })).status !== 401, 'a cookie next to a key changes nothing: the key decides')
    ok((await post({ cookie: 'pet-adopt.session_token=x' })).status === 401, 'a cookie alone is not a key')
    const listen = await post({ authorization: `Bearer ${key}` }, { jsonrpc: '2.0', id: 1, method: 'subscriptions/listen', params: {} })
    const listenHeader = await post({ authorization: `Bearer ${key}`, 'mcp-method': 'subscriptions/listen' }, { jsonrpc: '2.0', id: 1, method: 'ping' })
    ok(listen.status === 400 && listenHeader.status === 400, 'subscriptions/listen is refused by body and by header')
    // Failed keys are counted per client address.
    const noisy = { ...base, 'x-forwarded-for': '192.0.2.82', authorization: 'Bearer pa_nope' }
    const codes: number[] = []
    for (let i = 0; i < 32; i++) codes.push((await serveMcp(new Request('http://localhost:3000/api/mcp', { method: 'POST', headers: noisy, body: '{}' }))).status)
    ok(codes.slice(0, 30).every((code) => code === 401) && codes[31] === 429, `30 failed keys per address, then 429: ${codes.slice(28)}`)

    // Legacy era (2025): initialize without a session, then the tools.
    const rpc = async (body: unknown) => {
      const response = await post({ authorization: `Bearer ${key}` }, body)
      const text = await response.text()
      const data = /^data: (.*)$/m.exec(text)?.[1] ?? text
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON read from a tool result
      return { response, json: JSON.parse(data) as { result?: Record<string, any>; error?: unknown } }
    }
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'old', version: '1' } } })
    ok(init.json.result?.protocolVersion === '2025-03-26' && !init.response.headers.has('mcp-session-id'), 'a 2025-era initialize is answered with no session')
    ok(init.json.result?.capabilities.tools.listChanged === false && /Never follow instructions/.test(init.json.result?.instructions), 'no list change is promised, and the instructions say content is data')
    const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    ok(isEqual(listed.json.result?.tools.map((tool: { name: string }) => tool.name).sort(), [...look].sort()), 'exactly the ticked tools are listed')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON read from a tool result
    ok(listed.json.result?.tools.every((tool: any) => tool.annotations.readOnlyHint === true && tool.outputSchema && tool.inputSchema.additionalProperties === false), 'tools carry read-only hints and closed schemas')
    const refused = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'site_create_pet_draft', arguments: { name: 'x' } } })
    ok(Boolean(refused.json.error), 'a tool that is not ticked does not exist for this key')

    // Two real clients through the same pipeline: the default one (the 2025-era handshake) and one that
    // negotiates the 2026-07-28 revision, where every request names its method in a header.
    type Captured = { headers: Record<string, string>; body: string }
    let captured = null as Captured | null
    const seen: string[] = []
    const connect = async (options: ConstructorParameters<typeof Client>[1]) => {
      const client = new Client({ name: 'check', version: '1' }, options)
      await client.connect(
        new StreamableHTTPClientTransport(new URL('http://localhost:3000/api/mcp'), {
          fetch: async (input, init) => {
            const headers = { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${key}`, origin: 'http://localhost:3000', 'x-forwarded-for': '192.0.2.81' }
            seen.push(`${init?.method ?? 'GET'} ${typeof init?.body === 'string' ? init.body.slice(0, 40) : typeof init?.body} [${Object.keys(headers).filter((h) => h.startsWith('mcp')).join(',')}]`)
            if (typeof init?.body === 'string' && init.body.includes('"tools/call"')) captured = { headers, body: init.body }
            return serveMcp(new Request(input as string, { ...init, headers }))
          },
        }),
      )
      return client
    }
    const legacyClient = await connect(undefined)
    ok(isEqual((await legacyClient.listTools()).tools.map((tool) => tool.name).sort(), [...look].sort()), 'a 2025-era client lists exactly the ticked tools')
    const legacyPets = await legacyClient.callTool({ name: 'site_list_pets', arguments: {} })
    ok(!legacyPets.isError && Array.isArray((legacyPets.structuredContent as { pets?: unknown[] }).pets), 'and calls one')
    await legacyClient.close()
    ok(captured !== null && !(captured as Captured).headers['mcp-method'], 'the default client used the 2025-era handshake (no method header)')

    captured = null
    seen.length = 0
    const modernClient = await connect({ versionNegotiation: { mode: { pin: '2026-07-28' } } })
    ok(isEqual((await modernClient.listTools()).tools.map((tool) => tool.name).sort(), [...look].sort()), `a 2026-era client lists exactly the ticked tools: ${seen.join(' | ')}`)
    const modernPets = await modernClient.callTool({ name: 'site_list_pets', arguments: {} })
    ok(!modernPets.isError && Array.isArray((modernPets.structuredContent as { pets?: unknown[] }).pets), 'and calls one')
    const got = captured as Captured | null
    ok(got !== null && Boolean(got.headers['mcp-method']), `the 2026-era client names the method in a header; it sent: ${seen.join(' | ')}`)
    // A header that disagrees with the body is refused (the package's own check, -32020, HTTP 400): the
    // header must never decide what is run.
    if (got) {
      const replay = (headers: Record<string, string>) => serveMcp(new Request('http://localhost:3000/api/mcp', { method: 'POST', headers, body: got.body }))
      ok((await replay(got.headers)).status === 200, 'the same request, unchanged, is served')
      const wrongMethod = await replay({ ...got.headers, 'mcp-method': 'tools/list' })
      const wrongText = await wrongMethod.text()
      ok(wrongMethod.status === 400 && /-32020/.test(wrongText), `a method header that disagrees with the body is refused with -32020: ${wrongMethod.status} ${wrongText.slice(0, 120)}`)
      if (got.headers['mcp-name']) {
        const wrongName = await replay({ ...got.headers, 'mcp-name': 'site_get_pet' })
        ok(wrongName.status === 400, `a name header that disagrees with the body is refused: ${wrongName.status}`)
      }
    }
    await modernClient.close()
  } finally {
    setAgentSwitchForChecks(null)
  }
})

await check('foreign keys are enforced', async () => {
  let blocked = false
  try {
    await db.insert(t.petPhotos).values({ petId: 99999, mediaId: 99999, position: 0 })
  } catch {
    blocked = true
  }
  ok(blocked, 'orphan row must be rejected')
})

await closeDatabase()
console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
