// The `pet-adopt/boundaries` lint rule, used by eslint.config.mjs.
//
// Keeps apps/web/src inside the package split planned for Pet Adopt as packages
// (core/shared <- core <- site <- admin <- entry points):
//   - core/shared: pure, browser-safe modules (the future @pet-adopt/core/shared entry);
//   - core: the database, the data layer, server actions, the plugin runtime (@pet-adopt/core);
//   - site: the public renderer, the page builder's blocks (@pet-adopt/site);
//   - admin: the admin screens, editors, sign-in and setup (@pet-adopt/admin);
//   - glue: entry points (route files, src/instrumentation.ts, scripts/), which may import anything.
// Nothing imports upwards, nothing imports an entry point, and code that may run in the browser
// reaches core only through core/shared, `import type` and server actions ('use server' files).
//
// A new file is placed by its path (`layerOf` below). Lists to keep up to date: SHARED for a pure
// module the browser needs from core, SERVER_MODULES for a site or admin module that runs on the
// server only and imports core.
import fs from 'node:fs'
import path from 'node:path'

// ---- the table (paths relative to apps/web, POSIX) -------------------------------------------------

/** Pure, browser-safe modules: the future @pet-adopt/core/shared entry. */
export const SHARED = [
  'src/lib/activity.ts', 'src/lib/age.ts', 'src/lib/email-template.ts', 'src/lib/links.ts', 'src/lib/options.ts',
  'src/lib/phone.ts', 'src/lib/places.ts', 'src/lib/rich-text.ts', 'src/lib/slugify.ts', 'src/lib/theme.ts', 'src/lib/whatsapp.ts',
  'src/lib/media-name.ts', 'src/lib/pet-seo.ts', 'src/lib/pet-timeline.ts',
  'src/lib/paths.ts', // sitePath, adminPath, mediaUrl: every layer builds addresses with it
  'src/lib/unwrap-result.ts', // unwrapResult: admin screens and the site's pet picker
  'src/puck/data.ts', 'src/puck/sanitize.ts', // the page builder (browser) and the data layer both use them
  'src/puck/plugin-block-options.ts', // the checks of plugin block options: the editor and core's loader
  'src/plugins/icon.ts', // the NavIcon types and toNavIcon: the registry, the sidebar and the site's block icons
]
/** Core files that live outside core's folders today (moving them into packages comes later). */
const CORE_FILES = [
  'src/puck/actions.ts', 'src/puck/plugin-block-data.ts', 'src/app/(editor)/edit/[id]/actions.ts', 'src/app/(setup)/setup/storage-check.ts',
]
const SITE_FILES = ['src/lib/color-mode.ts', 'src/lib/pet-placeholders.ts']
const ADMIN_FILES = ['src/lib/utils.ts', 'src/lib/auth-provider-errors.ts', 'src/lib/pagination.ts']
/**
 * Site and admin modules that run on the server only and may import core at run time. Everything
 * else in site and admin is held to the browser's rule, because a module without 'use client' still
 * runs in the browser when a client component imports it (MediaPickerDialog, the Puck configs).
 * A file here must never carry 'use client', and code that may run in the browser must not import it.
 */
const SERVER_MODULES = [
  'src/puck/server.ts',
  'src/puck/register-block-configs.ts',
  'src/components/site/BuilderContent.tsx', // draws saved layouts with Puck's RSC entry; route files only
  'src/components/admin/AdminShell.tsx',
  'src/components/admin/PluginWidgets.tsx',
  'src/components/admin/plugins/PluginOverview.tsx',
  'src/lib/admin/unwrap.ts',
]
/**
 * Modules that hand the site's code to core (a `globalThis` slot). Only entry points and the site
 * itself import them: core finds what they provide at run time and never imports them.
 */
const REGISTRATIONS = ['src/puck/register-block-configs.ts']
// Entry points: Next's route files, src/instrumentation.ts (core's future `register()`) and scripts
// (core's future commands, run with the site registered: seed and check:backend import
// src/puck/register-block-configs.ts for that). They may import every layer.
const ENTRY_POINT = /^scripts\/[^/]+\.(ts|mjs)$|^src\/app\/(.+\/)?(page|layout|route|not-found|error|global-error|loading|template|default)\.(ts|tsx)$|^src\/app\/(robots|sitemap|manifest)\.ts$|^src\/(instrumentation|proxy)\.ts$/
/** Packages that must never reach the browser or core/shared. */
const SERVER_PACKAGES = /^(node:|drizzle-orm|@libsql\/|pg$|pg\/|sharp$|nodemailer|undici|better-auth|@aws-sdk\/|@countrystatecity\/|qrcode$|next\/(cache|headers|server)$|server-only$)/
/** Packages core and core/shared must not load at run time (UI belongs to site and admin). */
const UI_PACKAGES = /^(@pet-adopt\/ui|react-icons|swr$|nuqs|react-hook-form|@hookform\/|@tiptap\/|react-dropzone|react-easy-crop|@tanstack\/react-table|@base-ui\/|@puckeditor\/core|zod$)/

