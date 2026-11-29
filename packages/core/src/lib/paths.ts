/**
 * Every address Pet Adopt builds for its own pages, in one place.
 *
 * Pure and browser-safe (it imports nothing), because admin screens, page builder blocks and the
 * data layer all call it: keep it free of Node built-ins, `next/*` server modules and `src/server`.
 *
 * Today the public site is at the root, the admin at `/admin`, the builders at `/edit`, the first-time
 * setup at `/setup` and uploads at `/media/`. A base path
 * for the public site (`/adopt`) is planned: it will be a value here plus a generated route folder,
 * with no change where addresses are built. The admin stays at `/admin`.
 *
 * Arguments are relative: `sitePath('pets')`, `adminPath('pets/new')`, `adminPath(`pets/${id}`)`.
 * `pnpm check:paths` (`scripts/check-paths.ts`) refuses `'/pets'`, `'/admin'` and `'/media/'`
 * written anywhere else in the app outside route files, and checks that every helper here still
 * gives today's addresses.
 */

/** Where the public site starts. Empty: the root. */
const SITE_BASE = ''
const ADMIN_BASE = '/admin'

/** `base` + `path`, where `path` may be empty or start with `?` or `#`; leading slashes are dropped. */
function under(base: string, path: string): string {
  const rest = path.replace(/^\/+/, '')
  if (!rest) return base || '/'
  if (rest.startsWith('?') || rest.startsWith('#')) return `${base || '/'}${rest}`
  return `${base}/${rest}`
}

// ---- The public site -------------------------------------------------------------------------

/** An address on the public site: `sitePath()` is the homepage, `sitePath('about')` a page. */
export const sitePath = (path = ''): string => under(SITE_BASE, path)

/**
 * A builder page's address. The homepage (slug `home`, `HOME_SLUG` in src/server/pages.ts) is the
 * site's root; every other page is at its slug.
 */
export const pagePath = (slug: string): string => (slug === 'home' ? sitePath() : sitePath(slug))

/** The pet catalogue (the Pets page, slug `pets`). */
export const petsPath = (): string => sitePath('pets')

/** One pet's page. The slug is used as it is (pet slugs are checked against SLUG_PATTERN on save). */
export const petPath = (slug: string): string => `${petsPath()}/${slug}`

/**
 * The route every pet's page is drawn by, as `revalidatePath(pattern, 'page')` wants it: the
 * route's folder path, route group included (without `(frontend)` it matches no pet page).
 */
export const petPageRoute = (): string => `/(frontend)${petPath('[slug]')}`

// ---- The admin -------------------------------------------------------------------------------

/** An admin screen: `adminPath()` is the dashboard, `adminPath('pets/new')` a screen under it. */
export const adminPath = (path = ''): string => under(ADMIN_BASE, path)

/**
 * The sign-in page. With `redirectTo` (an address of ours, such as `editorPath('3')`), signing in
 * goes there afterwards: `loginPath(setupPath())` is `/admin/login?redirect=%2Fsetup`.
 */
export const loginPath = (redirectTo?: string): string =>
  redirectTo ? adminPath(`login?redirect=${encodeURIComponent(redirectTo)}`) : adminPath('login')

// ---- The builders and the first-time setup -----------------------------------------------------

/** Where the page builder, the email builder and the signed-in previews start. */
const EDITOR_BASE = '/edit'
const SETUP_BASE = '/setup'

/**
 * A builder or a signed-in preview: `editorPath('3')` is page 3's builder, `editorPath('3/preview')`
 * its preview, `editorPath('email/7')` an email template's builder, `editorPath('theme-preview')`
 * the theme editor's preview.
 */
export const editorPath = (path = ''): string => under(EDITOR_BASE, path)

/** The first-time setup: `setupPath()`, or one of its steps with `setupPath('?step=done')`. */
export const setupPath = (path = ''): string => under(SETUP_BASE, path)

// ---- Uploads ---------------------------------------------------------------------------------

/** Uploads are served by the /media route, whichever storage holds the files. */
export const MEDIA_PATH = '/media/'

/** An upload's address, from the name storage keeps it under. */
export const mediaUrl = (filename: string): string => `${MEDIA_PATH}${filename}`

/**
 * Emails link a WebP upload as `/media/email/<name>.png`, a lossless PNG made from it on first
 * request (see src/server/media-url.ts and the /media route's handler).
 */
export const EMAIL_IMAGE_PATH = `${MEDIA_PATH}email/`

/** The address of an upload's email copy (`name` is the upload's random name with `.png`). */
export const emailImageUrl = (name: string): string => `${EMAIL_IMAGE_PATH}${name}`

// ---- Matching --------------------------------------------------------------------------------

/**
 * Whether `path` is `prefix` itself or an address under it: `/admin/pets` is under `/admin`, and
 * so are `/admin?x` and `/admin#y`, but `/administration` is not.
 */
export function isUnder(path: string, prefix: string): boolean {
  if (!path.startsWith(prefix)) return false
  const next = path.charAt(prefix.length)
  return next === '' || next === '/' || next === '?' || next === '#'
}
