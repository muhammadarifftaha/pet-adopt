// Looks through the files of a site for anything that only makes sense in the project's own
// repository: its folders, its workspace tools, a plugin installed without the SDK. Run at the end
// of build-template.mjs on the template, and by CI on a site that create-pet-adopt made.
//
//   node scripts/scan-site.mjs <folder>              a built template (files as they are packed)
//   node scripts/scan-site.mjs <folder> --git        a created site: only the files git tracks
//
// Prints one line per problem (file:line) and exits 1, or one summary line.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(import.meta.dirname, '../../..')

/** Folders and files a site never holds, at any depth. */
const FORBIDDEN_NAMES = new Set(['node_modules', 'CLAUDE.md', 'AGENTS.md', 'turbo.json', '.claude', '.github', '.turbo', '.next', '.remember', '.env'])
/** Paths a site never holds, from its root. */
const FORBIDDEN_PATHS = ['apps', 'packages', 'plugins', 'scripts/check-backend.ts', 'scripts/check-demo.ts', 'scripts/storage-copy-local.ts', 'ui/eslint.config.mjs', 'ui/tsconfig.json', 'CHANGELOG.md', 'SECURITY.md']
/** What a site cannot do without. */
const NEEDED = ['package.json', 'pnpm-workspace.yaml', 'tsconfig.json', 'next.config.ts', 'eslint.config.mjs', '.env.example', 'README.md', 'LICENSE', 'docker-compose.yml', 'pet-adopt.config.ts', 'pet-adopt.blocks.ts', 'components.json', 'scripts/setup-env.ts', 'scripts/migrate.ts', 'src/db/client.ts', 'drizzle/sqlite/meta/_journal.json', 'drizzle/pg/meta/_journal.json', 'assets/sample-pet.png', 'ui/package.json', 'ui/components.json', 'ui/src/styles/globals.css', '.pet-adopt/template.json']

/**
 * Text that must not be in any file of a site. `workspace:` as text is allowed: next.config.ts
 * names the three local protocols in a comment and a pattern.
 * @type {[RegExp, string][]}
 */
const FORBIDDEN_TEXT = [
  [/apps\/web/, 'apps/web'],
  [/apps\/docs/, 'apps/docs'],
  [/packages\/ui/, 'packages/ui'],
  [/packages\/plugin-sdk/, 'packages/plugin-sdk'],
  [/@pet-adopt\/web/, '@pet-adopt/web'],
  [/--filter\b/, '--filter'],
  [/\.\.\/\.\.\/data/, '../../data'],
  [/\.\.\/\.\.\/docker-compose/, '../../docker-compose'],
  [/\bturbo\b/, 'turbo'],
  [/monorepo/i, 'monorepo'],
  [/CLAUDE/, 'CLAUDE'],
  [/\.claude\b/, '.claude'],
  [/\.github\b/, '.github'],
  [/repo root/i, 'repo root'],
  [/repository root/i, 'repository root'],
  [/check-backend/, 'check-backend'],
  [/check-demo/, 'check-demo'],
  [/storage[-:]copy-local/, 'storage:copy-local'],
  // A plugins/ folder beside the site. Not the site's own src/plugins, an "@/plugins/..." import
  // or the /admin/plugins address, which all have something before the word.
  [/(?<![\w/@.-])plugins\/|\.\.\/plugins\b/, 'a plugins/ folder'],
]

/** @param {Buffer} bytes */
export const isBinary = (bytes) => bytes.subarray(0, 8000).includes(0)

/** Every file under a folder, as paths relative to it with forward slashes. @param {string} dir @param {string} [inside] @returns {string[]} */
export function filesUnder(dir, inside = '') {
  return readdirSync(path.join(dir, inside), { withFileTypes: true }).flatMap((entry) => {
    const relative = inside ? `${inside}/${entry.name}` : entry.name
    return entry.isDirectory() ? filesUnder(dir, relative) : [relative]
  })
}

/**
 * @param {string} dir The template or the site.
 * @param {{ git?: boolean, version?: string }} [options] `git`: a created site, scanned through
 *   `git ls-files` (it also holds node_modules, .env and a build). `version`: the release the
 *   site must name; left out, package.json and the manifest must only agree with each other.
 * @returns {{ problems: string[], files: number }}
 */
