// Builds packages/create-pet-adopt/template: the files of a new site, from the tracked files of
// the working tree.
//
//   pnpm --filter create-pet-adopt build:template                  (also run by `prepack`)
//   pnpm --filter create-pet-adopt build:template --allow-dirty    from uncommitted changes, to try it
//   PET_ADOPT_PACKAGES=<folder> pnpm --filter create-pet-adopt build:template
//                                 also builds the site's lockfile; the folder holds the packed
//                                 SDK (pet-adopt-plugin-sdk-<version>.tgz), as `pnpm pack` writes it
//
// A site is one package, not a workspace: the contents of apps/web at its root, packages/ui as the
// folder ui/ (linked as @pet-adopt/ui), the plugin SDK from npm, and no plugins. So this copies the
// two folders, rewrites the few files that know where they sit, and writes the site's own root
// files. It stops with an error when something it was meant to change is not there, and ends with
// a scan for anything that only makes sense in this repository (scan-site.mjs), so a template is
// never built half right: a failed build leaves no template folder behind.
//
// The template's files:
//   _gitignore, _pnpm-lock.yaml   npm leaves .gitignore and pnpm-lock.yaml out of a package, so
//                                 they travel under these names; create-pet-adopt renames them.
//   .pet-adopt/template.json      the release, the package.json groups and a hash of every file
//                                 (under its real name), which `create-pet-adopt update` compares.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { filesUnder, isBinary, scanSite } from './scan-site.mjs'

const packageDir = path.resolve(import.meta.dirname, '..')
const repo = path.resolve(packageDir, '../..')
const out = path.join(packageDir, 'template')

/** Source folder to its place in a site. */
const COPIED = /** @type {const} */ ([
  ['apps/web', ''],
  ['packages/ui', 'ui'],
])
/** Root files this reads besides the two folders (their uncommitted changes also stop the build). */
const ROOT_FILES = ['package.json', 'pnpm-workspace.yaml', 'docker-compose.yml', 'LICENSE', '.gitignore']
/** The site's README, written by hand for a site owner. `{{version}}` in it becomes the release. */
const SITE_README = 'packages/create-pet-adopt/site/README.md'
/**
 * Left out of a site, each with its package.json script where it has one. The two checks read the
 * plugins' source; storage:copy-local moves uploads from a disk folder no created site ever had;
 * the UI folder's own lint and TypeScript settings point at the app two folders away (the site's
 * one config covers ui/).
 * @type {[string, string | null][]}
 */
const LEFT_OUT = [
  ['apps/web/scripts/check-backend.ts', 'check:backend'],
  ['apps/web/scripts/check-demo.ts', 'check:demo'],
  ['apps/web/scripts/storage-copy-local.ts', 'storage:copy-local'],
  ['packages/ui/eslint.config.mjs', null],
  ['packages/ui/tsconfig.json', null],
]
/** The workspace plugins the app uses here; a new site starts with none. */
const PLUGINS = ['@pet-adopt/plugin-adoption-tips', '@pet-adopt/plugin-form-builder', '@pet-adopt/plugin-instagram-feed']
const SDK = '@pet-adopt/plugin-sdk'
const UI = '@pet-adopt/ui'

const args = process.argv.slice(2)
const unknown = args.find((arg) => !['--allow-dirty', '--keep-failed'].includes(arg))
if (unknown) {
  console.error(`build-template: unknown option ${unknown}. Options: --allow-dirty, --keep-failed`)
  process.exit(2)
}
const allowDirty = args.includes('--allow-dirty') || process.env.PET_ADOPT_ALLOW_DIRTY === '1'
const keepFailed = args.includes('--keep-failed')
const packagesDir = process.env.PET_ADOPT_PACKAGES?.trim() ? path.resolve(process.env.INIT_CWD ?? process.cwd(), process.env.PET_ADOPT_PACKAGES.trim()) : null

