// withPetAdopt(): what a site's next.config needs for Pet Adopt, added to the site's own settings.
//
// This file runs when Next reads next.config.ts, before anything is compiled, and Node loads it as
// it is (type stripping). So it stays one file: it imports only `node:` modules and types, never
// another file of this package or anything of the engine, and it uses no TypeScript that needs
// compiling (enums, namespaces, parameter properties).
import { readFileSync } from 'node:fs'
import path from 'node:path'

import type { NextConfig } from 'next'

/**
 * Every package a site uses that is installed from local source (`workspace:`, `link:` or
 * `file:`), following those packages' own local dependencies too (the engine's packages, a plugin's
 * shared helpers). pnpm links each package's dependencies into its own node_modules, which is where
 * they are read.
 */
export function localSourcePackages(packageDir: string = process.cwd(), found = new Set<string>()): string[] {
  const pkg = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as Record<string, Record<string, unknown> | undefined>
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })) {
    if (typeof version !== 'string' || !/^(workspace|link|file):/.test(version) || found.has(name)) continue
    found.add(name)
    localSourcePackages(path.join(packageDir, 'node_modules', name), found)
  }
  return [...found].sort()
}

// Content-Security-Policy for the public site, the admin and the page builder.
//  - Inline scripts stay allowed: Next.js emits inline bootstrap scripts, and a
//    nonce would force every page to render per request, which ends the page caching.
//    Everything else is locked down: no other script origins, no eval in production, no plugins,
//    no framing by other sites, forms and <base> only to this site.
//  - Images come from this site (uploads are served through /media), plus data:/blob: for
//    previews in the admin, plus the hosts in CSP_IMG_SRC, if any (see extraImageHosts below).
//  - The only thing that may be embedded is a Google Maps embed (see safeMapEmbed in lib/links.ts).
//  - Development also needs eval (React refresh) and websockets (hot reload).
//  - Captcha services (the form builder's spam protection, src/captcha-widget.tsx in the plugin):
//    their scripts, frames and checks, limited to their captcha paths where the service allows it.
//    Fixed here because the CSP is fixed when the site is built and the chosen service lives in the database;
//    nothing loads from them unless the owner switched protection on.
// Set CSP_REPORT_ONLY=1 to report violations in the browser console without blocking anything.
const CAPTCHA_SCRIPTS = 'https://challenges.cloudflare.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://hcaptcha.com https://*.hcaptcha.com'
const CAPTCHA_FRAMES = 'https://challenges.cloudflare.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/ https://hcaptcha.com https://*.hcaptcha.com'
// Other sites that pictures may be loaded from, for a plugin whose pictures are not uploads (the
// Instagram feed plugin's README says which hosts it needs). None by default: a site only talks to
// another company's servers when whoever runs it says so. CSP_IMG_SRC is a list of https hosts
// separated by spaces, each optionally starting with "*." for its subdomains. Anything else stops
// the start, so a typing mistake cannot quietly widen the policy.
function extraImageHosts(): string {
  const hosts = (process.env.CSP_IMG_SRC ?? '').split(/\s+/).filter(Boolean)
  for (const host of hosts) {
    if (!/^https:\/\/(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) {
      throw new Error(`CSP_IMG_SRC: "${host}" is not allowed. Use https hosts separated by spaces, such as https://*.example.com (lower case, no path, no port).`)
    }
  }
  return hosts.length ? ` ${hosts.join(' ')}` : ''
}
const CAPTCHA_CONNECT = 'https://www.google.com/recaptcha/ https://hcaptcha.com https://*.hcaptcha.com'

const isDev = () => process.env.NODE_ENV !== 'production'
const siteURL = () => (process.env.NEXT_PUBLIC_SERVER_URL ?? '').trim()

/** The Content-Security-Policy header's value, from the environment as it is now. */
export function buildCsp(): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev() ? " 'unsafe-eval'" : ''} ${CAPTCHA_SCRIPTS}`,
    "style-src 'self' 'unsafe-inline' https://hcaptcha.com https://*.hcaptcha.com",
    `img-src 'self' data: blob:${extraImageHosts()}`,
    "font-src 'self' data:",
    `connect-src 'self'${isDev() ? ' ws: wss:' : ''} ${CAPTCHA_CONNECT}`,
    // 'self': the admin pages table previews pages in an iframe (/edit/<id>/preview).
    // YouTube (no-cookie) and Vimeo: the Video block, which only frames URLs built by safeVideoEmbed.
    `frame-src 'self' https://www.google.com/maps/ https://www.youtube-nocookie.com https://player.vimeo.com ${CAPTCHA_FRAMES}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    // Only meaningful (and safe) when the site is served over HTTPS.
    ...(siteURL().startsWith('https://') ? ['upgrade-insecure-requests'] : []),
  ].join('; ')
}

