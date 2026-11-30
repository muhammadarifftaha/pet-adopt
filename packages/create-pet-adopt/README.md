# create-pet-adopt

Starts a new [Pet Adopt](https://github.com/muhammadarifftaha/pet-adopt) site: an open-source storefront for adoptable pets. Visitors browse a catalogue and contact the owners on WhatsApp or social media; the team signs in to add pets and build pages.

```bash
pnpm create pet-adopt my-shelter
```

You need Node.js 22 or 24, [pnpm](https://pnpm.io/installation), git, and Docker for the local upload storage and test inbox.

## What you get

A folder with the whole site as source code you own, in a git repository whose history is one commit, "Initialise Pet Adopt X.Y.Z".

- **One package.** The Next.js app is at the root of the folder (`src/`, `scripts/`, `drizzle/`), with the admin's components in `ui/`. It is not a workspace.
- **No plugins.** Add the ones you want (see below).
- **`.env`** with a new secret and the keys of the local storage server. It is git-ignored and never committed.
- **The packages installed** from the lockfile the release was tested with.

`create-pet-adopt@X.Y.Z` always gives the files of Pet Adopt X.Y.Z: they travel inside the package. Nothing is downloaded from GitHub.

Then:

```bash
cd my-shelter
docker compose up -d garage mailpit   # upload storage and a test inbox
pnpm dev
```

Open <http://localhost:3000> and follow the setup link the server prints in its log. The site's own `README.md` goes on from there.

## Options

```
pnpm create pet-adopt [folder] [options]
```

| Option | What it does |
| --- | --- |
| `--db <sqlite\|postgres>` | The database for local development. Default: `sqlite`, a file in the site's `data/` folder. |
| `--no-install` | Does not run `pnpm install`. |
| `--no-git` | Does not start a git repository. |
| `-y`, `--yes` | Takes the default for anything not given, without asking. |
| `-h`, `--help` | Shows the options. |

The folder must not exist yet, or be empty. The package's name is made from the folder's name.

**The first commit** is made after the install, so it holds the lockfile. It is not made when:

- **git has no name and email set.** The files are staged, and the command prints the two `git config` lines to run before `git commit`. It never makes an identity up.
- **the folder is inside another git repository.** No repository is started; the files are untracked files of that one.
- **`--no-git` was given, or git is not installed.**

## Adding a plugin

Install a plugin together with the SDK, so the two are always on the same release:

```bash
pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest
```

Then list it in the site's `pet-adopt.config.ts` (and its blocks in `pet-adopt.blocks.ts`); the comments in those files show how. Each plugin's README has the rest.

## Updating a site

In the site's folder, with your work committed:

```bash
pnpm pet-adopt:update
```

That runs `pnpm dlx create-pet-adopt@latest update`, which moves the site from the release it was made from to the newest one:

- Files you never changed are replaced.
- Files only you changed are kept.
- Files both changed are merged with `git merge-file`. Where the same lines changed, the file gets conflict markers (`<<<<<<< your site`).
- Files new in the release are added. Files it removed are deleted, unless you changed them.
- `.env`, `pet-adopt.config.ts`, `pet-adopt.blocks.ts` and anything git-ignored are never touched.
- `package.json` is merged key by key: what you added stays, what the release raised is raised. The SDK and every installed `@pet-adopt/plugin-*` move to the new release together.
- Then `pnpm install` runs.

**It never commits.** The changes are left in the working tree. Review them with `git status` and `git diff`, then commit.

| Option | What it does |
| --- | --- |
| `--dry-run` | Says what would change and writes nothing. |
| `--no-install` | Does not run `pnpm install` afterwards. |
| `--base <folder or .tgz>` | Where the files of the site's current release are: a `create-pet-adopt` package from `npm pack`, or its unpacked folder. Without it they are downloaded from npm (`npm pack create-pet-adopt@<version>`), and only when a file needs merging. |

- **To one release, not the newest:** `pnpm dlx create-pet-adopt@X.Y.Z update`.
- **It refuses** when the folder is not a git repository, when there are uncommitted changes, and when the site does not record its release (`petAdopt.version` in `package.json`, and `.pet-adopt/template.json`). Nothing is changed then.
- **Exit code:** 0 when done, 2 when a conflict was left for you to resolve (with `--dry-run`: when one would be), 1 when it refused and changed nothing, 3 when it stopped part of the way or `pnpm install` failed (the output says how to go on).
- **A file the release added where you have your own,** or a picture both changed, is not merged: yours stays, and the release's is written beside it as `<name>.pet-adopt-new`.

## The first day of a release

pnpm waits a day before it installs a newly published version of any package (its `minimumReleaseAge` setting). So on the day of a release, `pnpm create pet-adopt` may still give the release before. To get the new one at once, name it: `pnpm create pet-adopt@X.Y.Z my-shelter`. A created site already takes Pet Adopt's own packages the day they come out (`minimumReleaseAgeExclude` in its `pnpm-workspace.yaml`).

## For the project's maintainers

The site's files are the `template` folder, built from the repository by `scripts/build-template.mjs` when the package is packed (`prepack`). It is git-ignored and never edited by hand.

```bash
pnpm --filter create-pet-adopt build:template --allow-dirty   # try it from uncommitted changes
```

To try a site before the SDK's version is on npm, pack the SDK and this package into one folder, then create the site from those files:

```bash
(cd packages/plugin-sdk && pnpm pack --pack-destination /tmp/pack)
(cd packages/create-pet-adopt && PET_ADOPT_PACKAGES=/tmp/pack pnpm pack --pack-destination /tmp/pack)
tar -xzf /tmp/pack/create-pet-adopt-*.tgz -C /tmp/pack
node /tmp/pack/package/index.js /tmp/my-shelter --packages /tmp/pack
```

`--packages <folder>` makes the site take every `@pet-adopt/*` package from the `.tgz` files in that folder. Such a site only installs on that machine: it is for testing. The created site's own README comes from `site/README.md` here.

## Licence

MIT