let started = false
/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`build-template: ${message}`)
  if (started && !keepFailed) rmSync(out, { recursive: true, force: true })
  else if (started) console.error(`build-template: the unfinished template was kept in ${out} (--keep-failed). Do not use it.`)
  process.exit(1)
}

/** @param {string} file A path inside the repository. */
const readRepo = (file) => {
  const full = path.join(repo, file)
  if (!existsSync(full)) fail(`${file} is missing.`)
  return readFileSync(full, 'utf8')
}
/** @param {string} file A path inside the template. */
const read = (file) => {
  const full = path.join(out, file)
  if (!existsSync(full)) fail(`${file} is missing from the template, so this script needs updating.`)
  return readFileSync(full, 'utf8')
}
/** @param {string} file A path inside the template. @param {string} text */
const write = (file, text) => {
  const full = path.join(out, file)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, text)
}
/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`
/** @param {string} text @param {string} file @returns {Record<string, any>} */
const parse = (text, file) => {
  try {
    return JSON.parse(text)
  } catch {
    return fail(`${file} is not JSON.`)
  }
}
/**
 * Replaces one piece of text in a template file. The text must be there exactly once: an edit that
 * no longer applies means the source moved on, and the template would be built half right.
 * @param {string} file @param {string} from @param {string} to
 */
function edit(file, from, to) {
  const text = read(file)
  const count = text.split(from).length - 1
  if (count !== 1) fail(`${file}: expected this text once, found it ${count} times, so this script needs updating:\n${from}`)
  write(file, text.replace(from, () => to))
}
/** @param {Record<string, string>} group */
const sorted = (group) => Object.fromEntries(Object.entries(group).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
/** @param {string} command @param {string[]} commandArgs @param {import('node:child_process').SpawnSyncOptionsWithStringEncoding} options */
const run = (command, commandArgs, options) => spawnSync(command, commandArgs, { shell: process.platform === 'win32', ...options })

/** Files that must never reach a site, whatever git says about them. @param {string} file */
function neverCopied(file) {
  const parts = file.split('/')
  const name = parts[parts.length - 1]
  if (parts.some((part) => ['node_modules', '.next', '.turbo', 'dist', '.remember'].includes(part))) return true
  if (/^\.env(\..+)?$/.test(name) && name !== '.env.example') return true
  return name.endsWith('.tsbuildinfo') || ['next-env.d.ts', 'AGENTS.md', 'CLAUDE.md', '.DS_Store'].includes(name)
}

// 1. The source: only what git tracks, and only from a clean working tree. The template is
// published inside an npm package, and a published version can never be taken back, so a stray
// file or a half-finished change must not be able to ride along. Read-only git.
{
  const dirty = run('git', ['status', '--porcelain', '--', ...COPIED.map(([from]) => from), ...ROOT_FILES, path.dirname(SITE_README)], { cwd: repo, encoding: 'utf8' })
  if (dirty.status !== 0) fail(`git status failed: ${(dirty.stderr ?? '').trim() || 'is git installed?'}`)
  if (dirty.stdout.trim()) {
    const lines = dirty.stdout.trimEnd().split('\n')
    const shown = `${lines.slice(0, 10).join('\n')}${lines.length > 10 ? `\n... and ${lines.length - 10} more` : ''}`
    if (!allowDirty) {
      fail(`these files have changes that are not committed, or are not tracked:\n${shown}\nCommit or remove them first. To try the template anyway: pnpm --filter create-pet-adopt build:template --allow-dirty (or PET_ADOPT_ALLOW_DIRTY=1 when packing)`)
    }
    console.warn(`build-template: building from a working tree with uncommitted changes (allowed). Do not publish this.\n${shown}`)
  }
}

const rootPkg = parse(readRepo('package.json'), 'package.json')
const version = rootPkg.version
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) fail(`The root package.json's version is "${version}", not a plain X.Y.Z.`)
if (!rootPkg.packageManager || !rootPkg.engines?.node) fail('The root package.json has no packageManager or no engines.node.')
for (const name of ['start', 'migrate', 'seed', 'setup:env', 'admin:reset-password', 'admin:reset-2fa', 'check:routes', 'storage:check', 'plugin:generate']) {
  // The docs and the scripts' own messages say `pnpm <name>` for both layouts.
  if (!rootPkg.scripts?.[name]) fail(`The root package.json has no "${name}" script, so \`pnpm ${name}\` would not work in the repository as it does in a site.`)
}

