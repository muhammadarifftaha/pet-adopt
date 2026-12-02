# Changelog

What changed in each release, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

**Versions:** the project is below 1.0, so a minor version (0.2.0) may need action from you when you update, and a patch version (0.1.1) never does. Anything that needs action is listed under **Upgrading** in that release. Each release is a git tag (`v0.1.0`), and the npm packages carry the same version number. To update a site, see [Updating](https://pet-adopt.dev/docs/developers/deployment/backups-and-updates#updating) in the deployment guide.

## 0.5.0 (2 Dec 2026)

Eight small blocks to build sections from, formatted text in the texts of many blocks, and Pets page filters that update the list without loading the page again. Nothing to do when you update.

### Added

- **Eight small blocks, in a new "Basics" group** at the top of the page builder's list, also offered in the Pet page template: **Heading**, **Rich text**, **Image**, **Button**, **Quote**, **Callout box**, **Map** and **Columns**. Each does one thing, so a section can be built from pieces instead of picked whole. See [Basics](https://pet-adopt.dev/docs/admin/pages#basics).
- **Columns** holds other blocks side by side: 2, 3 or 4 columns, equal or with one wide (two columns), with a choice of gap and of how they line up. On small screens the columns go one under another (four become two on a tablet first) unless the block is set to stay side by side. Lowering the number of columns moves the blocks of the removed columns into the last one left; nothing is deleted. A column cannot hold another Columns block.
- **Formatted text in blocks:** bold, italic, underline, bulleted and numbered lists, and links, in the text of the Text, Image + text and Call to action blocks, FAQ answers, the text of each adoption step, feature and way to help, every block's intro, and the Cost table's note. Each text holds up to 10,000 characters. Headings, captions, labels and the payment details stay plain. The usual keys work in these texts: Control or Command with B, I and U, with Shift and 8 or 7 for a list, with K for a link, and with Z to undo typing.
- **The Pet catalogue's filters can be hidden one by one** (Species, Age, Sex, Size, Status, Location), with a new **Filters shown** option under the switch that hides them all. Hiding a filter only removes its control: a link such as `/pets?species=cat` still filters, as it already did with the whole form hidden, and the shown filters keep a hidden one applied when a visitor presses Apply.
- **AI assistants** can use the new blocks, put blocks inside columns and write formatted text. `site_list_blocks` describes a formatted text option as `richText`.

### Changed

- **The catalogue's filters apply without loading the page again.** On the Pets page a dropdown updates the list at once and Location a moment after the last key; only the list changes, a search already seen in the visit comes back at once from the browser's memory, and the Back button steps through the searches. Addresses are unchanged (`/pets?species=cat&status=&page=2` means what it meant), screen readers hear the result after each change, and focus moves to the start of the list after Previous or Next. Without JavaScript the form, its Apply button and the paging links work as before. The list comes from a new public address, `/api/catalog`, which answers what the Pets page shows for the same filters, may be kept by a shared cache for a minute, and asks search engines not to index it. Each request carries a version that changes whenever a pet is saved or deleted (`?v=`), so a page opened after a save never gets a CDN's older copy, with no purge needed.
- **Text written before this release is kept as it was.** Nothing is converted when you update, and pages look the same. A text is saved in the new form the first time someone edits it in the page builder.
- A page draft holding formatted text that is not allowed (a link to a `javascript:` address, say, which only something other than the page builder could send) is refused with a message naming the block, instead of being saved without that text.
- **Public pages fill the window.** On a page shorter than the screen the footer now sits at the bottom of the window instead of part-way up with empty space under it.
- When the catalogue has no filter form and a link's filters match no pets, it says "No pets match this search" with a link to all pets. With no form and no filters it says "No pets to show right now."

### Fixed

- **A control character in a search no longer breaks it.** A NUL typed or linked into the Pets page's Location filter (`/pets?location=%00`), the admin pet search or the media search made the page fail on PostgreSQL, and on SQLite made the Location filter match every pet. Control characters are now dropped from searches before they reach the database, and the catalogue shows the cleaned text back.
- The hint in the page builder's link panel ("For example /pets/mochi…"), and the hints in the image picker's panel, were slightly too faint to read in light mode (4.35:1). Both panels now have a white background, which brings the hints to 4.5:1.
- **Maps from a pasted snippet keep their place.** When the link inside Google's "Copy HTML" snippet writes `&` as `&amp;` (as HTML often does), the map showed the whole world with no pin. The `&` is turned back now.
- **The Contact & map block takes the whole "Copy HTML" snippet**, as the Map block does. Before, only the snippet's `src` address worked there, and a pasted snippet drew no map.
- In the page builder, a block whose type is no longer available (its plugin was removed) no longer offers Duplicate: a copy would only be another block the site cannot show. Delete is still there.
- The page builder's Preview panel no longer has an `id` used twice on the page, which could make a screen reader name the wrong copy.

### Upgrading

- **A site made with `pnpm create pet-adopt`:** run `pnpm pet-adopt:update`, review what it changed, then `pnpm install`. Your `.env`, `pet-adopt.config.ts` and `pet-adopt.blocks.ts` are not touched.
- **A site that started as a clone:** `git pull`, `pnpm install`, `pnpm build`.
- **No migrations and no new settings.** Pages look the same after the update; a text is saved in the new formatted form only when someone next edits it in the page builder.
- **Going back to 0.4.x is not recommended** once a text has been edited: 0.4.x does not know formatted text and leaves such a text out of the page (it stays in the database and comes back when you update again).
- **A proxy or CDN that only lets some `/api/` addresses through** must also pass `GET /api/catalog`, which the Pets page's filters now load. Without it, a filter change says the pets could not be loaded, with a link that loads the whole page instead.
- **The npm packages:** update them together, as they share the version: `pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest`. Nothing in the SDK changed apart from its version, so plugin authors have nothing to change.

## 0.4.1 (1 Dec 2026)

A fix for sites on serverless hosts, where the Country picker could not load. Nothing to do when you update.

### Fixed

- **Countries, states and cities on hosts that pack each route with only its traced files** (serverless hosts). The Country picker in Site settings > Region and on the pet form said "Countries could not be loaded" and the pet form suggested no cities or states. The place data is read from files inside a package, and the build did not list them among the files a route needs. It does now.

## 0.4.0 (1 Dec 2026)

An AI assistant can now prepare drafts of pets, timeline updates and pages for you to review, and pets, timeline updates and forms can be drafts. The assistants are off unless you switch them on.

### Added

- **AI assistants.** People on the team (admins, editors and developers) can make keys on their Account page that let an AI assistant, such as Claude Code, prepare drafts of pets, timeline updates and pages for them to review and publish. An assistant can only make drafts, only with the tools the person ticks, and is capped to pets, pages and plugin content: it cannot publish, delete, upload, or touch personal data, settings, users or the theme. The activity log marks what it did "via an AI assistant", and a page draft it saves is kept apart from a person's in the page's versions. The endpoint is `/api/mcp` (the Model Context Protocol over HTTP), reached with a key as a bearer token. **Off unless the server sets `MCP_ENABLED=1`; while off the feature does not exist** (the address answers like any path that was never built, the Account page shows nothing). See [AI assistants](https://pet-adopt.dev/docs/admin/ai-assistants) and [Settings](https://pet-adopt.dev/docs/developers/deployment/settings#ai-assistants). Hosted assistants that cannot send a custom header (claude.ai in a browser, ChatGPT) are not supported yet.
- **Draft pets, timeline updates and forms.** A draft is hidden from visitors until a person publishes it: a draft pet is left out of the catalogue, search, the sitemap, similar pets and the forms' pet choice, and its page is not found; a draft timeline update does not show on the pet's page; a draft form draws nothing and takes no answers. The admin marks each one **Draft** and has a **Publish** button. Nothing you add yourself is a draft. Drafts are how what an AI assistant prepares waits for your review (below).

### Changed

- **Better Auth 1.7.21 to 1.7.29**, with its new `@better-auth/api-key` package, which stores the assistants' keys (only a hash of each). Nothing changes for a site that does not turn assistants on.
- Any `/api/...` address that nothing serves now answers a bare 404 (it used to answer the HTML "page not found").
- **The npm packages** are released together at 0.4.0, as always. The form builder gains drafts (above); the plugin SDK and the Instagram feed plugin have no changes.

### Upgrading

- **A site made with `pnpm create pet-adopt`:** run `pnpm pet-adopt:update`, review what it changed, then `pnpm install` and `pnpm migrate`. Your `.env`, `pet-adopt.config.ts` and `pet-adopt.blocks.ts` are not touched: add `MCP_ENABLED=1` to `.env` only if you want AI assistants (see [Settings](https://pet-adopt.dev/docs/developers/deployment/settings#ai-assistants)).
- **A site that started as a clone:** `git pull`, `pnpm install`, `pnpm build` (a build migrates databases that need it; a local SQLite file migrates when it opens).
- **Migrations,** run by `pnpm migrate`: core `0028` adds a `draft` column to pets and timeline updates, `0029` adds the table for assistant keys and two columns to the activity log, `0030` adds one column to the page history; the form builder's `0002_form_drafts` adds a `draft` column to forms.
- **The npm packages:** update them together, as they share the version: `pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest`. Plugin authors have nothing to change.

## 0.3.0 (30 Nov 2026)

A new site now starts with one command, `pnpm create pet-adopt`, and updates with another. The site can also run as a public demo.

### Starting and updating a site

- **`pnpm create pet-adopt <folder>`** starts a new site (the new npm package `create-pet-adopt`). It copies the site's files into the folder, writes `.env` with a new secret, installs the packages from the lockfile the release was tested with, and starts a git repository whose history is one commit, "Initialise Pet Adopt X.Y.Z". The files travel inside the package, so `create-pet-adopt@X.Y.Z` always gives the X.Y.Z files. See [Start a site](https://pet-adopt.dev/docs/developers/getting-started/start-a-site).
- **A created site is one package,** not a workspace: the app at the root of the folder, the admin's components in `ui/`, the plugin SDK from npm, no Turborepo and **no plugins**. Add the ones you want.
- **`pnpm pet-adopt:update`,** in a created site, moves it to the newest release (`pnpm dlx create-pet-adopt@latest update`). Files you never changed are replaced, files only you changed are kept, files both changed are merged (conflicts are marked in the file), and `package.json` is merged key by key, with the SDK and every installed `@pet-adopt/plugin-*` raised together. `.env`, `pet-adopt.config.ts` and `pet-adopt.blocks.ts` are never touched. It never commits: the changes are left for you to review. `--dry-run` only lists them.
- **Adding a plugin from npm now installs the SDK in the same command,** so the two are always on the same release: `pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest`. The READMEs and the docs say so everywhere, and a check in CI keeps them that way.
- **Cloning the repository** is still how to work on Pet Adopt itself. A site that started as a clone keeps working, and keeps updating with `git pull`.

### Running it

- **Demo mode:** `PET_ADOPT_DEMO=1` runs the site as a public demo, as at [demo.pet-adopt.dev](https://demo.pet-adopt.dev): no database or storage of its own (each server keeps a throwaway copy with the sample content, filled again every `DEMO_RESET_MINUTES`, default 60), the admin open to every visitor with one button, a banner on every page, and no search engine indexing. Email, uploads, the forms' spam protection and anything that could lock visitors out of the shared account are turned off, public forms show their thank-you without storing the answers, and the server refuses to start while a database or storage setting is present. `check:demo` and a CI job cover it. See [The public demo](https://pet-adopt.dev/docs/developers/contributing/demo).

### Fixed

- A plugin's screens could fail with "This plugin storage does not belong to any plugin" until the server restarted, after a public page and then a sign-in request were the first things a new server answered.
- **Sign-in providers:** the check that refuses private addresses at the connection puts itself back when something replaces `globalThis.fetch` after it was installed (Next's development server does on a reload, and so can a monitoring library), and refuses every provider request when it cannot. It was installed once per process before, so a replacement could remove it without notice. Production servers were not affected unless other code replaced `fetch`.
- The pet form showed the Timeline card under every tab; it now sits at the end of the Photos and story tab.
- Two processes starting on a new local SQLite database at the same moment (the server and `pnpm seed` or `pnpm migrate` on a fresh checkout, say) no longer leave one of them failing. Creating the file together could stop one with "SQLITE_BUSY: database is locked": it now waits for the other and carries on. Running the first migrations together could stop one with "table `accounts` already exists": the one that lost looks again and finds them already run.
- A message meant for the person could be replaced by "Something went wrong. Please try again." and logged as a failure, when the error came from another part of the compiled site than the one answering: "... is not set up yet. An admin needs to run `pnpm migrate`" from a plugin whose tables are missing, a plugin's field errors, and the like. A page with a block of such a plugin also logged an error each time it was drawn. These errors are now recognised wherever they were thrown.
- When setting up a plugin's tables failed as the server opened a local SQLite database, some of the plugin's admin screens told an admin only to run `pnpm migrate`, without the reason. Every screen now says "Setting up its tables failed:" and why.
- On SQLite, a plugin's migrations now run with foreign keys off, as the site's own always did. A plugin migration that rebuilds a table would otherwise have deleted every row pointing at it (a form's responses when the forms table is rebuilt). No plugin released so far has such a migration.
- **Pets (admin):** the search box and the Status and Species filters now stack, each as wide as the bar, whenever the bar is too narrow for one row (phones, and tablets and small laptops with the side menu open), and the page numbers wrap onto a second line. On a phone the one row pushed the page about 200 px wider than the screen and made it scroll sideways (WCAG 2.2 Reflow). On wide screens the row is as it was.
- **Page and email builders:** opening a builder no longer asks rsms.me for the Inter font, a request the Content-Security-Policy refused, logging an error each time. The builders load Puck's stylesheet without that request and use the Inter font the site serves itself.
- **Pets (admin):** on a tablet-width window with the side menu open, the Edit button of each pet card was pushed out of the card's left edge and cut off. The two buttons now wrap onto two lines when the card is too narrow for one row; wider cards look as they did.
- **Page builder:** when a plugin block's list of choices cannot be loaded, the reason is shown under the dropdown and read out with it ("Forms is not set up yet. An admin needs to run `pnpm migrate`."). Before, the dropdown only said "Could not load the choices".
- **`pnpm check:schemas`** also fails when the site's migrations are not in the order of their dates (`drizzle/<database>/meta/_journal.json`). Drizzle runs only the migrations dated after the newest one a database has run, so a migration made on one branch and merged after a newer one from another branch was skipped without a word on every database that had the newer one. No released migration is affected.

### Plugins

- **`isUserError(error)` and `isValidationError(error)`** (`@pet-adopt/plugin-sdk`): use them in place of `instanceof UserError` / `instanceof ValidationError`. The site is compiled into several bundles that may each hold a copy of the classes, so `instanceof` can answer false for an error that is one. Nothing else changes: the classes, and plugins built against an earlier SDK, work as before. The form builder and the Instagram feed plugin use the two functions, so those plugin versions need an SDK with them.
- **`host().isDemo()`** (`@pet-adopt/plugin-sdk`): whether the site runs as the public demo. The Instagram feed plugin uses it to refuse connecting an account, its app keys, refreshing and pins there, and the form builder to switch its spam protection off; those plugin versions need an SDK with it.

### Upgrading

- **The npm packages:** update them together. They share the version, and the plugins take `@pet-adopt/plugin-sdk` `^0.3.0` as a peer: `pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest`.
- **Plugin authors:** replace `instanceof UserError` and `instanceof ValidationError` with `isUserError(error)` and `isValidationError(error)`. The classes still work for throwing.
- **A site that started as a clone** needs nothing new: `git pull`, `pnpm install`, `pnpm build`. `pnpm pet-adopt:update` is only for sites made with `pnpm create pet-adopt`.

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
