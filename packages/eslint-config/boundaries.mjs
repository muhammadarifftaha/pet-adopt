// The `pet-adopt/boundaries` lint rule, used by index.mjs for every package of the workspace.
//
// Keeps the engine's packages in their order (core <- site <- admin <- next <- a site such as apps/web):
//   - core/shared: pure, browser-safe modules of @pet-adopt/core (the SHARED list below);
//   - core: the database, the data layer, server actions, the plugin runtime (@pet-adopt/core);
//   - site: the public renderer, the page builder's blocks (@pet-adopt/site);
//   - admin: the admin screens, editors, sign-in and setup (@pet-adopt/admin);
//   - glue: entry points, which may import every package below their own: a package's scripts/ and
//     glue/ folders, everything in @pet-adopt/next (`register()`, withPetAdopt, the checks), and a
//     site's own files (apps/web: the generated route files, instrumentation.ts, next.config.ts).
// The bodies behind a site's route files are route modules (packages/<package>/src/routes/...).
// Nothing imports a package above its own, nothing imports an entry point, and code that may run in
// the browser reaches core only through core/shared, `import type` and server actions ('use server').
//
// A file is placed by its package and path (`layerOf` below). Lists to keep up to date: SHARED for a
// pure module the browser needs from core, SERVER_MODULES for a site or admin module that runs on
// the server only and imports core.
//
// How a specifier is read: `#core/x` (and `#site/x`, `#admin/x`) is packages/<package>/src/x, and
// only a package's own files write it; `@pet-adopt/<package>/x` is the same file seen from another
// package (the package's "exports" keep the path under src/); a relative import stays inside its package.
import fs from 'node:fs'
import path from 'node:path'

// ---- the table (paths relative to the repository root, POSIX) ---------------------------------------

const ENGINE = ['core', 'site', 'admin', 'next']
/** The order of the packages: a file imports its own package and the ones before it. */
const RANK = { core: 0, site: 1, admin: 2, next: 3, app: 4 }

const core = (file) => `packages/core/src/${file}`
const site = (file) => `packages/site/src/${file}`
const admin = (file) => `packages/admin/src/${file}`

/** Pure, browser-safe modules of core: what code that runs in the browser may import from it. */
export const SHARED = [
  'lib/activity.ts', 'lib/age.ts', 'lib/email-template.ts', 'lib/links.ts', 'lib/options.ts',
  'lib/phone.ts', 'lib/places.ts', 'lib/rich-text.ts', 'lib/slugify.ts', 'lib/theme.ts', 'lib/whatsapp.ts',
  'lib/media-name.ts', 'lib/pet-seo.ts', 'lib/pet-timeline.ts',
  'lib/paths.ts', // sitePath, adminPath, mediaUrl: every layer builds addresses with it
  'lib/unwrap-result.ts', // unwrapResult: admin screens and the site's pet picker
  'puck/data.ts', 'puck/sanitize.ts', // the page builder (browser) and the data layer both use them
  'puck/plugin-block-options.ts', // the checks of plugin block options: the editor and core's loader
  'plugins/icon.ts', // the NavIcon types and toNavIcon: the registry, the sidebar and the site's block icons
].map(core)
/**
 * Site and admin modules that run on the server only and may import core at run time. Everything
 * else in site and admin is held to the browser's rule, because a module without 'use client' still
 * runs in the browser when a client component imports it (MediaPickerDialog, the Puck configs).
 * A file here must never carry 'use client', and code that may run in the browser must not import it.
 */
const SERVER_MODULES = [
  site('puck/server.ts'),
  site('puck/register-block-configs.ts'),
  site('components/site/BuilderContent.tsx'), // draws saved layouts with Puck's RSC entry; route files only
  admin('components/admin/AdminShell.tsx'),
  admin('components/admin/PluginWidgets.tsx'),
  admin('components/admin/plugins/PluginOverview.tsx'),
  admin('lib/admin/unwrap.ts'),
]
/**
 * Modules that hand the site's code to core (a `globalThis` slot). Only entry points and the site
 * package itself import them: core finds what they provide at run time and never imports them.
 */
const REGISTRATIONS = [site('puck/register-block-configs.ts')]
/**
 * Route modules: the page, layout and handler bodies behind a site's generated route files
 * (packages/<package>/src/routes/<area>/...). They run on the server only, like the SERVER_MODULES
 * above, without being listed one by one: a file under src/routes is a server module unless it says
 * 'use client' itself (an error boundary's component), and then it is held to the browser's rule
 * like any client file. So nothing that a client component imports may live there without the
 * directive: shared tables and helpers go in src/lib (lib/admin/route-table.ts), client components
 * in src/components.
 */