export function scanSite(dir, options = {}) {
  /** @type {string[]} */
  const problems = []
  /** @type {string[]} */
  let files
  if (options.git) {
    const listed = spawnSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (listed.status !== 0) return { problems: [`git ls-files failed in ${dir}: ${(listed.stderr ?? '').trim() || 'is git installed?'}`], files: 0 }
    files = listed.stdout.split('\0').filter((file) => file && existsSync(path.join(dir, file)))
  } else {
    files = filesUnder(dir)
  }
  // As packed, two files travel under other names (npm leaves the real ones out of a package).
  const real = (/** @type {string} */ file) => (file === '_gitignore' ? '.gitignore' : file === '_pnpm-lock.yaml' ? 'pnpm-lock.yaml' : file)
  const names = new Set(files.map(real))

  // 1. Structure.
  for (const file of files) {
    const parts = file.split('/')
    const bad = parts.find((part) => FORBIDDEN_NAMES.has(part) || (/^\.env\./.test(part) && part !== '.env.example'))
    if (bad) problems.push(`${file}: a site never holds ${bad}.`)
    const root = FORBIDDEN_PATHS.find((entry) => file === entry || file.startsWith(`${entry}/`))
    if (root) problems.push(`${file}: a site never holds ${root}.`)
  }
  for (const needed of [...NEEDED, '.gitignore']) {
    if (!names.has(needed)) problems.push(`${needed} is missing.`)
  }

  // 2. package.json and the manifest.
  /** @param {string} file @returns {Record<string, any> | null} */
  const readJson = (file) => {
    if (!names.has(file)) return null
    try {
      return JSON.parse(readFileSync(path.join(dir, file), 'utf8'))
    } catch {
      problems.push(`${file} is not JSON.`)
      return null
    }
  }
  const pkg = readJson('package.json')
  const manifest = readJson('.pet-adopt/template.json')
  if (pkg) {
    const version = options.version ?? pkg.petAdopt?.version
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) problems.push('package.json: petAdopt.version is not a plain X.Y.Z version.')
    else if (pkg.petAdopt?.version !== version) problems.push(`package.json: petAdopt.version is ${pkg.petAdopt?.version}, not ${version}.`)
    if (pkg.private !== true) problems.push('package.json: a site is private.')
    if ('workspaces' in pkg) problems.push('package.json: a site has no workspaces.')
    for (const group of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, range] of Object.entries(pkg[group] ?? {})) {
        if (typeof range !== 'string') continue
        if (range.startsWith('workspace:')) problems.push(`package.json: ${name} is "${range}", and a site is not a workspace.`)
        if (name === 'turbo') problems.push('package.json: turbo is a dependency.')
        if (name.startsWith('@pet-adopt/plugin-') && name !== '@pet-adopt/plugin-sdk') problems.push(`package.json: ${name} is a dependency; a new site has no plugins.`)
      }
    }
    if (pkg.dependencies?.['@pet-adopt/plugin-sdk'] !== `^${version}`) problems.push(`package.json: @pet-adopt/plugin-sdk is "${pkg.dependencies?.['@pet-adopt/plugin-sdk']}", not "^${version}".`)
    if (pkg.dependencies?.['@pet-adopt/ui'] !== 'link:./ui') problems.push(`package.json: @pet-adopt/ui is "${pkg.dependencies?.['@pet-adopt/ui']}", not "link:./ui".`)
    for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
      if (['check:backend', 'check:demo', 'storage:copy-local'].includes(name)) problems.push(`package.json: the script ${name} is not for a site.`)
      if (typeof command === 'string' && /\bturbo\b|--filter\b/.test(command)) problems.push(`package.json: the script ${name} calls turbo or --filter.`)
    }
    if (pkg.scripts?.['pet-adopt:update'] !== 'pnpm dlx create-pet-adopt@latest update') problems.push('package.json: the script pet-adopt:update is missing or changed.')
    if (manifest && manifest.version !== pkg.petAdopt?.version) problems.push(`.pet-adopt/template.json is for ${manifest.version}, package.json says ${pkg.petAdopt?.version}.`)
  }

  // 3. Text, every file but the lockfile (other packages' names and addresses, not ours).
  for (const file of files) {
    if (real(file) === 'pnpm-lock.yaml') continue
    const bytes = readFileSync(path.join(dir, file))
    if (isBinary(bytes)) continue
    bytes
      .toString('utf8')
      .split('\n')
      .forEach((line, index) => {
        // A site made with --packages (testing) has overrides that point at files on this machine.
        if (file === 'pnpm-workspace.yaml' && /:\s*"?file:/.test(line)) return
        for (const [pattern, label] of FORBIDDEN_TEXT) {
          if (pattern.test(line)) problems.push(`${file}:${index + 1}: names ${label}: ${line.trim().slice(0, 140)}`)
        }
      })
  }

  // 4. Every instruction to add a plugin installs the SDK with it (the repository's own check).
  {
    const check = spawnSync(process.execPath, [path.join(repo, '.github/scripts/check-plugin-installs.cjs'), dir], { encoding: 'utf8' })
    if (check.status !== 0) {
      const lines = `${check.stderr ?? ''}`.split('\n').filter((line) => line.startsWith('::error::'))
      problems.push(...(lines.length ? lines.map((line) => `adds a plugin without the SDK: ${line.slice('::error::'.length)}`) : [`check-plugin-installs.cjs failed: ${(check.stderr ?? '').trim()}`]))
    }
  }

  return { problems, files: files.length }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const folder = args.find((arg) => !arg.startsWith('--'))
  if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) {
    console.error('Usage: node scripts/scan-site.mjs <folder> [--git]')
    process.exit(2)
  }
  const { problems, files } = scanSite(path.resolve(folder), { git: args.includes('--git') })
  if (problems.length) {
    for (const problem of problems) console.error(`::error::${problem}`)
    console.error(`\n${problems.length} thing${problems.length === 1 ? '' : 's'} that must not be in a site.`)
    process.exit(1)
  }
  console.log(`scan-site: ${files} files, nothing that belongs only to the project's own repository.`)
}
