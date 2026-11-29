/**
 * The addresses behind the admin's and the builders' catch-all routes, as plain data.
 *
 * Next serves `/admin/**` and `/edit/**` with a few generated route files (src/app); which screen an
 * address shows is decided here. The routers in src/routes/admin and src/routes/editor match the
 * request against these tables and load the screen module named by `screen`; `check:routes` asks a
 * running build for every address listed, and `check:paths` checks that the addresses the code
 * builds are in them.
 *
 * Pure and browser-safe: it imports nothing, so scripts read it under `tsx` and a client component
 * may read it too. A new screen is one line here plus its module in the router's screen map.
 *
 * Patterns are written like Next's folders, relative to the router's base: `''` is the base itself,
 * `pets/new` two fixed segments, `[id]` any one segment, `[[...path]]` (last only) the rest, which
 * may be nothing. As in Next, the most specific pattern wins: a fixed segment beats `[id]`, which
 * beats `[[...path]]`, compared from the left.
 */

/** What a matched pattern's `[name]` and `[[...name]]` parts held. */
export type RouteParams = Record<string, string | string[]>

/** An address that shows a screen. */
export type ScreenRoute<Screen extends string = string> = {
  pattern: string
  /** The screen module's key in the router's screen map. */
  screen: Screen
  /**
   * The tab's title (Next adds the layout's template, such as "Pets | <site name> admin"). Left out
   * when the screen works its own out (plugin screens) or has none.
   */
  title?: string
  /**
   * The permission the screen itself asks for first, for the checks and the docs. The router never
   * checks it: each screen does, in its own order (some answer 404 before they look at the session).
   * `null`: any signed-in person. `'screen'`: decided by the screen (plugin screens).
   */
  permission: string | null
}

/** An address that only sends people on (an older address that still works). */
export type RedirectRoute = {
  pattern: string
  /** Where to, relative to the admin: `adminPath(redirect)`. */
  redirect: string
}

export type RouteDef<Screen extends string = string> = ScreenRoute<Screen> | RedirectRoute

export const isRedirectRoute = (route: RouteDef): route is RedirectRoute => 'redirect' in route

// ---- The admin: /admin/[[...path]] ---------------------------------------------------------------

/**
 * Every admin screen outside the two sections below. Served by `src/app/(admin)/admin/[[...path]]`.
 * The Email and Authentication sections are routes of their own (they have a layout that stays
 * while you move inside them), so their addresses never reach this table.
 */
export const ADMIN_ROUTES = [
  { pattern: '', screen: 'dashboard', title: 'Dashboard', permission: 'pets:view' },
  { pattern: 'account', screen: 'account', title: 'Account', permission: null },
  { pattern: 'activity', screen: 'activity', title: 'Activity', permission: 'activity:own' },
  { pattern: 'media', screen: 'media-list', title: 'Media', permission: 'media:view' },
  { pattern: 'media/[id]', screen: 'media-item', title: 'Image', permission: 'media:view' },
  { pattern: 'pages', screen: 'pages-list', title: 'Pages', permission: 'pages:view' },
  { pattern: 'pages/new', screen: 'page-new', title: 'New page', permission: 'pages:edit' },
  { pattern: 'pages/[id]', screen: 'page-settings', title: 'Page settings', permission: 'pages:view' },
  { pattern: 'pets', screen: 'pets-list', title: 'Pets', permission: 'pets:view' },
  { pattern: 'pets/new', screen: 'pet-new', title: 'Add pet', permission: 'pets:edit' },
  { pattern: 'pets/[id]', screen: 'pet-edit', title: 'Edit pet', permission: 'pets:view' },
  { pattern: 'plugins', screen: 'plugins-list', title: 'Plugins', permission: 'plugins:view' },
  // Every plugin screen, and the built-in overview of a plugin without a home screen.
  { pattern: 'plugins/[plugin]/[[...path]]', screen: 'plugin-screen', permission: 'screen' },
  { pattern: 'settings', screen: 'site-settings', title: 'Site settings', permission: 'settings:view' },
  // Email moved out of Site settings to its own page; old links still work.
  { pattern: 'settings/email', redirect: 'email' },
  { pattern: 'settings/templates', redirect: 'email/templates' },
  { pattern: 'theme', screen: 'theme-list', title: 'Theme', permission: 'theme:view' },
  { pattern: 'theme/[id]', screen: 'theme-edit', title: 'Edit theme', permission: 'theme:view' },
  { pattern: 'users', screen: 'users', title: 'Users', permission: 'users:view' },
] as const satisfies readonly RouteDef[]

/** The Email section. Served by `src/app/(admin)/admin/email/[[...path]]`, inside the section's layout. */
export const EMAIL_ROUTES = [
  { pattern: '', screen: 'email-sending', title: 'Email', permission: 'settings:view' },
  { pattern: 'templates', screen: 'email-templates', title: 'Email templates', permission: 'settings:view' },
] as const satisfies readonly RouteDef[]