const ROUTE_MODULE = /^packages\/(core|site|admin)\/src\/routes\/.+\.(ts|tsx)$/
/** Packages that must never reach the browser or core/shared. */
const SERVER_PACKAGES = /^(node:|drizzle-orm|@libsql\/|pg$|pg\/|sharp$|nodemailer|undici|better-auth|@aws-sdk\/|@countrystatecity\/|qrcode$|next\/(cache|headers|server)$|server-only$)/
/** Packages core and core/shared must not load at run time (UI belongs to site and admin). */
const UI_PACKAGES = /^(@pet-adopt\/ui|react-icons|swr$|nuqs|react-hook-form|@hookform\/|@tiptap\/|react-dropzone|react-easy-crop|@tanstack\/react-table|@base-ui\/|@puckeditor\/core|zod$)/

/** The engine package a file belongs to ('app' for a site), or null outside all of them. */
export function packageOf(rel) {
  const m = /^packages\/([a-z-]+)\//.exec(rel)
  if (m) return ENGINE.includes(m[1]) ? m[1] : null
  return rel.startsWith('apps/web/') ? 'app' : null
}

export function layerOf(rel) {
  const pkg = packageOf(rel)
  if (pkg === null) return null // other packages that reuse this config (ui, the SDK, plugins, the docs)
  if (pkg === 'app' || pkg === 'next') return 'glue'
  const inner = rel.slice(`packages/${pkg}/`.length)
  if (/^(scripts|glue)\//.test(inner)) return 'glue' // commands and checks: entry points
  if (!inner.startsWith('src/')) return null // config files at the package's root
  if (pkg === 'core') return SHARED.includes(rel) ? 'core/shared' : 'core'
  return pkg
}

// What each layer may import at run time (types are checked separately below).
const MAY_IMPORT = {
  'core/shared': ['core/shared'],
  core: ['core/shared', 'core'],
  site: ['core/shared', 'core', 'site'],
  admin: ['core/shared', 'core', 'site', 'admin'],
}

// ---- the rule -------------------------------------------------------------------------------------

const EXTS = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.tsx']
const directiveCache = new Map() // path -> { mtime, directive }; an editor's ESLint server lives long
function fileDirective(abs) {
  try {
    const mtime = fs.statSync(abs).mtimeMs
    const hit = directiveCache.get(abs)
    if (hit && hit.mtime === mtime) return hit.directive
    const head = fs.readFileSync(abs, 'utf8').slice(0, 400)
    const m = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*['"](use client|use server)['"]/.exec(head)
    const directive = m ? m[1] : null
    directiveCache.set(abs, { mtime, directive })
    return directive
  } catch {
    return null // missing or unreadable: TypeScript reports it
  }
}

function withExtension(base) {
  for (const ext of EXTS) {
    const p = base + ext
    try {
      if (fs.statSync(p).isFile()) return p
    } catch {
      // try the next extension
    }
  }
  return base // not found: still classify by path (TypeScript reports the missing file)
}

/**
 * The file a specifier names, when it names one of the engine's: `{ target, how }` with how the
 * specifier was written ('relative', 'own' for `#<package>/…`, 'package' for `@pet-adopt/<package>/…`),
 * or null for any other package.
 */
function resolveLocal(spec, fromAbs, root) {
  if (spec.startsWith('.')) return { target: withExtension(path.resolve(path.dirname(fromAbs), spec)), how: 'relative' }
  const own = /^#(core|site|admin|next)\/(.+)$/.exec(spec)
  if (own) return { target: withExtension(path.join(root, 'packages', own[1], 'src', own[2])), how: 'own', pkg: own[1] }
  const other = /^@pet-adopt\/(core|site|admin|next)\/(.+)$/.exec(spec)
  if (other) {
    // "exports" keeps the path under src/; a package's scripts are exported under ./scripts/.
    const inside = other[2].startsWith('scripts/') ? other[2] : `src/${other[2]}`
    return { target: withExtension(path.join(root, 'packages', other[1], inside)), how: 'package', pkg: other[1] }
  }
  return null
}

const isTypeOnly = (node) => {
  if (node.importKind === 'type' || node.exportKind === 'type') return true
  const specs = node.specifiers || []
  return specs.length > 0 && specs.every((s) => s.importKind === 'type' || s.exportKind === 'type')
}

export const boundariesRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep the engine inside its package boundaries (core/shared, core, site, admin, entry points).' },
    schema: [{ type: 'object', properties: { root: { type: 'string' } }, additionalProperties: false }],
  },
  create(context) {
    const root = context.options[0]?.root ?? context.cwd
    const fileAbs = context.filename
    const rel = path.relative(root, fileAbs).split(path.sep).join('/')
    const from = layerOf(rel)
    if (from === null) return {}
    const fromPkg = packageOf(rel)
    const own = context.sourceCode.ast.body.find((s) => s.type === 'ExpressionStatement' && s.directive)?.directive ?? null
    const ownClient = own === 'use client'
    const ownServerModule = SERVER_MODULES.includes(rel) || (ROUTE_MODULE.test(rel) && !ownClient)
    const browserBound = (from === 'site' || from === 'admin') && !ownServerModule
    /** Whether an imported file is a server-only module: listed, or a route module without a directive. */
    const isServerModule = (tRel, target) => SERVER_MODULES.includes(tRel) || (ROUTE_MODULE.test(tRel) && fileDirective(target) === null)

    function check(node, source, typeOnly) {
      if (!source || typeof source.value !== 'string') return
      const spec = source.value
      const report = (message) => context.report({ node: source, message })
      if (spec.startsWith('@/')) return report(`"${spec}": there is no @/ alias in the packages. Write #${fromPkg === 'app' ? 'core' : fromPkg}/… inside a package and @pet-adopt/<package>/… across packages.`)
      // Browser-bound covers files without the directive that a client file loads (the page builder's
      // block configs, say), not only 'use client' files themselves.
      if ((browserBound || from === 'core/shared') && !typeOnly && SERVER_PACKAGES.test(spec))
        return report(`${ownClient ? "A 'use client' file" : browserBound ? 'Code that runs in the browser' : 'core/shared'} must not import "${spec}" (server only).`)
      if ((from === 'core' || from === 'core/shared') && !typeOnly && UI_PACKAGES.test(spec))
        return report(`${from} must not import "${spec}" at run time (UI belongs to site and admin).`)
      const found = resolveLocal(spec, fileAbs, root)
      if (!found) return
      const { target, how } = found
      const tRel = path.relative(root, target).split(path.sep).join('/')
      const toPkg = packageOf(tRel)
      // How the specifier is written.
      if (how === 'own' && found.pkg !== fromPkg) return report(`"${spec}" is ${found.pkg}'s own name for its files. From ${fromPkg === 'app' ? 'a site' : fromPkg}, write @pet-adopt/${found.pkg}/….`)
      if (how === 'package' && found.pkg === fromPkg && from !== 'glue') return report(`"${spec}" names this package from inside it. Write #${fromPkg}/….`)
      if (how === 'relative' && toPkg !== fromPkg && from !== 'glue')
        return report(`Import "${spec}" leaves the package. Write @pet-adopt/<package>/…, or @pet-adopt/site-config/config and /blocks for the site's config files.`)
      if (toPkg === null) return // a plugin's source or the docs, reached by path from a check
      // The order of the packages: never upwards, for values and for types.
      if (toPkg !== fromPkg && RANK[toPkg] >= RANK[fromPkg]) return report(`${fromPkg} must not import ${toPkg} (${tRel}): packages import only the ones below them (core, site, admin, next, then a site).`)
      const to = layerOf(tRel)
      if (to === null) return
      if (from === 'glue') return // an entry point may import everything below it, other entry points' helpers included
      if (to === 'glue') return report(`${from} imports an entry point (${tRel}). Move what it needs into a module.`)
      const action = fileDirective(target) === 'use server'
      if (typeOnly) {
        // Types may point down or sideways, and from shared into core (same package). Never up a package.
        const ok = MAY_IMPORT[from].includes(to) || (from === 'core/shared' && to === 'core')
        if (!ok) report(`${from} must not import types from ${to} (${tRel}): move it down to a layer ${from} may import (core/shared for shared types).`)
        return
      }
      if (!MAY_IMPORT[from].includes(to)) return report(`${from} must not import ${to} (${tRel}).`)
      // A route module is the body of a route file, so it may register like one (the page builder's
      // does, to pick up an edited block config after a hot reload).
      if (REGISTRATIONS.includes(tRel) && from !== 'site' && !ROUTE_MODULE.test(rel))
        return report(`${tRel} hands the site's code to core: only entry points (@pet-adopt/next, scripts, route files and their modules in src/routes) and the site package import it.`)
      if (browserBound && isServerModule(tRel, target))
        return report(`${rel} may run in the browser${ownClient ? '' : ' (no SERVER_MODULES entry)'}: it must not import the server-only module ${tRel}.`)
      if (browserBound && to === 'core' && !action)
        report(`${rel} may run in the browser${ownClient ? '' : ' (no SERVER_MODULES entry)'}: import core only through core/shared, \`import type\` or a 'use server' file, not ${tRel}.`)
    }

    return {
      Program: (n) => {
        if (ownClient && SERVER_MODULES.includes(rel)) context.report({ node: n, message: `${rel} is listed in SERVER_MODULES but carries 'use client'.` })
      },
      ImportDeclaration: (n) => check(n, n.source, isTypeOnly(n)),
      ExportNamedDeclaration: (n) => n.source && check(n, n.source, isTypeOnly(n)),
      ExportAllDeclaration: (n) => check(n, n.source, n.exportKind === 'type'),
      ImportExpression: (n) => n.source.type === 'Literal' && check(n, n.source, false),
    }
  },
}

export const boundariesPlugin = { rules: { boundaries: boundariesRule } }
