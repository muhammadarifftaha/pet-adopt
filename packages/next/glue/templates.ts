/**
 * The route files Pet Adopt generates in a site's app folder, as data: one template per file.
 *
 * A route file only re-exports a route module and states Next's segment config as literals (Next
 * reads the config from the route file itself and nowhere else). render.ts turns a template into
 * the file's text; `pnpm check:glue` proves the files in src/app are exactly these.
 *
 * Changing a template so that its text changes for the same settings means raising its `version`:
 * history.json records the hash each version gave, and `pnpm check:glue` fails when one changes.
 */
import type { Area, StyleKey } from './settings'

export type Template = {
  /** `<area>.<name>`, unique: written in the file's first line and in the manifest. */
  id: string
  /** Raised whenever the rendered text changes for the same settings. */
  version: number
  /** The file, relative to the app folder; `{public}` stands for the public route group. */
  path: string
  /** An error boundary: Next needs `'use client'` in the route file itself. */
  client?: true
  /** Stylesheet imports, in this order (the order is the order of the CSS on the page). */
  styles?: StyleKey[]
  /** Which area's modules the file re-exports from. */
  area: Area
  /** The route module's name inside its area. */
  module: string
  /** The exports the file passes on. */
  names: string[]
  /** Segment config, written as literals, in this order. */
  config?: Record<string, string | number | boolean>
}

export const TEMPLATES: Template[] = [
  // The public site.
  { id: 'site.layout', version: 2, path: '{public}/layout.tsx', styles: ['tailwind', 'fonts', 'site'], area: 'site', module: 'layout', names: ['default', 'generateMetadata'] },
  { id: 'site.home', version: 2, path: '{public}/page.tsx', area: 'site', module: 'home', names: ['default', 'generateMetadata'], config: { ensureStatic: 'navigation' } },
  { id: 'site.not-found', version: 2, path: '{public}/not-found.tsx', area: 'site', module: 'not-found', names: ['default'] },
  { id: 'site.pets', version: 2, path: '{public}/pets/page.tsx', area: 'site', module: 'pets', names: ['default', 'generateMetadata'], config: { instant: false } },
  { id: 'site.pet-page', version: 2, path: '{public}/pets/[slug]/page.tsx', area: 'site', module: 'pet-page', names: ['default', 'generateMetadata', 'generateStaticParams'], config: { ensureStatic: 'navigation', instant: false } },
  { id: 'site.page', version: 2, path: '{public}/[slug]/page.tsx', area: 'site', module: 'page', names: ['default', 'generateMetadata', 'generateStaticParams'], config: { ensureStatic: 'navigation', instant: false } },

  // The admin: three catch-all pages (the main one, Email, Authentication) inside their layouts.
  { id: 'admin.root-layout', version: 2, path: '(admin)/layout.tsx', styles: ['tailwind', 'fonts'], area: 'admin', module: 'root-layout', names: ['default', 'generateMetadata'], config: { instant: false } },
  { id: 'admin.shell-layout', version: 2, path: '(admin)/admin/layout.tsx', area: 'admin', module: 'shell-layout', names: ['default'] },
  { id: 'admin.error', version: 2, path: '(admin)/admin/error.tsx', client: true, area: 'admin', module: 'error', names: ['default'] },
  { id: 'admin.loading', version: 2, path: '(admin)/admin/loading.tsx', area: 'admin', module: 'loading', names: ['default'] },
  { id: 'admin.main', version: 2, path: '(admin)/admin/[[...path]]/page.tsx', area: 'admin', module: 'main', names: ['default', 'generateMetadata'], config: { instant: false } },
  { id: 'admin.email-layout', version: 2, path: '(admin)/admin/email/layout.tsx', area: 'admin', module: 'email-layout', names: ['default'] },
  { id: 'admin.email', version: 2, path: '(admin)/admin/email/[[...path]]/page.tsx', area: 'admin', module: 'email', names: ['default', 'generateMetadata'], config: { instant: false } },
  { id: 'admin.authentication-layout', version: 2, path: '(admin)/admin/authentication/layout.tsx', area: 'admin', module: 'authentication-layout', names: ['default'] },
  { id: 'admin.authentication', version: 2, path: '(admin)/admin/authentication/[[...path]]/page.tsx', area: 'admin', module: 'authentication', names: ['default', 'generateMetadata'], config: { instant: false } },

  // The page builder, the email builder and the previews.
  { id: 'editor.layout', version: 2, path: '(editor)/layout.tsx', styles: ['puck', 'fonts', 'site', 'editor'], area: 'editor', module: 'layout', names: ['default', 'generateMetadata'], config: { instant: false } },
  { id: 'editor.error', version: 2, path: '(editor)/error.tsx', client: true, area: 'editor', module: 'error', names: ['default'] },
  { id: 'editor.main', version: 2, path: '(editor)/edit/[[...path]]/page.tsx', area: 'editor', module: 'main', names: ['default', 'generateMetadata'], config: { instant: false } },

  // Sign-in, invites, password resets and email confirmation.
  { id: 'auth.layout', version: 2, path: '(auth)/layout.tsx', styles: ['tailwind', 'fonts'], area: 'auth', module: 'layout', names: ['default', 'generateMetadata'], config: { instant: false } },
  { id: 'auth.error', version: 2, path: '(auth)/error.tsx', client: true, area: 'auth', module: 'error', names: ['default'] },
  { id: 'auth.login', version: 2, path: '(auth)/admin/login/page.tsx', area: 'auth', module: 'login', names: ['default'], config: { instant: false } },
  { id: 'auth.invite', version: 2, path: '(auth)/admin/invite/page.tsx', area: 'auth', module: 'invite', names: ['default', 'metadata'], config: { instant: false } },
  { id: 'auth.reset-password', version: 2, path: '(auth)/admin/reset-password/page.tsx', area: 'auth', module: 'reset-password', names: ['default', 'metadata'], config: { instant: false } },
  { id: 'auth.confirm-email', version: 2, path: '(auth)/admin/confirm-email/page.tsx', area: 'auth', module: 'confirm-email', names: ['default', 'metadata'], config: { instant: false } },

  // The first-time setup.
  { id: 'setup.layout', version: 2, path: '(setup)/layout.tsx', styles: ['tailwind', 'fonts'], area: 'setup', module: 'layout', names: ['default', 'generateMetadata'], config: { instant: false } },
  { id: 'setup.error', version: 2, path: '(setup)/error.tsx', client: true, area: 'setup', module: 'error', names: ['default'] },
  { id: 'setup.page', version: 2, path: '(setup)/setup/page.tsx', area: 'setup', module: 'setup', names: ['default', 'metadata'], config: { instant: false } },

  // The machine routes.
  { id: 'handler.auth', version: 2, path: 'api/auth/[...all]/route.ts', area: 'handlers', module: 'auth', names: ['GET', 'POST'] },
  { id: 'handler.media', version: 2, path: 'media/[...path]/route.ts', area: 'handlers', module: 'media', names: ['GET'] },
  { id: 'handler.health', version: 2, path: 'health/route.ts', area: 'handlers', module: 'health', names: ['GET'] },
  { id: 'handler.robots', version: 2, path: 'robots.ts', area: 'handlers', module: 'robots', names: ['default'] },
  { id: 'handler.sitemap', version: 2, path: 'sitemap.ts', area: 'handlers', module: 'sitemap', names: ['default'] },
]
