# A Pet Adopt site

A storefront for adoptable pets. Visitors browse the catalogue and contact you on WhatsApp or social media. Your team signs in to add pets and build pages.

This site was made with `pnpm create pet-adopt`, from [Pet Adopt](https://github.com/muhammadarifftaha/pet-adopt) {{version}}. Everything in this folder is yours: change what you like, and commit it to your own repository.

## Start it

You need Node.js 22 or 24, pnpm and Docker.

```bash
pnpm install                              # if create-pet-adopt did not run it already
docker compose up -d garage mailpit       # upload storage and a test inbox, on this machine
pnpm dev
```

Open <http://localhost:3000>. The server prints a **setup link** in its log: open it to make the first account, then follow the guided setup.

- **Settings** are in `.env`, which `pnpm create pet-adopt` wrote with a new secret. It is git-ignored: never commit it. `.env.example` explains each setting. If `.env` is missing, `pnpm setup:env` writes it.
- **The database** is a local SQLite file in `data/` until you set `DATABASE_URL`. For PostgreSQL on this machine: `docker compose up -d postgres`, set `DATABASE_URL` as `.env.example` shows, then `pnpm migrate`.
- **Emails** sent while you develop arrive in the test inbox at <http://localhost:8025>.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs the site for development. |
| `pnpm build`, `pnpm start` | Builds the site and serves the build. On PostgreSQL and hosted libSQL the build also applies database migrations. |
| `pnpm typecheck`, `pnpm lint` | Checks the code. Run both before you commit a change. |
| `pnpm migrate` | Applies database migrations (the site's, then each plugin's). |
| `pnpm seed` | Adds sample pets and an About page to an empty site. |
| `pnpm setup:env` | Writes `.env` with a new secret. `--production` leaves the storage keys for you to fill in. |
| `pnpm storage:check` | Checks the upload storage settings by writing and deleting a test file. |
| `pnpm admin:reset-password`, `pnpm admin:reset-2fa` | Gets a locked-out admin back in. |
| `pnpm db:generate`, `pnpm check:schemas` | For changes to the database schema: writes the migrations, and checks the two schemas still match. |
| `pnpm check:routes` | Checks the pages of a running production build. |
| `pnpm pet-adopt:update` | Moves the site to the newest Pet Adopt. See below. |

## What is where

- `src/app`: the routes. `(frontend)` is the public site, `(admin)` the admin, `(editor)` the page and email builders.
- `src/db`, `drizzle/`: the database schema (one file for SQLite, one for PostgreSQL) and its migrations.
- `src/server`: the data layer and its rules.
- `src/puck`: the page builder's blocks.
- `ui/`: the admin's components (shadcn/ui on Tailwind), used as `@pet-adopt/ui`. Add one with `pnpm dlx shadcn@latest add <component>`.
- `pet-adopt.config.ts`, `pet-adopt.blocks.ts`: your plugins and their blocks.
- `.pet-adopt/template.json`: the list of files this site was made from. `pnpm pet-adopt:update` reads it. Leave it as it is, and keep it committed.

## Add a plugin

A new site has no plugins. Install a plugin **together with the SDK**, so the two are always on the same release:

```bash
pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest
```

Then list it in `pet-adopt.config.ts`:

```ts
import { defineConfig } from "@pet-adopt/plugin-sdk";
import { formBuilder } from "@pet-adopt/plugin-form-builder";

export default defineConfig({
  plugins: [formBuilder()],
});
```

and, when it has page builder blocks, list them in `pet-adopt.blocks.ts`:

```ts
import { defineBlocks } from "@pet-adopt/plugin-sdk";
import { formBlock } from "@pet-adopt/plugin-form-builder/block";

export default defineBlocks([formBlock]);
```

A plugin with its own tables needs `pnpm migrate` on PostgreSQL and hosted libSQL (a local SQLite file makes them when the site starts). Each plugin's README says what else it needs. To write your own, see the [plugin guide](https://pet-adopt.dev/docs/developers/plugins).

## Update the site

```bash
pnpm pet-adopt:update
```

Commit your work first: the update refuses to run with uncommitted changes. It then compares your files with the release the site was made from and with the newest one:

- Files you never changed are replaced with the new ones.
- Files only you changed are kept.
- Files both changed are merged. Where the same lines changed, the file gets conflict markers (`<<<<<<< your site`) for you to resolve.
- `.env`, `pet-adopt.config.ts` and `pet-adopt.blocks.ts` are never touched.
- `package.json` is merged key by key, so dependencies and scripts you added stay. The SDK and the Pet Adopt plugins you installed are raised together.

**Nothing is committed.** Look at the result with `git status` and `git diff`, run `pnpm typecheck` and `pnpm lint`, try the site, then commit. `pnpm pet-adopt:update --dry-run` only lists what would change. To move to one release and not the newest: `pnpm dlx create-pet-adopt@X.Y.Z update`.

When an update brings database migrations, a local SQLite file applies them when the server starts. On PostgreSQL and hosted libSQL, `pnpm build` applies them, or run `pnpm migrate`.

What each release changes is in the [changelog](https://github.com/muhammadarifftaha/pet-adopt/blob/main/CHANGELOG.md).

## Go live

The [deployment guide](https://pet-adopt.dev/docs/developers/deployment) covers the database, upload storage (any S3-compatible service), email, the settings a server needs, and backups. On a host that asks for the project's folder, it is this one.

## Help

- Running a site, for your team: <https://pet-adopt.dev/docs/admin>
- For developers: <https://pet-adopt.dev/docs/developers>
- Report a problem: <https://github.com/muhammadarifftaha/pet-adopt/issues>. For a security problem, follow the project's [security policy](https://github.com/muhammadarifftaha/pet-adopt/security/policy).

Pet Adopt is MIT-licensed (see `LICENSE`).
