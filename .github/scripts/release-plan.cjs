// Release rules for ci.yml and publish-packages.yml. Plain Node, no dependencies; reads the
// repository (and, for `plan`, npm's public registry). Needs the commit's parent (fetch-depth: 2).
//
//   node .github/scripts/release-plan.cjs check            Offline. CI, on every pull request and push.
//   node .github/scripts/release-plan.cjs rules            Offline. The release rules for the current version.
//   node .github/scripts/release-plan.cjs introduced       Offline. Does this commit raise the version?
//   node .github/scripts/release-plan.cjs plan [--all]     Is this commit a release, and what is missing on npm?
//   node .github/scripts/release-plan.cjs notes <version>  Print that version's CHANGELOG.md section.
//
// A release is the commit that RAISES the project's version (compared with its first parent: the
// merge commit, or the squashed commit, of a release pull request; a rebase merge of several commits
// leaves the change in an earlier commit, so release pull requests are not rebase-merged). It keeps
// every versioned package.json on that one version, is a plain X.Y.Z (no prerelease), and dates its
// CHANGELOG.md section in the project's format ("## 0.2.0 (29 Nov 2026)"). `plan` also needs the
// version to be newer than what npm has. A commit that lowers the version (a revert of a release that
// was never published) is not a release. `plan --all` (a run by hand) applies the rules to the
// current version without requiring this commit to raise it.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..', '..')

/** The npm packages, in publishing order: the plugins take the SDK as a peer dependency. */
const PUBLISHED = [
  { dir: 'packages/plugin-sdk', name: '@pet-adopt/plugin-sdk' },
  { dir: 'plugins/form-builder', name: '@pet-adopt/plugin-form-builder' },
  { dir: 'plugins/instagram-feed', name: '@pet-adopt/plugin-instagram-feed' },
]

/** Everything that carries the project's version (the release runbook's list). */
const VERSIONED = [
  '.',
  'apps/web',
  // The engine's packages: private until they are published, raised with the rest.
  'packages/core',
  'packages/site',
  'packages/admin',
  'packages/next',
  // The stand-in for a site's config files: core and site depend on it, so it moves with them.
  'packages/site-config',
  'plugins/adoption-tips',
  ...PUBLISHED.map((p) => p.dir),
]

const VERSION = /^\d+\.\d+\.\d+$/
const MONTHS = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec'

function fail(message) {
  console.error(`::error::${message}`)
  process.exit(1)
}

const readJson = (dir) => JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'))