started = true
rmSync(out, { recursive: true, force: true })
let copied = 0
for (const [from, to] of COPIED) {
  if (to && existsSync(path.join(out, to))) fail(`apps/web now has its own ${to} folder, where a site keeps ${from}. This script needs a rule for it.`)
  const listed = run('git', ['ls-files', '-z', '-c', '--', from], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (listed.status !== 0) fail(`git ls-files failed: ${(listed.stderr ?? '').trim() || 'is git installed?'}`)
  const sources = [...new Set(listed.stdout.split('\0').filter(Boolean))]
  for (const [file] of LEFT_OUT) {
    if (file.startsWith(`${from}/`) && !sources.includes(file)) fail(`${file} was not found, so this script needs updating.`)
  }
  for (const file of sources) {
    if (LEFT_OUT.some(([left]) => left === file) || neverCopied(file)) continue
    const source = path.join(repo, file)
    // A file deleted in the working tree is still listed until the deletion is committed.
    if (!existsSync(source) || !statSync(source).isFile()) continue
    const inside = file.slice(from.length + 1)
    if (path.basename(inside) === '.gitignore' || path.basename(inside) === '.npmrc') fail(`${file}: npm leaves this file out of a package, so the template needs a rule for it.`)
    const target = path.join(out, to, inside)
    if (existsSync(target)) fail(`${file} would overwrite ${path.join(to, inside)} in the template.`)
    mkdirSync(path.dirname(target), { recursive: true })
    copyFileSync(source, target)
    copied++
  }
}
for (const taken of ['.pet-adopt', 'docker-compose.yml', 'LICENSE', 'README.md', 'pnpm-workspace.yaml', '_gitignore', '_pnpm-lock.yaml']) {
  if (existsSync(path.join(out, taken))) fail(`apps/web now has its own ${taken}, which a site's root file would overwrite. This script needs a rule for it.`)
}

// 2. package.json, built as an object: the scripts and dependencies of the app, without the
// plugins and the scripts that are left out, the SDK from npm and the UI folder linked.
const app = parse(readRepo('apps/web/package.json'), 'apps/web/package.json')
const ui = parse(readRepo('packages/ui/package.json'), 'packages/ui/package.json')
{
  const scripts = { ...app.scripts }
  for (const [file, script] of LEFT_OUT) {
    if (!script) continue
    if (typeof scripts[script] !== 'string' || !scripts[script].includes(path.basename(file))) fail(`apps/web/package.json has no "${script}" script that runs ${path.basename(file)}, so this script needs updating.`)
    delete scripts[script]
  }
  for (const needed of ['dev', 'build', 'start', 'lint', 'typecheck', 'migrate', 'seed', 'check:schemas', 'check:routes', 'db:generate', 'setup:env', 'admin:reset-password', 'admin:reset-2fa', 'storage:check', 'plugin:generate']) {
    if (typeof scripts[needed] !== 'string') fail(`apps/web/package.json has no "${needed}" script.`)
  }
  for (const [name, command] of Object.entries(scripts)) {
    if (/\bturbo\b|--filter\b|\.\.\//.test(String(command))) fail(`apps/web/package.json: the script "${name}" reaches outside the app (${command}). This script needs a rule for it.`)
  }
  if (scripts['pet-adopt:update']) fail('apps/web/package.json already has a pet-adopt:update script.')
  scripts['pet-adopt:update'] = 'pnpm dlx create-pet-adopt@latest update'

  const dependencies = { ...app.dependencies }
  const devDependencies = { ...app.devDependencies }
  for (const name of PLUGINS) {
    if (dependencies[name] !== 'workspace:*') fail(`apps/web/package.json has no workspace dependency on ${name} to remove.`)
    delete dependencies[name]
  }
  if (dependencies[SDK] !== 'workspace:*') fail(`apps/web/package.json should depend on ${SDK} with workspace:*.`)
  if (dependencies[UI] !== 'workspace:*') fail(`apps/web/package.json should depend on ${UI} with workspace:*.`)
  const sdk = parse(readRepo('packages/plugin-sdk/package.json'), 'packages/plugin-sdk/package.json')
  if (sdk.version !== version) fail(`${SDK} is ${sdk.version} and the project is ${version}: a release raises every version together.`)
  dependencies[SDK] = `^${version}`
  dependencies[UI] = 'link:./ui'
  for (const [group, entries] of Object.entries({ dependencies, devDependencies })) {
    for (const [name, range] of Object.entries(entries)) {
      if (typeof range === 'string' && range.startsWith('workspace:')) fail(`apps/web/package.json: ${group}.${name} is "${range}", which a site would not have. This script needs a rule for it.`)
    }
  }
  if (app.peerDependencies || app.optionalDependencies) fail('apps/web/package.json has peer or optional dependencies, so this script needs updating.')
  // pnpm does not install a linked folder's own dependencies: the site must list each of them.
  if (ui.name !== UI) fail(`packages/ui/package.json is named ${ui.name}, not ${UI}.`)
  for (const [name, range] of Object.entries(ui.dependencies ?? {})) {
    if (dependencies[name] !== range) fail(`packages/ui needs ${name}@${range}, and apps/web/package.json has ${dependencies[name] ?? 'no such dependency'}. A site installs only its own package.json: give apps/web the same range.`)
  }
  for (const [name, range] of Object.entries(ui.peerDependencies ?? {})) {
    if (!dependencies[name]) fail(`packages/ui has the peer dependency ${name}@${range}, which apps/web/package.json does not list.`)
  }
  if (app.type !== 'module') fail('apps/web/package.json is no longer "type": "module".')

  write(
    'package.json',
    json({
      // create-pet-adopt replaces the name with the new folder's.
      name: 'pet-adopt-site',
      version: '0.0.0',
      private: true,
      description: 'A Pet Adopt site: a storefront for adoptable pets.',
      type: app.type,
      packageManager: rootPkg.packageManager,
      engines: rootPkg.engines,
      // The release of Pet Adopt this site was made from. `pnpm pet-adopt:update` moves it on.
      petAdopt: { version },
      scripts,
      dependencies: sorted(dependencies),
      devDependencies: sorted(devDependencies),
    }),
  )

  if (!ui.exports || typeof ui.exports !== 'object') fail('packages/ui/package.json has no exports.')
  for (const target of Object.values(ui.exports)) {
    if (typeof target !== 'string' || !target.startsWith('./src/')) fail(`packages/ui/package.json exports ${JSON.stringify(target)}, which is not a file under src/.`)
  }
  write('ui/package.json', json({ name: ui.name, version: ui.version, private: true, type: ui.type, exports: ui.exports }))
}

// 3. pnpm-workspace.yaml: kept for its settings only (builds allowed, overrides, and the project's
// own packages taken the day they are released). A site has no packages list.
{
  const before = readRepo('pnpm-workspace.yaml')
  const list = before.match(/^packages:\n(?:[ \t]+- .*\n)+\n?/m)
  if (!list) fail('pnpm-workspace.yaml has no "packages:" list to remove.')
  const after = before.replace(list[0], '')
  for (const needed of ['allowBuilds:', 'overrides:', 'minimumReleaseAgeExclude:', '  - "@pet-adopt/*"', '  - create-pet-adopt']) {
    if (!after.split('\n').includes(needed)) fail(`pnpm-workspace.yaml has no "${needed}" line. A site needs it: without the release-age exclusion a site made in the first day of a release does not install.`)
  }
  if (/^packages:/m.test(after)) fail('pnpm-workspace.yaml still has a packages list after the edit.')
  write('pnpm-workspace.yaml', after)
}

// 4. tsconfig.json: the UI folder by its package name, which shadcn needs to find where
// components go (the linked dependency already serves TypeScript, Next and the scripts).
{
  const tsconfig = parse(read('tsconfig.json'), 'apps/web/tsconfig.json')
  if (tsconfig.extends) fail('apps/web/tsconfig.json now extends another file, so this script needs updating.')
  if (JSON.stringify(tsconfig.compilerOptions?.paths) !== JSON.stringify({ '@/*': ['./src/*'] })) fail('apps/web/tsconfig.json: "paths" is no longer exactly { "@/*": ["./src/*"] }, so this script needs updating.')
  if (!tsconfig.include?.includes('**/*.ts') || !tsconfig.include?.includes('**/*.tsx')) fail('apps/web/tsconfig.json no longer includes **/*.ts and **/*.tsx, so ui/ would not be type-checked.')
  tsconfig.compilerOptions.paths['@pet-adopt/ui/*'] = ['./ui/src/*']
  write('tsconfig.json', json(tsconfig))
}

// 5. The files that know where they sit.
edit('src/db/client.ts', "export const DEFAULT_SQLITE_URL = 'file:../../data/pet-adopt.db'", "export const DEFAULT_SQLITE_URL = 'file:./data/pet-adopt.db'")
edit('.env.example', 'DATABASE_URL=file:../../data/pet-adopt.db\n', 'DATABASE_URL=file:./data/pet-adopt.db\n')
edit('.env.example', '#\n# Moving a site that kept uploads on disk (data/media): `pnpm --filter @pet-adopt/web storage:copy-local`.\n', '')
edit('components.json', '"css": "../../packages/ui/src/styles/globals.css"', '"css": "ui/src/styles/globals.css"')
edit(
  'ui/src/styles/globals.css',
  `/* Where Tailwind looks for class names (paths are relative to this file, in packages/ui): the app,
   these components, and the plugins' screens. Anything not listed is left out of the CSS.
   Plugins are found in two places: as source in plugins/ (the project's own repository; a site
   without that folder skips it) and as installed npm packages named @pet-adopt/plugin-*, whose
   compiled dist/ holds the class names. A plugin with another name needs a line of its own here. */
@source "../../../../apps/web/src";
@source "../components";
@source "../../../../plugins";
@source "../../../../apps/web/node_modules/@pet-adopt/plugin-*/dist";
`,
  `/* Where Tailwind looks for class names (paths are relative to this file, in ui/src/styles): the
   site, these components, and installed plugins named @pet-adopt/plugin-*, whose compiled dist/
   holds the class names. Anything not listed is left out of the CSS. A plugin with another name
   needs a line of its own here. */
@source "../../../src";
@source "../components";
@source "../../../node_modules/@pet-adopt/plugin-*/dist";
`,
)
{
  // Unchanged, but a site depends on each of these lines.
  const config = read('next.config.ts')
  for (const needed of ['root: installRoot(),', 'transpilePackages: localSourcePackages(),', "'./drizzle/sqlite/*.sql'", "'./assets/sample-pet.png'"]) {
    if (!config.includes(needed)) fail(`apps/web/next.config.ts no longer has \`${needed}\`, so this script needs updating.`)
  }
  const setup = read('scripts/setup-env.ts')
  if (!setup.includes("path.join(appDir, 'docker-compose.yml')")) fail('apps/web/scripts/setup-env.ts no longer looks for docker-compose.yml beside .env.example.')
  const shadcn = parse(read('ui/components.json'), 'packages/ui/components.json')
  if (shadcn.tailwind?.css !== 'src/styles/globals.css') fail('packages/ui/components.json: tailwind.css is no longer src/styles/globals.css.')
  const eslint = read('eslint.config.mjs')
  if (/from\s+["']\.\.\//.test(eslint)) fail('apps/web/eslint.config.mjs imports a file outside the app.')
}

// 6. The two files a site owner edits to add a plugin. A new site has none.
{
  for (const [file, needed] of /** @type {const} */ ([['pet-adopt.config.ts', 'defineConfig('], ['pet-adopt.blocks.ts', 'defineBlocks(']])) {
    if (!read(file).includes(needed)) fail(`apps/web/${file} no longer calls ${needed}...), so this script needs updating.`)
  }
  write(
    'pet-adopt.config.ts',
    `import { defineConfig } from "@pet-adopt/plugin-sdk";

// Plugins are registered here. Each one can add screens and dashboard cards to the admin.
// To add one, install it together with the SDK, so the two are always on the same release:
//
//   pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest
//
// then import it and put it in the list:
//
//   import { formBuilder } from "@pet-adopt/plugin-form-builder";
//   plugins: [formBuilder()],
//
// A plugin with page builder blocks also goes in pet-adopt.blocks.ts. Its README says what else
// it needs. Email is built in (Settings > Email); a plugin with \`email: { send }\` can replace it.
export default defineConfig({
  plugins: [],
});
`,
  )
  write(
    'pet-adopt.blocks.ts',
    `import { defineBlocks } from "@pet-adopt/plugin-sdk";

// Page builder blocks that plugins add. Each one shows up in the page builder under "Plugins".
// Install the plugin first (see pet-adopt.config.ts), then list its block here. This file is
// loaded by the browser, so import only a plugin's block module, never the plugin itself:
//
//   import { formBlock } from "@pet-adopt/plugin-form-builder/block";
//   export default defineBlocks([formBlock]);
export default defineBlocks([]);
`,
  )
}

// 7. .gitignore, from the repository's: its own lines go, the rest stays. npm leaves .gitignore
// files out of a package, so it travels as _gitignore.
{
  /** Lines that only make sense in the project's repository. Each must be there to be removed. */
  const REMOVED = [
    '.pnp',
    '.pnp.js',
    '.turbo',
    '# local Claude Code settings and preview config',
    '.claude/',
    '# personal planning notes',
    'COMPONENTS.md',
    '.playwright-mcp/',
    '# compiled packages (built when a package is packed for npm)',
    '/packages/*/dist',
    '/plugins/*/dist',
    "# the docs site's generated content",
    'apps/docs/.source',
    '# the files of a new site, built when create-pet-adopt is packed',
    '/packages/create-pet-adopt/template',
  ]
  /** @type {[string, string][]} */
  const REPLACED = [
    ['# next and turbo', '# next'],
    ['# Local tool output and notes, not part of the project', '# written by `next dev` for coding tools, not part of the site'],
    // `next dev` writes it into the folder it runs in.
    ['apps/web/AGENTS.md', '/AGENTS.md'],
  ]
  let lines = readRepo('.gitignore').split('\n')
  for (const line of REMOVED) {
    if (lines.filter((entry) => entry === line).length !== 1) fail(`.gitignore has no "${line}" line (or more than one), so this script needs updating.`)
    lines = lines.filter((entry) => entry !== line)
  }
  for (const [from, to] of REPLACED) {
    if (lines.filter((entry) => entry === from).length !== 1) fail(`.gitignore has no "${from}" line (or more than one), so this script needs updating.`)
    lines = lines.map((entry) => (entry === from ? to : entry))
  }
  const text = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`
  for (const needed of ['node_modules', '.next', 'next-env.d.ts', '.env', '.env.local', '.env.*.local', '*.db', '/data', '*.tsbuildinfo', '/AGENTS.md']) {
    if (!text.split('\n').includes(needed)) fail(`The root .gitignore no longer ignores ${needed}, which a site needs.`)
  }
  write('_gitignore', text)
}

// 8. Root files as they are, and the README for a site owner.
for (const file of ['docker-compose.yml', 'LICENSE']) write(file, readRepo(file))
if (existsSync(path.join(repo, SITE_README))) {
  write('README.md', readRepo(SITE_README).replaceAll('{{version}}', version))
} else if (allowDirty) {
  console.warn(`build-template: ${SITE_README} is missing, so the template gets a one-line README (allowed with --allow-dirty). Do not publish this.`)
  write('README.md', `# A Pet Adopt site\n\nMade with create-pet-adopt from Pet Adopt ${version}.\n`)
} else {
  fail(`${SITE_README} is missing: the README of a created site.`)
}

// 9. The lockfile, when the packed SDK is at hand. Its version is not on npm before a release, so
// the template is installed once with the SDK taken from the tarball, and the lockfile that makes
// is rewritten to what the registry gives for the same file: the entry keeps the tarball's
// integrity, which is the hash of the very file that gets published.
if (packagesDir) {
  const tarball = path.join(packagesDir, `pet-adopt-plugin-sdk-${version}.tgz`)
  if (!existsSync(tarball)) fail(`PET_ADOPT_PACKAGES: ${tarball} was not found. Pack the SDK there first: (cd packages/plugin-sdk && pnpm pack --pack-destination <folder>)`)
  const inside = run('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' })
  if (inside.status !== 0) fail(`Could not read ${tarball}: ${(inside.stderr ?? '').trim()}`)
  const packed = parse(inside.stdout, `${tarball}: package.json`)
  if (packed.name !== SDK || packed.version !== version) fail(`${tarball} holds ${packed.name}@${packed.version}, not ${SDK}@${version}.`)

  // Outside the repository, or pnpm would treat the folder as part of this workspace.
  const work = mkdtempSync(path.join(os.tmpdir(), 'pet-adopt-template-'))
  try {
    cpSync(out, work, { recursive: true })
    renameSync(path.join(work, '_gitignore'), path.join(work, '.gitignore'))
    const workspaceFile = path.join(work, 'pnpm-workspace.yaml')
    const workspace = readFileSync(workspaceFile, 'utf8')
    const override = `  "${SDK}": "file:${tarball.split(path.sep).join('/')}"`
    const withOverride = workspace.replace(/^overrides:[ \t]*$/m, (heading) => `${heading}\n${override}`)
    if (withOverride === workspace) fail('pnpm-workspace.yaml has no "overrides:" line to put the packed SDK under.')
    writeFileSync(workspaceFile, withOverride)
    console.log('build-template: resolving the lockfile (pnpm install --lockfile-only)')
    // CI=true makes pnpm refuse to write a lockfile unless told it may.
    const install = run('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile', '--ignore-scripts'], { cwd: work, encoding: 'utf8' })
    if (install.status !== 0) fail(`pnpm install --lockfile-only failed in ${work}:\n${install.stdout ?? ''}\n${install.stderr ?? ''}`)
    const lockfile = path.join(work, 'pnpm-lock.yaml')
    if (!existsSync(lockfile)) fail('pnpm install --lockfile-only wrote no pnpm-lock.yaml.')
    write('_pnpm-lock.yaml', registryLockfile(readFileSync(lockfile, 'utf8'), SDK, version, `^${version}`))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  console.log(`build-template: included a lockfile that names ${SDK}@${version}`)
} else {
  console.log('build-template: no PET_ADOPT_PACKAGES, so the template has no lockfile (a site then resolves its dependencies when it installs). Not for publishing.')
}

/**
 * Turns a lockfile made with `overrides: <name>: file:<tarball>` into the one the registry gives.
 * The lockfile's layout is pnpm's own: every pattern must match exactly as expected, or this stops.
 * @param {string} text @param {string} name @param {string} packedVersion @param {string} range
 */
function registryLockfile(text, name, packedVersion, range) {
  const esc = (/** @type {string} */ value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  const count = (/** @type {RegExp} */ pattern) => [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))].length
  const n = esc(name)
  // 1. The override itself, and the `overrides:` heading when nothing else is under it.
  const override = new RegExp(`^  '?${n}'?: file:.*\\n`, 'm')
  if (count(override) !== 1) fail(`The lockfile has no single override line for ${name}; pnpm's lockfile layout may have changed.`)
  text = text.replace(override, '')
  text = text.replace(/^overrides:\n\n/m, '')
  // 2. The importer's specifier.
  const specifier = new RegExp(`(\\n      '${n}':\\n        specifier: )file:\\S+`)
  if (count(specifier) !== 1) fail(`The lockfile has no single specifier for ${name}; pnpm's lockfile layout may have changed.`)
  text = text.replace(specifier, `$1${range}`)
  // 3. The package entry: no tarball address, no version line.
  const entry = new RegExp(`(\\n  '${n}@)file:[^']+(':\\n    resolution: \\{integrity: [^,}]+), tarball: file:[^}]+\\}\\n    version: ${esc(packedVersion)}\\n`)
  if (count(entry) !== 1) fail(`The lockfile has no single package entry with a tarball for ${name}; pnpm's lockfile layout may have changed.`)
  text = text.replace(entry, `$1${packedVersion}$2}\n`)
  // 4. Every other reference.
  text = text.replace(new RegExp(`${n}@file:[^()'\\s]+`, 'g'), `${name}@${packedVersion}`)
  text = text.replace(new RegExp(`(\\n      '${n}':\\n        specifier: \\S+\\n        version: )file:[^()\\s]+`), `$1${packedVersion}`)
  text = text.replace(new RegExp(`(\\n      '${n}': )file:[^()\\s]+`, 'g'), `$1${packedVersion}`)
  if (/[\s@']file:/.test(text)) fail('The lockfile still points at a local file after the rewrite.')
  if (!text.includes(`'${name}@${packedVersion}':`)) fail(`The lockfile does not name ${name}@${packedVersion} after the rewrite.`)
  if (!text.includes("specifier: link:./ui")) fail('The lockfile does not link ./ui.')
  return text
}

// 10. The manifest: what `create-pet-adopt update` compares a site with. A hash per file under
// its real name; text is hashed with CRLF turned into LF, so a checkout that converted line ends
// still counts as unchanged. Written last: it lists everything else.
{
  const sitePkg = parse(read('package.json'), 'package.json')
  /** @type {Record<string, string>} */
  const files = {}
  for (const file of filesUnder(out).sort()) {
    const bytes = readFileSync(path.join(out, file))
    const real = file === '_gitignore' ? '.gitignore' : file === '_pnpm-lock.yaml' ? 'pnpm-lock.yaml' : file
    if (real in files) fail(`${file} and ${real} are both in the template.`)
    files[real] = createHash('sha256').update(isBinary(bytes) ? bytes : bytes.toString('utf8').replaceAll('\r\n', '\n')).digest('hex')
  }
  write(
    '.pet-adopt/template.json',
    json({
      version,
      package: {
        scripts: sitePkg.scripts,
        dependencies: sitePkg.dependencies,
        devDependencies: sitePkg.devDependencies,
        engines: sitePkg.engines,
        packageManager: sitePkg.packageManager,
        type: sitePkg.type,
      },
      files: sorted(files),
    }),
  )
}

// 11. Anything left that only makes sense in this repository.
const scan = scanSite(out, { version })
if (scan.problems.length) fail(`the template has things that must not be in a site:\n  ${scan.problems.join('\n  ')}`)
if (readdirSync(out).some((name) => name === '.gitignore' || name === 'pnpm-lock.yaml')) fail('The template holds .gitignore or pnpm-lock.yaml under its real name, which npm would leave out.')

console.log(`Template for Pet Adopt ${version} written to ${path.relative(process.cwd(), out) || '.'}`)
console.log(`  ${copied} files copied from ${COPIED.map(([from]) => from).join(' and ')}, ${scan.files} files in all, ${packagesDir ? 'with' : 'without'} a lockfile`)