export function layerOf(rel) {
  if (ENTRY_POINT.test(rel)) return 'glue'
  if (SHARED.includes(rel)) return 'core/shared'
  if (CORE_FILES.includes(rel)) return 'core'
  if (SITE_FILES.includes(rel)) return 'site'
  if (ADMIN_FILES.includes(rel)) return 'admin'
  if (/^src\/(db|server|plugins)\//.test(rel)) return 'core'
  if (/^src\/(lib\/admin|lib\/zod-schema|components\/(admin|auth|setup))\//.test(rel)) return 'admin'
  if (/^src\/(puck|components\/site|app\/\(frontend\))\//.test(rel)) return 'site'
  if (rel.startsWith('src/app/')) return 'admin' // client forms, editors, providers and search params beside the admin routes
  if (rel.startsWith('src/lib/')) return 'core'
  return null // outside the zones (config files at the app root, other packages that reuse this config)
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

function resolveLocal(spec, fromAbs, root) {
  let base
  if (spec.startsWith('@/')) base = path.join(root, 'src', spec.slice(2))
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(fromAbs), spec)
  else return null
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

const isTypeOnly = (node) => {
  if (node.importKind === 'type' || node.exportKind === 'type') return true
  const specs = node.specifiers || []
  return specs.length > 0 && specs.every((s) => s.importKind === 'type' || s.exportKind === 'type')
}

export const boundariesRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep apps/web inside the planned package boundaries (core/shared, core, site, admin, entry points).' },
    schema: [{ type: 'object', properties: { root: { type: 'string' } }, additionalProperties: false }],
  },
  create(context) {
    const root = context.options[0]?.root ?? context.cwd
    const fileAbs = context.filename
    const rel = path.relative(root, fileAbs).split(path.sep).join('/')
    const from = layerOf(rel)
    if (from === null || from === 'glue') return {}
    const own = context.sourceCode.ast.body.find((s) => s.type === 'ExpressionStatement' && s.directive)?.directive ?? null
    const ownClient = own === 'use client'
    const browserBound = (from === 'site' || from === 'admin') && (ownClient || !SERVER_MODULES.includes(rel))

    function check(node, source, typeOnly) {
      if (!source || typeof source.value !== 'string') return
      const spec = source.value
      const report = (message) => context.report({ node: source, message })
      // Browser-bound covers files without the directive that a client file loads (the page builder's
      // block configs, say), not only 'use client' files themselves.
      if ((browserBound || from === 'core/shared') && !typeOnly && SERVER_PACKAGES.test(spec))
        return report(`${ownClient ? "A 'use client' file" : browserBound ? 'Code that runs in the browser' : 'core/shared'} must not import "${spec}" (server only).`)
      if ((from === 'core' || from === 'core/shared') && !typeOnly && UI_PACKAGES.test(spec))
        return report(`${from} must not import "${spec}" at run time (UI belongs to site and admin).`)
      const target = resolveLocal(spec, fileAbs, root)
      if (!target) return
      const tRel = path.relative(root, target).split(path.sep).join('/')
      if (tRel.startsWith('..') || (!tRel.startsWith('src/') && !tRel.startsWith('scripts/')))
        return report(`Import "${spec}" leaves src/. Use @pet-adopt/site-config/config or /blocks for the site's config files.`)
      const to = layerOf(tRel)
      if (to === null) return
      if (to === 'glue') return report(`${from} imports an entry point (${tRel}). Move what it needs into a module.`)
      const action = fileDirective(target) === 'use server'
      if (typeOnly) {
        // Types may point down or sideways, and from shared into core (same package). Never up a package.
        const ok = MAY_IMPORT[from].includes(to) || (from === 'core/shared' && to === 'core')
        if (!ok) report(`${from} must not import types from ${to} (${tRel}): move it down to a layer ${from} may import (core/shared for shared types).`)
        return
      }
      if (!MAY_IMPORT[from].includes(to)) return report(`${from} must not import ${to} (${tRel}).`)
      if (REGISTRATIONS.includes(tRel) && from !== 'site')
        return report(`${tRel} hands the site's code to core: only entry points (src/instrumentation.ts, scripts, route files) and the site import it.`)
      if (browserBound && SERVER_MODULES.includes(tRel))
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