/** The root package.json's version in the commit's first parent. */
function parentVersion() {
  try {
    const text = execFileSync('git', ['show', 'HEAD^1:package.json'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return JSON.parse(text).version
  } catch {
    fail('Could not read package.json in this commit\'s parent. Check out with fetch-depth: 2.')
  }
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The CHANGELOG.md section of `version`: its heading line and everything up to the next release. */
function changelogSection(version) {
  const lines = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').split('\n')
  const start = lines.findIndex((line) => line.startsWith(`## ${version} `) || line === `## ${version}`)
  if (start === -1) return null
  let end = lines.findIndex((line, i) => i > start && line.startsWith('## '))
  if (end === -1) end = lines.length
  return { heading: lines[start], body: lines.slice(start + 1, end).join('\n').trim() }
}

/** The release rules every release commit must meet. Returns the version. */
function checkRelease() {
  const versions = VERSIONED.map((dir) => ({ dir: dir === '.' ? 'root' : dir, version: readJson(dir).version }))
  const version = versions[0].version
  if (versions.some((v) => v.version !== version)) {
    fail(`The packages do not share one version (${versions.map((v) => `${v.dir} ${v.version}`).join(', ')}). A release sets the same version in all of them.`)
  }
  for (const { dir, name } of PUBLISHED) {
    if (readJson(dir).name !== name) fail(`${dir}/package.json is named ${readJson(dir).name}, expected ${name}.`)
  }
  if (!VERSION.test(version)) fail(`${version} is not a plain X.Y.Z version. Prerelease versions are not published by this workflow.`)
  const section = changelogSection(version)
  if (!section) fail(`CHANGELOG.md has no section for ${version}. A release adds "## ${version} (D Mon YYYY)", for example "## ${version} (29 Nov 2026)".`)
  if (!new RegExp(`^## ${escape(version)} \\(\\d{1,2} (${MONTHS}) \\d{4}\\)$`).test(section.heading)) {
    fail(`CHANGELOG.md's heading "${section.heading}" is not dated as "## ${version} (D Mon YYYY)", for example "## ${version} (29 Nov 2026)".`)
  }
  if (!section.body) fail(`CHANGELOG.md's ${version} section is empty.`)
  return version
}

/** Writes key=value lines to $GITHUB_OUTPUT (when set) and prints them. Values are checked: no newlines. */
function output(values) {
  const lines = Object.entries(values).map(([key, value]) => {
    if (/[\r\n]/.test(String(value))) fail(`Refusing to write an output with a line break (${key}).`)
    return `${key}=${value}`
  })
  for (const line of lines) console.log(line)
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n')
}

/** -1, 0 or 1 for two plain X.Y.Z versions. */
function compare(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

/** A package's page on the registry (its versions and dist-tags); null when it does not exist. */
async function packument(name) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(`https://registry.npmjs.org/${name}`, { signal: AbortSignal.timeout(20_000), headers: { accept: 'application/vnd.npm.install-v1+json' } })
      if (response.status === 404) return null
      if (response.ok) return await response.json()
      console.warn(`npm answered ${response.status} for ${name} (try ${attempt} of 3)`)
    } catch (error) {
      console.warn(`Could not reach npm for ${name} (try ${attempt} of 3): ${error.message}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 3000 * attempt))
  }
  fail(`Could not read ${name} from npm. Run this workflow again once npm answers.`)
}

/** Whether this commit raises the version over its parent's (both plain X.Y.Z; anything else is not a raise). */
function raises(current, before) {
  return VERSION.test(current) && VERSION.test(before) ? compare(current, before) > 0 : current !== before && VERSION.test(current)
}

function sharedVersionOnly(current) {
  const versions = VERSIONED.map((dir) => readJson(dir).version)
  if (versions.some((v) => v !== current)) fail(`The packages do not share one version (${versions.join(', ')}). Only a release changes them, all together.`)
}

function check() {
  const current = readJson('.').version
  const before = parentVersion()
  if (!raises(current, before)) {
    // Not a release: only the shared version is checked, so a stray edit is caught early.
    sharedVersionOnly(current)
    if (current === before) console.log(`Not a release (the version stays ${current}).`)
    else console.log(`::notice::Not a release: this commit lowers the version (${before} to ${current}), as reverting a release that was never published does. Nothing is published or tagged.`)
    return
  }
  const version = checkRelease()
  console.log(`This commit releases ${version} (was ${before}). When it is merged (with a merge commit or squashed, not rebased) and CI passes on main, the publish workflow packs the packages and waits for an approval.`)
}

function rules() {
  const version = checkRelease()
  console.log(`The release rules hold for ${version}.`)
}

function introduced() {
  const current = readJson('.').version
  output({ release: raises(current, parentVersion()) ? 'true' : 'false', version: current })
}

async function plan(all) {
  const current = readJson('.').version
  if (!all && !raises(current, parentVersion())) {
    console.log(`Not a release: this commit does not raise the version (${current}).`)
    // A safety net for a release that was missed (a rebase merge, say): warn while main carries a
    // version npm does not have. A warning only: publishing it is a decision, made by hand.
    if (VERSION.test(current)) {
      const page = await packument(PUBLISHED[0].name)
      if (page && !(page.versions && page.versions[current])) {
        console.log(`::warning::main is at ${current}, which is not on npm. If its release was missed, publish by hand: Actions > Publish packages > all, dry run off.`)
      }
    }
    return output({ release: 'false', publish: 'false', version: current, packages: '' })
  }
  const version = checkRelease()
  const missing = []
  for (const pkg of PUBLISHED) {
    const page = await packument(pkg.name)
    if (!page) fail(`${pkg.name} is not on npm at all. Its first version is published by hand (see the releasing guide).`)
    if (page.versions && page.versions[version]) continue
    const latest = page['dist-tags'] && page['dist-tags'].latest
    if (latest && VERSION.test(latest) && compare(version, latest) <= 0) {
      fail(`${pkg.name}: ${version} is not newer than ${latest}, the latest on npm. Raise the version.`)
    }
    missing.push(pkg)
  }
  console.log(missing.length ? `Releasing ${version}: ${missing.map((p) => p.name).join(', ')} still to publish.` : `${version} is on npm already: only the tag and the release are left.`)
  output({ release: 'true', publish: missing.length ? 'true' : 'false', version, packages: missing.map((p) => p.dir).join(' ') })
}

function notes(version) {
  if (!version || !VERSION.test(version)) fail('Usage: release-plan.cjs notes <X.Y.Z>')
  const section = changelogSection(version)
  if (!section) fail(`CHANGELOG.md has no section for ${version}.`)
  process.stdout.write(section.body + '\n')
}

const [command, argument] = process.argv.slice(2)
if (command === 'check') check()
else if (command === 'rules') rules()
else if (command === 'introduced') introduced()
else if (command === 'plan') plan(argument === '--all')
else if (command === 'notes') notes(argument)
else fail('Usage: release-plan.cjs check | rules | introduced | plan [--all] | notes <version>')