/** The Authentication section. Served by `src/app/(admin)/admin/authentication/[[...path]]`. */
export const AUTHENTICATION_ROUTES = [
  { pattern: '', screen: 'two-factor', title: 'Two-factor', permission: 'users:view' },
  { pattern: 'archived', screen: 'archived-accounts', title: 'Archived accounts', permission: 'users:view' },
  { pattern: 'providers', screen: 'sign-in-providers', title: 'Sign-in providers', permission: 'users:view' },
] as const satisfies readonly RouteDef[]

/**
 * The admin's routers: the folder under /admin each one serves (`''`: /admin itself) and its table.
 * `adminPath(base)` is where a router starts.
 */
export const ADMIN_ROUTERS = [
  { base: '', routes: ADMIN_ROUTES },
  { base: 'email', routes: EMAIL_ROUTES },
  { base: 'authentication', routes: AUTHENTICATION_ROUTES },
] as const

type ScreenOf<Routes extends readonly RouteDef[]> = Extract<Routes[number], { screen: string }>['screen']

/**
 * The keys each admin router's screen map must have, one module each. One map per router, never a
 * shared one: Next sends a route the browser code of every screen its map can load, so a shared map
 * would give the Email section the pet form's code.
 */
export type AdminMainScreen = ScreenOf<typeof ADMIN_ROUTES>
export type EmailScreen = ScreenOf<typeof EMAIL_ROUTES>
export type AuthenticationScreen = ScreenOf<typeof AUTHENTICATION_ROUTES>

// ---- The builders: /edit/[[...path]] ---------------------------------------------------------------

/** The page builder, the email builder and the signed-in previews. Served by `src/app/(editor)/edit/[[...path]]`. */
export const EDITOR_ROUTES = [
  { pattern: 'theme-preview', screen: 'theme-preview', title: 'Theme preview', permission: 'theme:view' },
  // `[id]`: a library template's number, or the name of one of the site's own emails.
  { pattern: 'email/[id]', screen: 'email-builder', title: 'Email builder', permission: 'settings:view' },
  { pattern: '[id]', screen: 'page-builder', title: 'Page builder', permission: 'pages:view' },
  { pattern: '[id]/preview', screen: 'page-preview', title: 'Preview', permission: 'pages:view' },
] as const satisfies readonly RouteDef[]

/** The keys the builders' screen map must have. */
export type EditorScreen = ScreenOf<typeof EDITOR_ROUTES>

// ---- Matching --------------------------------------------------------------------------------------

type Part = { kind: 'fixed'; text: string } | { kind: 'one'; name: string } | { kind: 'rest'; name: string }

/** How specific each kind of part is: lower wins, as in Next's own route order. */
const RANK = { fixed: 0, one: 1, rest: 2 } as const

function partsOf(pattern: string): Part[] {
  return pattern
    .split('/')
    .filter(Boolean)
    .map((text): Part => {
      const rest = /^\[\[\.\.\.(\w+)\]\]$/.exec(text)
      if (rest) return { kind: 'rest', name: rest[1] }
      const one = /^\[(\w+)\]$/.exec(text)
      if (one) return { kind: 'one', name: one[1] }
      return { kind: 'fixed', text }
    })
}

function paramsFor(parts: Part[], segments: readonly string[]): RouteParams | null {
  const params: RouteParams = {}
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.kind === 'rest') {
      // Only as the last part; it may hold nothing.
      if (i !== parts.length - 1) return null
      params[part.name] = segments.slice(i)
      return params
    }
    const segment = segments[i]
    if (segment === undefined) return null
    if (part.kind === 'fixed') {
      if (part.text !== segment) return null
    } else {
      params[part.name] = segment
    }
  }
  return parts.length === segments.length ? params : null
}

/** Negative when `a` is more specific than `b`: compared part by part from the left, then by length. */
function compareParts(a: Part[], b: Part[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const difference = RANK[a[i].kind] - RANK[b[i].kind]
    if (difference !== 0) return difference
  }
  // The same up to the shorter one: `pets` (exact) is more specific than `pets/[[...path]]`.
  return a.length - b.length
}

/**
 * The route that serves these path segments (what Next hands a `[[...path]]` page, already decoded:
 * `undefined` or `[]` for the router's base), or null when none does. Whatever the order of the
 * table, the most specific matching pattern wins.
 */
export function matchRoute<Route extends { pattern: string }>(
  routes: readonly Route[],
  segments: readonly string[] | undefined,
): { route: Route; params: RouteParams } | null {
  let best: { route: Route; params: RouteParams; parts: Part[] } | null = null
  for (const route of routes) {
    const parts = partsOf(route.pattern)
    const params = paramsFor(parts, segments ?? [])
    if (params && (!best || compareParts(parts, best.parts) < 0)) best = { route, params, parts }
  }
  return best ? { route: best.route, params: best.params } : null
}

/**
 * An example path for a pattern, for the checks: `[name]` parts are filled from `values` (or `1`),
 * and a `[[...rest]]` part from `values` when given, else left out. `examplePath('pets/[id]')` is
 * `pets/1`.
 */
export function examplePath(pattern: string, values: Record<string, string> = {}): string {
  return partsOf(pattern)
    .map((part) => (part.kind === 'fixed' ? part.text : part.kind === 'one' ? (values[part.name] ?? '1') : (values[part.name] ?? '')))
    .filter(Boolean)
    .join('/')
}