/** The headers Pet Adopt sends on every address. */
export function securityHeaders(): { key: string; value: string }[] {
  return [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    // Stops other sites from framing the site, the admin or the page builder.
    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    // Browsers that have seen the site over HTTPS keep using it for a year, so a later plain-HTTP
    // request cannot be intercepted. Only when the site's own address is https (never for local http).
    ...(siteURL().startsWith('https://') ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] : []),
    {
      key: process.env.CSP_REPORT_ONLY === '1' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy',
      value: buildCsp(),
    },
  ]
}

// Native database drivers and sharp must be loaded from node_modules at runtime, not bundled.
// Never an engine package (@pet-adopt/*): its `'use cache'` functions would silently stop caching.
const SERVER_EXTERNAL = ['@countrystatecity/countries', '@libsql/client', 'libsql', 'nodemailer', 'pg', 'sharp', 'undici']

/**
 * The engine reads the site's plugin list and plugin blocks through two fixed names instead of a
 * path into the site. Both names point at the site's own files, in every module graph: pages, server
 * actions, instrumentation and the browser. Paths are relative to the site's folder. The site's
 * tsconfig.json "paths" maps the same two names for the type checker and for tsx (the commands and
 * check:backend): keep the two lists in step. The stand-in package, @pet-adopt/site-config, throws
 * if it is ever loaded.
 */
const SITE_CONFIG = {
  '@pet-adopt/site-config/config': './pet-adopt.config.ts',
  '@pet-adopt/site-config/blocks': './pet-adopt.blocks.ts',
}

const union = (...lists: (readonly string[] | undefined)[]) => [...new Set(lists.flatMap((list) => list ?? []))].sort()

/**
 * Adds Pet Adopt to a site's Next config. The site's own settings are kept; what Pet Adopt needs is
 * added to them. The site's folder is the working directory (where `next` runs), unless the site
 * names it: `withPetAdopt(config, { dir })`, for a Next started from another folder.
 */
export function withPetAdopt(config: NextConfig = {}, options: { dir?: string } = {}): NextConfig {
  const headers = securityHeaders() // read now: a mistake in CSP_IMG_SRC stops the start
  return {
    ...config,
    serverExternalPackages: union(config.serverExternalPackages, SERVER_EXTERNAL),
    // Packages installed from local source (the engine's packages in this repository, the workspace
    // plugins and SDK, or a plugin in a local folder) ship TypeScript, so Next compiles them. Worked
    // out from package.json, so adding a plugin never needs an edit. A plugin from npm ships compiled
    // JavaScript and is left out.
    transpilePackages: union(config.transpilePackages, localSourcePackages(options.dir)),
    experimental: {
      ...config.experimental,
      // Uploads go through server actions; the app allows images up to 10 MB.
      serverActions: { ...config.experimental?.serverActions, bodySizeLimit: '11mb' },
    },
    images: {
      ...config.images,
      // Uploaded images are served by the media route.
      // check-paths: allow a pattern for next/image, which no base path of the public site would move
      localPatterns: [...(config.images?.localPatterns ?? []), { pathname: '/media/**' }],
    },
    // The homepage's slug is "home" but its address is /. Redirected here, before any rendering: the
    // same redirect() inside the cached page answered its first request with the Location header twice
    // (Next 16.4.5 under Cache Components). The page keeps its own redirect as a fallback.
    async redirects() {
      const own = (await config.redirects?.()) ?? []
      return [{ source: '/home', destination: '/', permanent: false }, ...own]
    },
    async headers() {
      const own = (await config.headers?.()) ?? []
      return [{ source: '/:path*', headers }, ...own]
    },
    turbopack: {
      ...config.turbopack,
      resolveAlias: { ...config.turbopack?.resolveAlias, ...SITE_CONFIG },
    },
  }
}
