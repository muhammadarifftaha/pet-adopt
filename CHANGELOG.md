# Changelog

What changed in each release, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

**Versions:** the project is below 1.0, so a minor version (0.2.0) may need action from you when you update, and a patch version (0.1.1) never does. Anything that needs action is listed under **Upgrading** in that release. Each release is a git tag (`v0.1.0`), and the npm packages carry the same version number. To update a site, see [Updating](https://pet-adopt.dev/docs/developers/deployment/backups-and-updates#updating) in the deployment guide.

## Unreleased

### Running it

- **Demo mode:** `PET_ADOPT_DEMO=1` runs the site as a public demo, as at [demo.pet-adopt.dev](https://demo.pet-adopt.dev): no database or storage of its own (each server keeps a throwaway copy with the sample content, filled again every `DEMO_RESET_MINUTES`, default 60), the admin open to every visitor with one button, a banner on every page, and no search engine indexing. Email, uploads, the forms' spam protection and anything that could lock visitors out of the shared account are turned off, public forms show their thank-you without storing the answers, and the server refuses to start while a database or storage setting is present. `check:demo` and a CI job cover it. See [The public demo](https://pet-adopt.dev/docs/developers/contributing/demo).

### The site

- **The engine is in packages.** The code that was in `apps/web/src` now lives in four workspace packages: `packages/core` (the database, the data layer, server actions, the plugin runtime, the machine routes), `packages/site` (the public pages and the page builder's blocks), `packages/admin` (the admin, the builders, sign-in and setup) and `packages/next` (`withPetAdopt()` for `next.config.ts`, `register()` for `instrumentation.ts`, the route files' templates, and the checks). `apps/web` keeps the site's own files: its settings, `next.config.ts`, `pet-adopt.config.ts`, `pet-adopt.blocks.ts` and the generated route files. Nothing changes for visitors or in the admin, and the packages are not published yet.
- **Route files are generated.** `apps/web/src/app` now holds 32 short files that each re-export a route module of a package (`@pet-adopt/site/routes/...`, `@pet-adopt/admin/routes/...`, `@pet-adopt/core/routes/handlers/...`) and state their segment settings; the admin and the builders sit behind catch-all routes driven by `packages/admin/src/lib/admin/route-table.ts`. `pnpm check:glue` (also in CI) fails when a file under `src/app` differs from its template. Pages, titles and permissions are unchanged.
- **Unknown addresses under `/admin` and `/edit`** answer 200 with the "not found" page inside, as an unknown pet or page id already did (signed-out visitors go to the sign-in page). They answered 404. `/edit` on its own shows the builders' "not found" page, not the public site's.
- **The admin's first page loads more JavaScript** (about 700 KB gzipped, from 335 to 600 KB depending on the page), and then nothing more as you move between its screens. Email and Authentication are unchanged.
- **Fixed:** a plugin's screens could fail with "This plugin storage does not belong to any plugin" until the server restarted, after a public page and then a sign-in request were the first things a new server answered.

### Upgrading

- **A site with its own changes under `apps/web/src`, `apps/web/scripts` or `apps/web/drizzle`** will meet conflicts when it updates: those files moved, unchanged apart from their import lines, to `packages/core`, `packages/site`, `packages/admin` and `packages/next` (same path under each package's `src/`; `drizzle/` and the commands that need only the data layer are in `packages/core`). Git follows most of the moves; apply the rest of your changes to the file's new place. Imports are written `#core/...`, `#site/...` or `#admin/...` inside a package and `@pet-adopt/<package>/...` across packages, no longer `@/...`.
- **A site with its own files under `apps/web/src/app`** must move them: pages and handlers to a route module in a package's `src/routes` with a template (`packages/next/glue`), components and helpers to that package's `src/components` or `src/lib`. `pnpm check:glue` names each file.
- **Commands:** every `pnpm` command from the repository root works as before. Two moved to the core package: `pnpm --filter @pet-adopt/web check:inlined` and `generate:inlined` are now `pnpm --filter @pet-adopt/core check:inlined` and `generate:inlined`. `apps/web/next.config.ts` is short now: add your own Next settings to the object it passes to `withPetAdopt()`.
- **Hosting:** nothing to change. A host that builds from `apps/web` (Vercel's Root Directory) keeps doing so, and still needs the files outside that folder, as it already did for the plugins.

### Plugins

- **`host().isDemo()`** (`@pet-adopt/plugin-sdk`): whether the site runs as the public demo. The Instagram feed plugin uses it to refuse connecting an account, its app keys, refreshing and pins there, and the form builder to switch its spam protection off; those plugin versions need an SDK with it.

## 0.2.0 (29 Nov 2026)

The site moves to Next.js Cache Components. Visitors see the same pages; a few things change for whoever runs the site (see **Upgrading**). A minor version for that reason; the npm packages only have small changes, and share the number.

### The site

- **Caching:** public reads are cached with Next.js Cache Components (`cacheComponents` and `partialPrefetching` in `apps/web/next.config.ts`). A change saved in the admin shows on the next request. Otherwise a page refreshes in the background after a minute, and one nobody asked for in an hour is rebuilt on its next request. Unknown pet and page addresses are real 404s from the first request.
- **CDN headers:** pages send `s-maxage=60, stale-while-revalidate=3540` (it was `stale-while-revalidate=31535940`).
- **Link-preview services and Bing** (WhatsApp, Facebook, X, Bingbot and the like) get a page drawn for each request, not the cached copy. A CDN in front hides that.
- **Search engines:** `robots.txt` and `sitemap.xml` follow `SEARCH_INDEXING` on every request; a page's own `noindex` follows it after that page's next refresh. The sitemap now refreshes as soon as a pet or a page changes, and otherwise at most every 10 minutes.
- **Fixed:** publishing the Pet page template refreshes every pet's page at once (it used to wait for the minute's refresh).
- **Fixed:** the **Delete** button on the pet list deletes the pet, after a confirmation that says what goes (the pet, its timeline updates and its page; its photos stay in the media library). It did nothing before.
- **Fixed:** the page that confirms an email address is titled "Confirm your email" for a first confirmation too (it always said "Confirm new email").
- **Builds with no database** (CI, container images) work. The pages are rebuilt on their first request after the server starts.
- **The admin** works as before. In production, a signed-out request for an admin address answers 200 and the page sends the browser to the sign-in page (it was a 307), and an admin address that does not exist answers 200 with the "not found" screen.

### Running it

- **`check:routes`:** `pnpm --filter @pet-adopt/web check:routes` asks a running production build for what only a real server shows: status codes, cache headers and real 404s. CI now builds once with no database, then builds a seeded site, starts it and runs the check. `check:backend` has four new checks.

### Upgrading

- **Uptime monitors** should watch `/health`, not an admin address (see above).
- **More than one server:** each keeps its own cache, as before. A save refreshes the server that handled it; the others catch up within about a minute. A cache shared by every server (Next.js's `cacheHandlers`) is not provided.
- **Your own code in `apps/web`:** route segment configs such as `export const dynamic` and `export const revalidate` are build errors now. A new page in the admin, the builders, sign-in or setup exports `instant = false` and reads the session (or calls `connection()`) before the database or the clock. Public reads go through `src/lib/queries.ts`, never `'use cache'` in `src/server`.
- **The npm packages:** update the three together. They share the version, and the plugins take `@pet-adopt/plugin-sdk` `^0.2.0` as a peer.
- **Plugin authors:** a block loader's result is kept for about a minute for every visitor (`null` included) and dropped by `host().revalidateSite()`, which you call from the server action that made a change. A loader must not call host services that read the request (`requirePermission`, `requireUser`, `requireAdmin`, `clientAddress`).

### Packages

- **`@pet-adopt/plugin-form-builder`:** redraws the site's pages after a form is changed or deleted, or the spam protection is saved, so pages with a Form block follow at once. With 0.1.1 they catch up within about a minute.
- **`@pet-adopt/plugin-sdk`:** doc comments only: a block loader's result is kept for about a minute, what a loader may call, and when `revalidateSite()` works.
- **`@pet-adopt/plugin-instagram-feed`:** no change; the new number keeps it in step with the others.

## 0.1.1 (28 Nov 2026)

The npm packages catch up with the repository. Nothing to do when you update.

### Packages

- **`@pet-adopt/plugin-sdk`:** TSDoc that matches what the site does: plugin storage and migrations, the host services, `consumeAttempt` (keep `windowMs` to two hours or less), block loaders and `provideHost`.
- **`@pet-adopt/plugin-form-builder`:** the Form block's notice in the page builder covers a form that could not be read as well as a deleted one, plus small fixes in the form editor, the visitor's form and the captcha widget.
- **`@pet-adopt/plugin-instagram-feed`:** small fixes on the dashboard card and the pinned posts screen.
- **Provenance:** published from the repository's workflow, so each package links to the commit and run that built it.

0.1.0 of the three packages was published from the repository before these review fixes were merged; the site itself (a clone) had them from the start.

## 0.1.0 (28 Nov 2026)

The first tagged release. A site starts as a clone of this repository.

### The site

- **Catalogue:** a searchable, filterable list of adoptable pets with a page for each pet, and contact through WhatsApp or social media. Visitors have no accounts.
- **Pages:** a drag-and-drop page builder with drafts, autosave, publishing, version history and restore. The homepage, the Pets page and the layout of every pet's page are edited the same way.
- **Pet timeline:** dated updates on each pet's page (a title, rich text and photos), posted from the pet's screen in the admin and drawn by the **Pet timeline** block of the Pet page template.
- **Themes:** built-in presets and saved custom themes, with light and dark modes and contrast checks.
- **Search and sharing:** `sitemap.xml`, `robots.txt`, canonical addresses, share cards and structured data.

### The admin

- **Content:** pets, pages and a media library. Uploads have their metadata removed without recompressing.
- **People:** four roles (admin, editor, developer, audit), email invites, archived accounts and account deletion.
- **Sign-in:** passwords, two-factor with an authenticator app, and your own OAuth 2 or OpenID Connect providers.
- **Email:** a built-in SMTP sender and an email template builder.
- **Activity log:** who changed what and when, without storing the values.
- **First-time setup:** a one-time setup link in the server's log, then a short guided setup.
- **Region:** a country and a time zone for the site, and a country for each pet.

### Plugins

- **A plugin system:** admin screens, dashboard cards, a plugin's own database tables, default email templates and an email sender, through `@pet-adopt/plugin-sdk`.
- **Page builder blocks from plugins:** a plugin adds blocks with `definePluginBlock` and a server loader (`blockLoaders`). A site lists the blocks in `apps/web/pet-adopt.blocks.ts`, beside `pet-adopt.config.ts`. Blocks can fill a dropdown from the plugin's own records, appear in the Pet page template, and redraw the site after a change with `host().revalidateSite()`.
- **Form builder:** public forms with responses, email notifications, a privacy policy link and captcha spam protection. The **Form** block now lives in the plugin; pages saved before keep their forms.
- **Instagram feed:** a profile and its latest posts as a page builder block, for Business and Creator accounts, with pinned posts and a cached feed.
- **Adoption tips:** a small example plugin, in the repository for plugin authors to copy. It is not published to npm.
- **Plugin guide:** [in the docs](https://pet-adopt.dev/docs/developers/plugins), for writing, packaging and publishing a plugin.

### Packages

- **On npm:** the plugin SDK (`@pet-adopt/plugin-sdk`), the form builder (`@pet-adopt/plugin-form-builder`) and the Instagram feed (`@pet-adopt/plugin-instagram-feed`), shipped as compiled JavaScript with type declarations.
- **npm plugins in a site:** a site can install a plugin from npm, list it in `pet-adopt.config.ts` and its blocks in `pet-adopt.blocks.ts`. The styles of plugins named `@pet-adopt/plugin-*` are picked up by themselves; a plugin with another name needs one Tailwind `@source` line.
- **Releasing:** [the maintainer's runbook](https://pet-adopt.dev/docs/developers/contributing/releasing).

### Running it

- **Databases:** SQLite (a local file or hosted libSQL) or PostgreSQL, with migrations applied on build or on start.
- **Storage:** uploads go to any S3-compatible object storage.
- **`pnpm setup:env`:** writes `apps/web/.env` with a new secret (and, for development, the local storage keys), for a first start with no hand editing.
- **`CSP_IMG_SRC`:** lets a site allow pictures from other https hosts, such as Instagram's for the Instagram feed. A wrong value stops the server at start, so a typing mistake cannot widen the policy.
- **Deployment guide:** [in the docs](https://pet-adopt.dev/docs/developers/deployment).
- **Documentation site:** `apps/docs`, built with Fumadocs, in two sections: one for the people who run a site, one for developers. Every page is also served as Markdown (`/llms.txt`, `/llms-full.txt`).
- **Security:** see [SECURITY.md](SECURITY.md) for the defaults and how to report a problem.
