# Pet Adopt: notes for Claude Code

Open-source storefront for adoptable pets. Visitors browse a catalogue and contact the owners on WhatsApp or social media. There are no visitor accounts. Only the team signs in, adds pets, and builds pages with a drag-and-drop editor.

The README describes the features and the setup; `SECURITY.md` says how to report a vulnerability and how to run a site safely. This file holds what an assistant needs to work in the code.

## Stack

Next.js (app router), React, TypeScript, Drizzle ORM (SQLite through libSQL, or PostgreSQL), Better Auth, Puck for the page and email builders, shadcn/ui on Tailwind. Versions are pinned on purpose: check `package.json` before assuming an API.

## Layout (pnpm workspace + Turborepo)

- `apps/web`: the site. It holds no engine code: `next.config.ts` (the site's own settings, wrapped in `withPetAdopt()`), `src/instrumentation.ts` (re-exports `register`), `pet-adopt.config.ts`, `pet-adopt.blocks.ts`, `.env`, and `src/app`.
  - `src/app`: route files only, all generated (`packages/next/glue/templates.ts`, listed in `.pet-adopt/manifest.json`): each re-exports a route module of a package and states its segment config as literals. `(frontend)` is the public site, `(admin)` the admin, `(editor)` the builders, `(auth)` sign-in, `(setup)` the first-time setup.
  - Commands and checks run with `apps/web` as the working directory (its `.env`, its config), through its package scripts.
- The engine, four packages in one order: **core, then site, then admin, then next**. A package imports itself and the ones before it, never one after it.
  - `packages/core` (`@pet-adopt/core`): the server.
    - `src/db`: the schema (one file per database, kept as twins), the client and migrations.
    - `src/server`: the data layer and its rules; `src/server/actions` holds the server actions the UI calls.
    - `src/plugins`: the plugin registry and runtime.
    - `src/lib`: shared helpers (`paths.ts`, `queries.ts`, `theme.ts`, `demo.ts`).
    - `src/puck`: the builders' server half (saving, layout checks, plugin block data).
    - `src/routes/handlers`: `/api/auth`, `/media`, `/health`, `robots.txt`, `sitemap.xml`.
    - `drizzle/`, `scripts/`: migrations and the commands that need only core (`migrate`, `check-schemas`, `generate-inlined`, `reset-password`).
  - `packages/site` (`@pet-adopt/site`): the public site. `src/routes/site` (pages and the public CSS), `src/puck` (the builder's blocks), `src/components`.
  - `packages/admin` (`@pet-adopt/admin`): the admin, the builders, sign-in and the first-time setup. `src/routes/{admin,editor,auth,setup}`, `src/components`, `src/lib`. The admin and the builders sit behind catch-all routes: `src/lib/admin/route-table.ts` lists every address and its screen, and each screen is a module in `src/routes/admin/screens` or `src/routes/editor/screens`.
  - `packages/next` (`@pet-adopt/next`): `src/config.ts` (`withPetAdopt()`), `src/instrumentation.ts` (`register()`), `glue/` (the route files' templates), and `scripts/` (the commands and checks that need every package: `seed`, `check-backend`, `check-routes`, `check-demo`, `check-paths`, `check-glue`).
  - Imports: `#core/...`, `#site/...`, `#admin/...` inside a package; `@pet-adopt/<package>/<path under src>` across packages, which needs an entry in that package's `exports`. Never `@/`.
- `packages/site-config`: stand-ins for the site's two config files, which the engine imports as `@pet-adopt/site-config/config` and `/blocks`.
- `packages/eslint-config`: the lint rules (`index.mjs`) and the package boundaries (`boundaries.mjs`).
- `apps/docs`: the documentation site (Fumadocs). Pages are MDX in `content/docs/`, in two sections: `admin/` (running a site) and `developers/`. Update the page when you change what it describes.
- `packages/ui` (`@pet-adopt/ui`): shadcn components and the shared CSS.
- `packages/plugin-sdk` (`@pet-adopt/plugin-sdk`): everything a plugin imports. It imports nothing from the engine.
- `plugins/*`: workspace plugins. Each depends only on the SDK.

## Commands

Use **pnpm** only. From the repository root:

- `pnpm dev`, `pnpm build`
- `pnpm typecheck`, `pnpm lint`: run both before finishing a change.
- `pnpm check:schemas`: fails when the two database schemas drift apart.
- `pnpm check:paths`, `pnpm check:glue`, `pnpm --filter @pet-adopt/core check:inlined`, `pnpm --filter @pet-adopt/web check:demo`: quick checks that need no database (addresses, the generated route files, other generated files, demo mode).
- `pnpm check:backend`: end-to-end checks of the data layer. Its script header lists what it needs; run it on SQLite and PostgreSQL after a data-layer change.
- `pnpm db:generate`, `pnpm migrate`, `pnpm seed`
- Add a dependency with `pnpm --filter <package> add <name>`, never at the root.

## Rules to keep

- **Schema changes:** edit both schema files, run `pnpm db:generate`, then `pnpm check:schemas` and `pnpm check:backend`. Keep columns portable between the two databases.
- **Server actions:** every exported action starts by checking a permission, validates its input, and returns an `ActionResult`. An action that changes something records it in the activity log. `check:backend` enforces both.
- **Errors:** never log an error object from the data layer; use the logging helpers in `packages/core/src/server/result.ts`.
- **Transactions:** use `withTransaction` from `packages/core/src/db/client.ts`, not Drizzle's own.
- **Caching (Cache Components):** public reads go through `packages/core/src/lib/queries.ts` as `'use cache'` functions with tags that saves expire (`safeRevalidate`); nothing in core's `src/server` or `src/db` is cached (they also run under `tsx`). Signed-in screens read the session or call `connection()` before the database or the clock; their route files state `instant = false`.
- **Anything a person can type that ends up in a page** (links, embeds, rich text, block options, theme values) goes through the existing validators and sanitisers. Do not render stored values as HTML or put them into class names unchecked.
- **Anything the server connects to because someone typed an address** follows the existing checks for those settings. Read them before adding another.
- **Uploads** are raster images only, stored in S3-compatible object storage. Keep code and docs provider-neutral.
- **Addresses:** build `/pets`, `/admin` and `/media/` addresses with `packages/core/src/lib/paths.ts`, never by hand. `pnpm check:paths` enforces it.
- **Route files:** never edit a file under `apps/web/src/app`. Change the route module in its package's `src/routes`, or the template (`packages/next/glue`, raising its version) and then `pnpm --filter @pet-adopt/web check:glue --write`. A new admin screen is a row in the route table, a screen module and a line in that router's screen map (`screens.ts`, `email-screens.ts`, `authentication-screens.ts`: one per router, never shared); a new route is a route module, an entry in its package's `exports` and a template. Components and helpers go in a package's `src/components` and `src/lib`, never in `src/app`.
- **Boundaries:** `pnpm lint` keeps the packages in their order and browser code away from server-only code (`packages/eslint-config/boundaries.mjs`). Fix a reported import by moving code, not by loosening the rule.
- **Engine packages are compiled by the site** (`transpilePackages`). Never add one to `serverExternalPackages`: its cached reads would stop caching. Keep the two-condition `imports` map in each `package.json` as it is.
- **Migrations:** `pnpm db:generate` also writes `packages/core/src/db/migrations.ts`; commit it with the SQL.
- **Demo mode** (`PET_ADOPT_DEMO=1`, `packages/core/src/lib/demo.ts`): a public demo where every visitor shares one admin account on throwaway data. A new action that sends email, connects to a typed address, publishes a chosen file or could lock that account must refuse there (`assertNotDemo`, or `host().isDemo()` in a plugin), with a case in `check:demo`.
- **Plugins** never import the engine, and their tables carry the plugin's prefix.
- **UI:** the admin uses `@pet-adopt/ui` and Tailwind; the public site uses plain CSS driven by theme variables (`packages/site/src/routes/site/styles.css`). Every colour, radius, font and spacing value is a variable.
- **Accessibility:** WCAG 2.2 AA. Every control has a visible label, errors are tied to their fields, and nothing depends on drag alone.

## Conventions

- **Branch names** are `<type>/<topic>`: `feat/`, `fix/`, `hotfix/`, `chore/`, `docs/`, `refactor/`, then a short topic in lowercase with dashes.
- Scripts live in `packages/core/scripts` and `packages/next/scripts`, run with `tsx` from `apps/web` (its package scripts pass `--tsconfig tsconfig.scripts.json`), and load `.env` only through those package scripts. CI-only helpers are the exception: `.github/scripts`, plain Node with no dependencies.
- **Releases** are a pull request that raises every version and dates the changelog; merging it starts the publish workflow, which waits for one approval. Change the version only in a release pull request.
- CI actions are pinned to commit SHAs; pin any new one the same way.
- Maintainers may keep longer working notes in `.claude/`, which is git-ignored.
