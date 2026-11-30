#!/usr/bin/env node
// create-pet-adopt: starts a new Pet Adopt site in a new folder, and updates one later.
//
//   pnpm create pet-adopt my-shelter        a new site
//   pnpm pet-adopt:update                   in a site: move it to this package's release
//                                           (the script runs `pnpm dlx create-pet-adopt@latest update`)
//
// The files of a site travel inside this package (the `template` folder, built from the project
// by scripts/build-template.mjs when the package is packed), so create-pet-adopt@X.Y.Z always
// gives the X.Y.Z files.
//
// create: copies them, writes .env with a new secret, installs the packages and starts a git
// repository whose history is one commit. It changes nothing outside the new folder.
//
// update: compares the site with the release it was made from (the hashes in
// .pet-adopt/template.json) and with this package's template, file by file. Files the site never
// changed are replaced, files only the site changed are kept, and files both changed are merged
// with `git merge-file`. It never commits, stages or stashes: the changes are left in the working
// tree for the site's owner to review.
//
// No dependencies: plain Node, with its own reader for packed packages (.tgz).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { gunzipSync } from 'node:zlib'

const PROJECT_URL = 'https://github.com/muhammadarifftaha/pet-adopt'
const DOCS_URL = 'https://pet-adopt.dev/docs'
const TEMPLATE = path.join(import.meta.dirname, 'template')
const MANIFEST = '.pet-adopt/template.json'
const DATABASES = /** @type {const} */ (['sqlite', 'postgres'])
const POSTGRES_URL = 'postgres://postgres:postgres@localhost:5432/pet_adopt'
const SDK = '@pet-adopt/plugin-sdk'
// Written out in full: the repository's check of add-a-plugin instructions reads this line too.
const ADD_A_PLUGIN = 'pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest'
const BIG = 256 * 1024 * 1024

const HELP = `Start a new Pet Adopt site, or update one.

  pnpm create pet-adopt [folder] [options]      a new site in a new folder
  pnpm pet-adopt:update [options]               in a site: update it (see "update --help")

Options
  --db <sqlite|postgres>   The database for local development (default: sqlite)
  --no-install             Do not run "pnpm install"
  --no-git                 Do not start a git repository
  -y, --yes                Take the default for anything not given
  -h, --help               Show this

For testing before a release
  --packages <folder>      Take the @pet-adopt packages from the .tgz files in this folder
                           (made with "pnpm pack") and not from npm
`

const UPDATE_HELP = `Update a Pet Adopt site to the release this create-pet-adopt holds.

  pnpm pet-adopt:update [options]
  pnpm dlx create-pet-adopt@latest update [options]      the same thing
  pnpm dlx create-pet-adopt@X.Y.Z update                 to one release, not the latest

Run it in the site's folder, with nothing uncommitted. Files you never changed are replaced,
files only you changed are kept, files both changed are merged (conflicts are marked in the
file). .env, pet-adopt.config.ts and pet-adopt.blocks.ts are never touched. Nothing is
committed: review with "git status" and "git diff", then commit.

Options
  --dry-run                Say what would change; write nothing
  --no-install             Do not run "pnpm install" afterwards
  --base <folder|.tgz>     Where the files of the site's current release are: a create-pet-adopt
                           package (a .tgz from "npm pack", or its folder). Without it they are
                           downloaded from npm, and only when a file needs merging
  -h, --help               Show this

Exit code: 0 when done, 2 when a conflict was left for you to resolve (with --dry-run: when
one would be), 1 when the update was refused and nothing was changed, 3 when it stopped part of the way or
pnpm install failed (the output says how to go on).
`

/** @param {string} message @param {number} [code] @returns {never} */
function stop(message, code = 1) {
  console.error(`\n${message}`)
  process.exit(code)
}

/**
 * Runs a program and returns what it printed. Arguments are passed as a list, never through a
 * shell, so a folder name cannot be read as a command. (pnpm and npm on Windows are .cmd files,
 * which only a shell can start; their arguments here are fixed words.)
 * @param {string} command @param {string[]} args @param {{ cwd?: string, show?: boolean, input?: string }} [options]
 */
function run(command, args, { cwd, show = false, input } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    input,
    maxBuffer: BIG,
    stdio: show ? 'inherit' : [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    shell: process.platform === 'win32' && (command === 'pnpm' || command === 'npm'),
  })
  const raw = result.stdout ?? ''
  return { ok: result.status === 0, status: result.status, out: raw.trim(), raw, err: (result.stderr ?? '').trim() }
}

/** @param {string} file @returns {any} */
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`
/** @param {string} text */
const lastLine = (text) => text.trim().split('\n').pop() ?? ''
/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
/** @param {Record<string, any>} group */
const sorted = (group) => Object.fromEntries(Object.entries(group).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
/** -1, 0 or 1 for two X.Y.Z versions. @param {string} a @param {string} b */
function compareVersions(a, b) {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

/** npm leaves .gitignore and pnpm-lock.yaml out of a package, so the template holds them under these names. */
const TEMPLATE_NAMES = /** @type {Record<string, string>} */ ({ '.gitignore': '_gitignore', 'pnpm-lock.yaml': '_pnpm-lock.yaml' })
/** A site's path as the template names it. @param {string} file */
const templateName = (file) => TEMPLATE_NAMES[file] ?? file

/** @param {Buffer} bytes */
const isBinary = (bytes) => bytes.subarray(0, 8000).includes(0)
/**
 * The hash the manifest records for a file. Text is hashed with CRLF turned into LF, so a
 * checkout that converted line ends still counts as unchanged. (The same rule as
 * scripts/build-template.mjs, which writes the manifest.)
 * @param {Buffer} bytes
 */
const hashOf = (bytes) => createHash('sha256').update(isBinary(bytes) ? bytes : bytes.toString('utf8').replaceAll('\r\n', '\n')).digest('hex')

/**
 * The files in a packed npm package (.tgz), by their path inside it. A tar file is a run of
 * 512-byte headers, each followed by its file's bytes padded to 512. Long paths come in one of
 * three ways, all read here: the header's prefix field, a "pax" record before the file, or GNU
 * tar's long-name entry. Throws when the file is not a gzipped tar.
 * @param {string} file
 * @returns {Map<string, Buffer>}
 */
function readPacked(file) {
  const tar = gunzipSync(readFileSync(file), { maxOutputLength: 2 * 1024 * 1024 * 1024 })
  /** @type {Map<string, Buffer>} */
  const files = new Map()
  /** @type {string | null} */
  let longName = null
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512)
    // The archive ends with empty blocks.
    if (header.every((byte) => byte === 0)) break
    const field = (/** @type {number} */ from, /** @type {number} */ length) => {
      const end = header.indexOf(0, from)
      return header.toString('utf8', from, end === -1 || end > from + length ? from + length : end)
    }
    const size = parseInt(field(124, 12).trim() || '0', 8)
    if (!Number.isInteger(size) || size < 0 || at + 512 + size > tar.length) throw new Error('not a tar file')
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const body = tar.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0+$/, '')
    } else if (type === 'x') {
      // Records of "<length> <key>=<value>\n", the length counting the whole record.
      for (let pos = 0; pos < body.length; ) {
        const space = body.indexOf(0x20, pos)
        const length = space === -1 ? NaN : Number(body.toString('latin1', pos, space))
        if (!Number.isInteger(length) || length <= 0) break
        const record = body.toString('utf8', space + 1, pos + length - 1)
        if (record.startsWith('path=')) longName = record.slice(5)
        pos += length
      }
    } else if (type !== 'g') {
      // The prefix field belongs to the "ustar" format only; older GNU headers keep times there.
      const prefix = header.toString('latin1', 257, 263) === 'ustar\0' ? field(345, 155) : ''
      const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
      longName = null
      if (type === '0' || type === '7') files.set(name.replace(/^\.\//, ''), body)
    }
  }
  return files
}

// ---------------------------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------------------------

/**
 * Reads the command line. Unknown options stop the run: a typo should not create a folder.
 * @param {string[]} args
 */
function readCreateArgs(args) {
  const options = {
    folder: /** @type {string | undefined} */ (undefined),
    db: /** @type {string | undefined} */ (undefined),
    packages: /** @type {string | undefined} */ (undefined),
    install: true,
    git: true,
    yes: false,
    help: false,
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const value = () => {
      const next = args[++i]
      return next === undefined || next.startsWith('-') ? stop(`${arg} needs a value.`) : next
    }
    if (arg === '--db') options.db = value()
    else if (arg === '--packages') options.packages = value()
    else if (arg === '--no-install') options.install = false
    else if (arg === '--no-git') options.git = false
    else if (arg === '-y' || arg === '--yes') options.yes = true
    else if (arg === '-h' || arg === '--help') options.help = true
    else if (arg.startsWith('-')) stop(`Unknown option ${arg}. Try --help.`)
    else if (options.folder === undefined) options.folder = arg
    else stop(`Only one folder can be given (got "${options.folder}" and "${arg}").`)
  }
  return options
}

/** A valid npm package name made from a folder's name. @param {string} folderName */
function packageNameFrom(folderName) {
  const name = folderName
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 214)
  return name || 'pet-adopt-site'
}

/** The release this package's template holds, and its manifest. Stops when the template is missing. */
function bundled() {
  if (!existsSync(path.join(TEMPLATE, 'package.json')) || !existsSync(path.join(TEMPLATE, MANIFEST))) {
    stop(`The site template is missing from this copy of create-pet-adopt (${TEMPLATE}).\nIn the project's own repository, build it first: pnpm --filter create-pet-adopt build:template`)
  }
  const manifest = readJson(path.join(TEMPLATE, MANIFEST))
  if (!isObject(manifest) || typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version) || !isObject(manifest.files) || !isObject(manifest.package)) {
    stop(`This copy of create-pet-adopt has a template without a usable ${MANIFEST}.`)
  }
  return /** @type {{ version: string, package: Record<string, any>, files: Record<string, string> }} */ (manifest)
}

/**
 * The name in a packed npm package, from its package/package.json, or null when the file is not one.
 * @param {string} file
 * @returns {string | null}
 */
function packedName(file) {
  try {
    const manifest = readPacked(file).get('package/package.json')
    const name = manifest ? JSON.parse(manifest.toString('utf8')).name : null
    return typeof name === 'string' ? name : null
  } catch {
    // Not a packed package: the caller says so.
    return null
  }
}

/**
 * Makes the site take packages from packed files: one pnpm override each, under the `overrides:`
 * the site's pnpm-workspace.yaml already has. Returns the lines it could not add.
 * @param {string} workspaceFile @param {{ name: string, file: string }[]} packed
 */
function addOverrides(workspaceFile, packed) {
  const text = existsSync(workspaceFile) ? readFileSync(workspaceFile, 'utf8') : ''
  const lines = packed.map(({ name, file }) => `  ${JSON.stringify(name)}: ${JSON.stringify(`file:${file.split(path.sep).join('/')}`)}`)
  if (!/^overrides:[ \t]*$/m.test(text)) return lines
  const block = ['  # Testing: these packages come from packed files on this machine, not from npm.', ...lines].join('\n')
  writeFileSync(workspaceFile, text.replace(/^overrides:[ \t]*$/m, (heading) => `${heading}\n${block}`))
  return []
}

/** The nearest folder that exists, from a path upward. @param {string} target */
function nearestExisting(target) {
  let dir = target
  while (!existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir)
  return dir
}

/** @param {string[]} args */
async function create(args) {
  // 1. Everything that can be checked before a question is asked or a file is written.
  const options = readCreateArgs(args)
  if (options.help) {
    console.log(HELP)
    return
  }
  const manifest = bundled()
  const release = manifest.version

  /** @type {{ name: string, file: string }[]} */
  const packed = []
  if (options.packages !== undefined) {
    const dir = path.resolve(process.cwd(), options.packages)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) stop(`--packages: ${dir} is not a folder.`)
    for (const entry of readdirSync(dir).sort()) {
      if (!entry.endsWith('.tgz')) continue
      const file = path.join(dir, entry)
      const name = packedName(file)
      if (name === null) stop(`--packages: ${file} is not a packed npm package (make them with "pnpm pack").`)
      // Only the project's own packages; a later file of the same package wins.
      if (!name.startsWith('@pet-adopt/')) continue
      const earlier = packed.findIndex((one) => one.name === name)
      if (earlier >= 0) packed.splice(earlier, 1)
      packed.push({ name, file })
    }
    if (packed.length === 0) stop(`--packages: ${dir} has no packed @pet-adopt packages (.tgz files made with "pnpm pack").`)
  }

  // Questions are only asked at a real terminal; otherwise (CI, a pipe) the defaults are used.
  const interactive = !options.yes && Boolean(process.stdin.isTTY && process.stdout.isTTY)
  const prompt = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null
  /** @param {string} question @param {string} fallback */
  const ask = async (question, fallback) => (prompt ? (await prompt.question(`${question} (${fallback}) `)).trim() || fallback : fallback)
  const folder = options.folder ?? (await ask('Folder for the new site?', 'pet-adopt'))
  const db = options.db ?? (await ask('Database for local development: sqlite or postgres?', 'sqlite'))
  prompt?.close()

  if (!DATABASES.some((name) => name === db)) stop(`The database must be sqlite or postgres, not "${db}".`)
  const target = path.resolve(process.cwd(), folder)
  if (existsSync(target)) {
    if (!statSync(target).isDirectory()) stop(`${target} already exists and is not a folder. Choose another name.`)
    if (readdirSync(target).length > 0) stop(`${target} already exists and is not empty. Choose another folder.`)
  }

  /** @type {string[]} */
  const notes = []

  // 2. Can this folder have a repository of its own?
  /** @type {'yes' | 'off' | 'no-git' | 'inside'} */
  let repository = 'yes'
  if (!options.git) repository = 'off'
  else if (!run('git', ['--version']).ok) repository = 'no-git'
  else if (run('git', ['-C', nearestExisting(target), 'rev-parse', '--is-inside-work-tree']).out === 'true') repository = 'inside'

  console.log(`\nStarting a Pet Adopt site in ${target}`)
  console.log(`Version: ${release}`)

  // 3. The files. Two of them travel under other names (npm leaves the real ones out of packages).
  mkdirSync(target, { recursive: true })
  cpSync(TEMPLATE, target, { recursive: true })
  for (const [real, packedAs] of Object.entries(TEMPLATE_NAMES)) {
    if (existsSync(path.join(target, packedAs))) renameSync(path.join(target, packedAs), path.join(target, real))
  }
  const packageFile = path.join(target, 'package.json')
  const sitePackage = readJson(packageFile)
  sitePackage.name = packageNameFrom(path.basename(target))
  writeFileSync(packageFile, json(sitePackage))

  // 4. .env, by the site's own script (a new secret, the local storage keys). Node runs it as it is.
  const envFile = path.join(target, '.env')
  const wrote = run(process.execPath, [path.join('scripts', 'setup-env.ts')], { cwd: target })
  const envWritten = wrote.ok && existsSync(envFile)
  if (!envWritten) notes.push(`.env was not written (${lastLine(wrote.err) || 'the setup script failed'}). Copy .env.example to .env and follow its comments.`)
  if (db === 'postgres') {
    const text = envWritten ? readFileSync(envFile, 'utf8') : ''
    if (/^DATABASE_URL=.*$/m.test(text)) writeFileSync(envFile, text.replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${POSTGRES_URL}`))
    else notes.push(`Set DATABASE_URL=${POSTGRES_URL} in .env.`)
  }

  // 5. Testing: the project's packages from packed files.
  if (packed.length) {
    const missed = addOverrides(path.join(target, 'pnpm-workspace.yaml'), packed)
    if (missed.length) notes.push(`pnpm-workspace.yaml has no "overrides:" to add to. Add under one:\n${missed.map((line) => `    ${line}`).join('\n')}`)
    console.log('\nTesting mode (--packages): this site takes these packages from files on this machine, not from npm:')
    for (const { name, file } of packed) console.log(`  ${name}  <-  ${file}`)
    console.log('Such a site cannot be installed on another machine. Do not use it for a real site.')
  }

  // 6. The packages. With the template's lockfile a site installs exactly what was tested; packed
  // files are not in that lockfile, so then pnpm may change it (it keeps every other version).
  const lockfile = path.join(target, 'pnpm-lock.yaml')
  const hadLockfile = existsSync(lockfile)
  let installed = false
  if (options.install && run('pnpm', ['--version']).ok) {
    const flag = hadLockfile && packed.length === 0 ? '--frozen-lockfile' : '--no-frozen-lockfile'
    console.log(`\nInstalling packages (pnpm install ${flag})...`)
    installed = run('pnpm', ['install', flag], { cwd: target, show: true }).ok
    if (!installed) notes.push('pnpm install failed. Run it again in the new folder.')
  } else if (options.install) {
    notes.push('pnpm was not found. Install it (https://pnpm.io/installation), then run "pnpm install" in the new folder.')
  }
  if (!existsSync(lockfile)) notes.push('There is no pnpm-lock.yaml yet. After your first "pnpm install", commit it.')

  // 7. The repository, last, so the lockfile is in the commit. It is the site's own: one commit,
  // no remote, nothing of the project's history.
  const message = `Initialise Pet Adopt ${release}`
  let committed = false
  if (repository === 'off') {
    notes.push('No git repository was started (--no-git). "pnpm pet-adopt:update" needs one: git init && git add --all && git commit -m "Start the site".')
  } else if (repository === 'no-git') {
    notes.push('git was not found, so no repository was started. "pnpm pet-adopt:update" needs one. Later, in the new folder: git init && git add --all && git commit -m "Start the site".')
  } else if (repository === 'inside') {
    notes.push("The new folder is inside another git repository, so no repository was started and nothing was committed. The files are untracked files of that repository; the site's own .gitignore keeps .env, node_modules and data/ out of it.")
  } else {
    // --initial-branch needs git 2.28; older ones get the branch name set afterwards.
    const started = run('git', ['init', '--quiet', '--initial-branch=main'], { cwd: target }).ok || (run('git', ['init', '--quiet'], { cwd: target }).ok && run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: target }).ok)
    if (!started) {
      repository = 'no-git'
      notes.push('git init failed, so no repository was started. Later, in the new folder: git init && git add --all && git commit -m "Start the site".')
    } else {
      // Exactly the template's files, by name and forced: whatever the machine's own ignore rules
      // say, every one of them is added, and nothing else can be (.env, node_modules, data).
      const names = [...new Set([...Object.keys(manifest.files), MANIFEST, 'pnpm-lock.yaml'])].filter((file) => existsSync(path.join(target, file)))
      let added = run('git', ['--literal-pathspecs', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { cwd: target, input: names.join('\0') })
      if (!added.ok) {
        // git older than 2.26 cannot read the list from its input.
        for (let i = 0; i < names.length; i += 100) {
          added = run('git', ['--literal-pathspecs', 'add', '-f', '--', ...names.slice(i, i + 100)], { cwd: target })
          if (!added.ok) break
        }
      }
      if (!added.ok) {
        notes.push(`git add failed (${lastLine(added.err) || 'no message'}), so the first commit was not made. In the new folder: git add --all && git commit -m "${message}".`)
      } else {
        // Without a name and email git would make an identity up from the machine's account;
        // user.useConfigOnly makes it refuse instead. Hooks and commit signing are the user's own
        // settings and are respected.
        const commit = run('git', ['-c', 'user.useConfigOnly=true', 'commit', '--quiet', '-m', message], { cwd: target })
        committed = commit.ok
        if (!committed && /no (email|name) was given|tell me who you are|empty ident/i.test(commit.err)) {
          notes.push(`The first commit was not made: git has no name and email set. The files are staged. Set them, then commit, in the new folder:\n      git config --global user.name "Your Name"\n      git config --global user.email "you@example.com"\n      git commit -m "${message}"`)
        } else if (!committed) {
          notes.push(`The first commit was not made (${lastLine(commit.err) || lastLine(commit.out) || 'git commit failed'}). The files are staged. In the new folder: git commit -m "${message}"`)
        }
      }
      if (committed) {
        // Checked before saying it worked.
        const count = run('git', ['rev-list', '--count', 'HEAD'], { cwd: target }).out
        if (count !== '1') notes.push(`The repository has ${count || 'an unknown number of'} commits, not one. Look at "git log".`)
        const leaked = run('git', ['ls-files', '--', '.env', 'node_modules', 'data', '.next'], { cwd: target }).out
        if (leaked) notes.push(`These must not be in the repository, and are in the first commit:\n${leaked.split('\n').map((line) => `      ${line}`).join('\n')}`)
        const left = run('git', ['status', '--porcelain'], { cwd: target }).out
        if (left) notes.push(`These files are not part of the first commit (they were not expected, so they were left for you to look at):\n${left.split('\n').map((line) => `      ${line}`).join('\n')}`)
      }
    }
  }

  const shownFolder = path.relative(process.cwd(), target) || '.'
  const services = db === 'postgres' ? 'garage mailpit postgres' : 'garage mailpit'
  const steps = [
    `cd ${/^[\w./-]+$/.test(shownFolder) ? shownFolder : `'${shownFolder.replaceAll("'", "'\\''")}'`}`,
    ...(installed ? [] : ['pnpm install']),
    `docker compose up -d ${services}   # upload storage, a test inbox${db === 'postgres' ? ', the database' : ''}`,
    ...(db === 'postgres' ? ['pnpm migrate'] : []),
    'pnpm dev',
  ]
  console.log(`\nDone. Next:\n\n${steps.map((step) => `  ${step}`).join('\n')}`)
  console.log('\nThen open http://localhost:3000 and follow the setup link the server prints in its log.')
  if (notes.length) console.log(`\nTo do by hand:\n${notes.map((note) => `  - ${note}`).join('\n')}`)
  const pushing = 'git remote add origin <its address> && git push -u origin main'
  console.log(`
Your own repository:   ${repository === 'yes' ? (committed ? pushing : `commit the files, then ${pushing}`) : repository === 'inside' ? 'the files are part of the repository this folder is in' : `git init, commit the files, then ${pushing}`}
Add a plugin:          ${ADD_A_PLUGIN}
                       (always with the SDK, so the two are on the same release), then list it
                       in pet-adopt.config.ts. The file's comment shows how.
Update the site later: pnpm pet-adopt:update
Going live:            ${DOCS_URL}/developers/deployment
What changes later:    ${PROJECT_URL}/blob/main/CHANGELOG.md
                       (this site starts on Pet Adopt ${release})
`)
}

// ---------------------------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------------------------

/** Never merged as files: the site's own. */
const OWN = new Set(['pet-adopt.config.ts', 'pet-adopt.blocks.ts'])
/** Template files with a rule of their own. */
const SPECIAL = new Set(['package.json', 'pnpm-lock.yaml', MANIFEST])
/** The parts of package.json the template owns, merged key by key. */
const PACKAGE_GROUPS = ['scripts', 'dependencies', 'devDependencies', 'engines']
const PACKAGE_VALUES = ['packageManager', 'type']

/** @param {string[]} args */
function readUpdateArgs(args) {
  const options = { dryRun: false, install: true, help: false, base: /** @type {string | undefined} */ (undefined) }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--no-install') options.install = false
    else if (arg === '-h' || arg === '--help') options.help = true
    else if (arg === '--base') {
      const next = args[++i]
      if (next === undefined || next.startsWith('-')) stop('--base needs a value: a create-pet-adopt package (.tgz) or its folder.')
      options.base = next
    } else if (arg === '--to') stop('There is no --to. To update to one release: pnpm dlx create-pet-adopt@X.Y.Z update')
    else stop(`Unknown option ${arg}. Try update --help.`)
  }
  return options
}

/**
 * Where the files of the site's current release are read from, when a merge needs them.
 * @param {string | undefined} given The --base option. @param {string} version @param {string} work A temporary folder.
 * @returns {{ read: (file: string) => Buffer | null, from: string }}
 */
function openBase(given, version, work) {
  const hint = `Nothing was changed. Give the files yourself with --base <a create-pet-adopt-${version}.tgz, or its unpacked folder>.`
  /** @param {string} file A packed create-pet-adopt. @param {string} from */
  const fromPacked = (file, from) => {
    /** @type {Map<string, Buffer>} */
    let files
    try {
      files = readPacked(file)
    } catch {
      return stop(`${file} is not a packed npm package (.tgz). ${hint}`)
    }
    if (!files.has(`package/template/${MANIFEST}`)) stop(`${file} is not a create-pet-adopt package with a site template in it. ${hint}`)
    return { read: (/** @type {string} */ name) => files.get(`package/template/${templateName(name)}`) ?? null, from }
  }
  /** @param {{ read: (file: string) => Buffer | null, from: string }} base */
  const checked = (base) => {
    const manifest = base.read(MANIFEST)
    /** @type {unknown} */
    let found
    try {
      found = manifest ? JSON.parse(manifest.toString('utf8')).version : undefined
    } catch {
      found = undefined
    }
    if (found !== version) stop(`${base.from} holds the files of Pet Adopt ${found ?? '(unknown)'}, and this site is on ${version}. ${hint}`)
    return base
  }

  if (given !== undefined) {
    const full = path.resolve(process.cwd(), given)
    if (!existsSync(full)) stop(`--base: ${full} does not exist. Nothing was changed.`)
    if (!statSync(full).isDirectory()) return checked(fromPacked(full, full))
    // A folder: the unpacked package (with template/ in it), or a template itself.
    const root = [path.join(full, 'template'), full, path.join(full, 'package', 'template')].find((dir) => existsSync(path.join(dir, MANIFEST)))
    if (!root) stop(`--base: ${full} holds no site template (no ${MANIFEST} in it or in its template folder). Nothing was changed.`)
    return checked({
      read: (file) => {
        const found = [path.join(root, templateName(file)), path.join(root, file)].find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
        return found ? readFileSync(found) : null
      },
      from: full,
    })
  }

  // npm ships with Node, and (unlike pnpm) can pack a package straight from the registry.
  console.log(`Fetching the files of Pet Adopt ${version} to merge with (npm pack create-pet-adopt@${version})...`)
  const fetched = run('npm', ['pack', `create-pet-adopt@${version}`], { cwd: work })
  const tarball = fetched.ok ? readdirSync(work).find((name) => name.endsWith('.tgz')) : undefined
  if (!tarball) {
    const said = fetched.err.split('\n').filter((line) => line.trim() && !/complete log of this run/i.test(line))
    const why = said.some((line) => /\b404\b/.test(line)) ? `npm has no create-pet-adopt@${version}` : said[0] || 'npm pack failed'
    stop(`Could not download create-pet-adopt@${version} from npm (${why}).\n${hint}`)
  }
  return checked(fromPacked(path.join(work, tarball), `create-pet-adopt@${version}`))
}

/**
 * Why a template path cannot be read or written in a site, or null: a symbolic link at the path or
 * above it, or a file where one of its folders should be.
 * @param {string} site @param {string} file
 */
function blockedBy(site, file) {
  const parts = file.split('/')
  let at = site
  for (let i = 0; i < parts.length; i++) {
    at = path.join(at, parts[i])
    const stat = lstatSync(at, { throwIfNoEntry: false })
    if (!stat) return null
    const shown = parts.slice(0, i + 1).join('/')
    if (stat.isSymbolicLink()) return `${shown} is a symbolic link in your site`
    if (i < parts.length - 1 && !stat.isDirectory()) return `${shown} is a file in your site and a folder in Pet Adopt`
  }
  return null
}

/** @param {string[]} args */
async function update(args) {
  const options = readUpdateArgs(args)
  if (options.help) {
    console.log(UPDATE_HELP)
    return
  }
  const to = bundled()
  const site = process.cwd()
  /** @param {string[]} gitArgs */
  const git = (gitArgs) => run('git', gitArgs, { cwd: site })

  // Refusals, all before anything is written.
  if (!existsSync(path.join(site, 'package.json'))) stop(`${site} has no package.json. Run this in the folder of a Pet Adopt site.`)
  if (!run('git', ['--version']).ok) stop('git was not found. The update merges files with git and leaves the changes for you to review, so it needs it.')
  if (git(['rev-parse', '--is-inside-work-tree']).out !== 'true') {
    stop('This folder is not a git repository. The update changes many files and leaves them for you to review, so it needs one:\n\n  git init && git add --all && git commit -m "Before updating Pet Adopt"')
  }
  const dirty = git(['status', '--porcelain', '--', '.'])
  if (!dirty.ok) stop(`git status failed: ${lastLine(dirty.err)}`)
  if (dirty.out) {
    // Not trimmed: a line's first column is part of what git says about the file.
    const lines = dirty.raw.split('\n').filter(Boolean)
    stop(`There are uncommitted changes (files that are not tracked count too). Commit or stash them first, so the update is the only thing in the working tree:\n\n${lines.slice(0, 10).map((line) => `  ${line}`).join('\n')}${lines.length > 10 ? `\n  ... and ${lines.length - 10} more` : ''}`)
  }
  /** @type {any} */
  let sitePackage
  try {
    sitePackage = readJson(path.join(site, 'package.json'))
  } catch {
    sitePackage = null
  }
  if (!isObject(sitePackage)) stop('package.json is not JSON. Fix it first.')
  const recorded = isObject(sitePackage.petAdopt) ? sitePackage.petAdopt.version : undefined
  const howToRecord = (/** @type {string} */ version) =>
    `To set it: take ${MANIFEST} from the release this site is on (npm pack create-pet-adopt@${version}, then package/template/${MANIFEST} inside the .tgz), put it at ${MANIFEST}, set "petAdopt": { "version": "${version}" } in package.json, and commit both.`
  if (!existsSync(path.join(site, MANIFEST))) {
    stop(`${MANIFEST} is missing: this site does not record which release of Pet Adopt its files came from, so an update cannot tell your changes from the project's.\n${howToRecord(typeof recorded === 'string' ? recorded : 'X.Y.Z')}`)
  }
  /** @type {any} */
  let from
  try {
    from = readJson(path.join(site, MANIFEST))
  } catch {
    from = null
  }
  if (!isObject(from) || typeof from.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(from.version) || !isObject(from.files) || !isObject(from.package)) {
    stop(`${MANIFEST} is not a release's list of files. Restore it from git (git log -- ${MANIFEST}).`)
  }
  // A path from a manifest is joined to the site's folder: it must stay inside it.
  for (const file of [...Object.keys(from.files), ...Object.keys(to.files)]) {
    if (path.isAbsolute(file) || file.includes('\\') || file.split('/').some((part) => part === '' || part === '.' || part === '..' || part === '.git')) {
      stop(`${MANIFEST} lists "${file}", which is not a path inside a site. Restore it from git (git log -- ${MANIFEST}).`)
    }
  }
  if (recorded !== from.version) {
    stop(`package.json says this site is on Pet Adopt ${recorded ?? '(nothing: it has no petAdopt.version)'}, and ${MANIFEST} is the list of files of ${from.version}. They must agree.\nIf the files are from ${from.version}: set "petAdopt": { "version": "${from.version}" } in package.json and commit. Otherwise restore ${MANIFEST} from git (git log -- ${MANIFEST}).`)
  }
  if (from.version === to.version) {
    console.log(`Already on Pet Adopt ${to.version}.`)
    return
  }
  if (compareVersions(to.version, from.version) < 0) {
    stop(`This site is on Pet Adopt ${from.version}, and this create-pet-adopt holds ${to.version}, which is older. For the newest: pnpm dlx create-pet-adopt@latest update`)
  }

  const report = {
    replaced: /** @type {string[]} */ ([]),
    merged: /** @type {string[]} */ ([]),
    added: /** @type {string[]} */ ([]),
    deleted: /** @type {string[]} */ ([]),
    packageJson: /** @type {string[]} */ ([]),
    conflicts: /** @type {string[]} */ ([]),
    attention: /** @type {string[]} */ ([]),
    untouched: 0,
  }

  // The plan: what each file needs, from the three hashes alone.
  /** @typedef {'add' | 'replace' | 'delete' | 'merge' | 'beside'} Action */
  /** @type {{ file: string, action: Action, data?: Buffer }[]} */
  const plan = []
  for (const file of [...new Set([...Object.keys(from.files), ...Object.keys(to.files)])].sort()) {
    if (SPECIAL.has(file)) continue
    const before = from.files[file]
    const next = to.files[file]
    if (OWN.has(file)) {
      if (before !== next) report.attention.push(`${file} is yours and was not touched. The template's own copy changed in this release: see the release notes for what it says now.`)
      else report.untouched++
      continue
    }
    const full = path.join(site, file)
    // Nothing is read or written through a symbolic link (it may lead outside the site), and a
    // file cannot be put under a path where the site has a file instead of a folder.
    const blocked = blockedBy(site, file)
    if (blocked) {
      if (before !== next) report.attention.push(`${file}: ${blocked}. Not touched: bring it in line with the release yourself if you want it.`)
      continue
    }
    const there = existsSync(full)
    if (there && !statSync(full).isFile()) {
      if (before !== next) report.attention.push(`${file} is a folder in your site and a file in Pet Adopt. Not touched: bring it in line with the release yourself if you want it.`)
      continue
    }
    const ours = there ? hashOf(readFileSync(full)) : undefined
    // The template did not change it (a file you deleted stays deleted), or you already have its text.
    if (before === next || ours === next) {
      report.untouched++
      continue
    }
    if (git(['check-ignore', '-q', '--', file]).status === 0) {
      report.attention.push(`${file} is git-ignored in your site and was not touched. Later updates will not offer it again: copy it from the release yourself if you want it.`)
      continue
    }
    if (before === undefined) {
      if (ours === undefined) plan.push({ file, action: 'add' })
      else {
        plan.push({ file, action: 'beside' })
        report.conflicts.push(`${file}: Pet Adopt now ships this file and you have your own. Yours was kept; the new one is ${file}.pet-adopt-new.`)
      }
    } else if (next === undefined) {
      if (ours === undefined) report.untouched++
      else if (ours === before) plan.push({ file, action: 'delete' })
      else report.attention.push(`${file} was removed from Pet Adopt. You changed it, so it was kept.`)
    } else if (ours === undefined) {
      report.attention.push(`${file} changed in Pet Adopt. You deleted it, so it stays deleted.`)
    } else if (ours === before) {
      plan.push({ file, action: 'replace' })
    } else if (isBinary(readFileSync(full)) || isBinary(readFileSync(path.join(TEMPLATE, templateName(file))))) {
      plan.push({ file, action: 'beside' })
      report.conflicts.push(`${file}: changed by you and by Pet Adopt, and it is not text. Yours was kept; the new one is ${file}.pet-adopt-new.`)
    } else {
      plan.push({ file, action: 'merge' })
    }
  }

  // The merges, worked out before anything is written: they need the files of the site's current
  // release, and when those cannot be had, or are not what the site records, nothing changes.
  const work = mkdtempSync(path.join(os.tmpdir(), 'pet-adopt-update-'))
  // On exit too: a refusal below ends the process, and a `finally` does not run then.
  process.on('exit', () => rmSync(work, { recursive: true, force: true }))
  {
    const merges = plan.filter((entry) => entry.action === 'merge')
    if (merges.length) {
      const base = openBase(options.base, from.version, work)
      const baseFile = path.join(work, 'base')
      for (const entry of merges) {
        const { file } = entry
        const bytes = base.read(file)
        if (!bytes) stop(`${file} is not among the files of Pet Adopt ${from.version} in ${base.from}. Nothing was changed.`)
        if (hashOf(bytes) !== from.files[file]) stop(`${file} in ${base.from} is not the file this site was made from (its hash differs from the one in ${MANIFEST}). Nothing was changed.`)
        if (isBinary(bytes)) {
          entry.action = 'beside'
          report.conflicts.push(`${file}: changed by you and by Pet Adopt, and it is not text. Yours was kept; the new one is ${file}.pet-adopt-new.`)
          continue
        }
        writeFileSync(baseFile, bytes)
        // A checkout that turned line ends into CRLF (Git for Windows does by default) would differ
        // from the release on every line: merge an LF copy, and give the result its CRLF back.
        const oursText = readFileSync(path.join(site, file), 'utf8')
        const crlf = oursText.includes('\r\n') && !bytes.includes('\r\n')
        let oursFile = path.join(site, file)
        if (crlf) {
          oursFile = path.join(work, 'ours')
          writeFileSync(oursFile, oursText.replaceAll('\r\n', '\n'))
        }
        const result = spawnSync('git', ['merge-file', '-p', '-L', 'your site', '-L', `Pet Adopt ${from.version}`, '-L', `Pet Adopt ${to.version}`, oursFile, baseFile, path.join(TEMPLATE, templateName(file))], { cwd: site, maxBuffer: BIG })
        // 0: merged; 1 to 127: that many conflicts, marked in the text; anything else: git failed.
        if (result.status === null || result.status < 0 || result.status > 127) stop(`git merge-file failed on ${file}: ${lastLine(String(result.stderr ?? '')) || 'no message'}. Nothing was changed.`)
        entry.data = crlf ? Buffer.from(String(result.stdout).replaceAll('\n', '\r\n')) : result.stdout
        if (result.status === 0) report.merged.push(file)
        else report.conflicts.push(`${file}: ${result.status} conflict${result.status === 1 ? '' : 's'}, marked with <<<<<<< your site ... >>>>>>> Pet Adopt ${to.version} in the file.`)
      }
    }
  }

  // package.json, key by key: three-way, with the groups the two manifests record.
  const nextPackage = { ...sitePackage }
  /** Keys both sides changed differently: the site's stays. @type {{ where: string, key: string, line: string }[]} */
  const disagreements = []
  /**
   * @param {Record<string, any>} base @param {Record<string, any>} ours @param {Record<string, any>} theirs @param {string} where
   */
  const mergeKeys = (base, ours, theirs, where) => {
    const out = { ...ours }
    for (const key of new Set([...Object.keys(base), ...Object.keys(theirs)])) {
      const [b, o, t] = [base[key], ours[key], theirs[key]].map((value) => (value === undefined ? undefined : JSON.stringify(value)))
      // The template did not change it, or both sides agree.
      if (t === b || o === t) continue
      const label = where ? `${where}.${key}` : key
      if (o === b) {
        if (t === undefined) delete out[key]
        else out[key] = theirs[key]
        report.packageJson.push(`${label}: ${b ?? '(none)'} -> ${t ?? '(removed)'}`)
      } else {
        disagreements.push({ where, key, line: `package.json ${label}: yours is ${o ?? '(removed)'}, Pet Adopt went from ${b ?? '(none)'} to ${t ?? '(removed)'}. Yours was kept.` })
      }
    }
    return out
  }
  /** @param {unknown} value @returns {Record<string, any>} */
  const group = (value) => (isObject(value) ? value : {})
  for (const key of PACKAGE_GROUPS) {
    const value = mergeKeys(group(from.package[key]), group(sitePackage[key]), group(to.package[key]), key)
    if (Object.keys(value).length || key in sitePackage) nextPackage[key] = key === 'dependencies' || key === 'devDependencies' ? sorted(value) : value
  }
  for (const key of PACKAGE_VALUES) {
    const value = mergeKeys({ [key]: from.package[key] }, { [key]: sitePackage[key] }, { [key]: to.package[key] }, '')
    if (key in value && value[key] !== undefined) nextPackage[key] = value[key]
    else delete nextPackage[key]
  }
  // The project's plugins are released with the SDK, on one version: the SDK and every installed
  // @pet-adopt/plugin-* move to the new release together.
  const sdkRange = group(to.package.dependencies)[SDK]
  const sdkVersion = typeof sdkRange === 'string' ? sdkRange.replace(/^[\^~]/, '') : ''
  if (/^\d+\.\d+\.\d+$/.test(sdkVersion)) {
    for (const name of ['dependencies', 'devDependencies']) {
      for (const [dependency, range] of Object.entries(group(nextPackage[name]))) {
        if (!dependency.startsWith('@pet-adopt/plugin-') || range === sdkRange) continue
        const at = disagreements.findIndex((one) => one.where === name && one.key === dependency)
        if (typeof range !== 'string' || !/^[\^~]?\d+\.\d+\.\d+$/.test(range)) {
          if (at === -1) report.attention.push(`package.json ${name}.${dependency} is "${range}", not a version from npm: left as it is. It should be on the same release as ${SDK} (${sdkRange}).`)
          continue
        }
        if (compareVersions(range.replace(/^[\^~]/, ''), sdkVersion) >= 0) continue
        nextPackage[name][dependency] = sdkRange
        if (at !== -1) disagreements.splice(at, 1)
        report.packageJson.push(`${name}.${dependency}: "${range}" -> "${sdkRange}" (released together with the SDK)`)
      }
    }
  }
  report.attention.push(...disagreements.map((one) => one.line))
  nextPackage.petAdopt = { ...group(sitePackage.petAdopt), version: to.version }

  // The lockfile is never merged. An untouched one, when the dependencies end up exactly the
  // template's, is replaced by the template's; any other is left for pnpm install to bring up to date.
  const sameGroups = ['dependencies', 'devDependencies'].every((name) => JSON.stringify(sorted(group(nextPackage[name]))) === JSON.stringify(sorted(group(to.package[name]))))
  const lockfile = path.join(site, 'pnpm-lock.yaml')
  const bundledLockfile = path.join(TEMPLATE, templateName('pnpm-lock.yaml'))
  const takeLockfile =
    sameGroups && existsSync(bundledLockfile) && existsSync(lockfile) && from.files['pnpm-lock.yaml'] !== undefined && hashOf(readFileSync(lockfile)) === from.files['pnpm-lock.yaml'] && to.files['pnpm-lock.yaml'] !== from.files['pnpm-lock.yaml']

  // Now the writing. Nothing above changed a file.
  let migrations = false
  if (!options.dryRun) {
   /** @type {string[]} */
   const done = []
   try {
    for (const { file, action, data } of plan) {
      const full = path.join(site, file)
      const theirs = path.join(TEMPLATE, templateName(file))
      if (action === 'delete') {
        rmSync(full)
        // Folders the deletion emptied go too (git does not track them).
        for (let dir = path.dirname(full); dir !== site && dir.startsWith(site) && readdirSync(dir).length === 0; dir = path.dirname(dir)) rmdirSync(dir)
      } else if (action === 'merge') {
        if (data) writeFileSync(full, data)
      } else {
        // A replaced or added file takes the template's mode with its bytes.
        mkdirSync(path.dirname(full), { recursive: true })
        copyFileSync(theirs, action === 'beside' ? `${full}.pet-adopt-new` : full)
      }
      done.push(file)
    }
    // Last, so a site is only recorded as on the new release when every file made it.
    writeFileSync(path.join(site, 'package.json'), json(nextPackage))
    if (takeLockfile) copyFileSync(bundledLockfile, lockfile)
    mkdirSync(path.dirname(path.join(site, MANIFEST)), { recursive: true })
    copyFileSync(path.join(TEMPLATE, MANIFEST), path.join(site, MANIFEST))
   } catch (error) {
    stop(
      `The update stopped part of the way: ${error instanceof Error ? error.message : String(error)}\n` +
        `${done.length} of ${plan.length} files were changed, and the site is still recorded as on Pet Adopt ${from.version}.\n` +
        'To go back to where you were: git reset --hard && git clean -fd   (the tree was clean before, so this only undoes the update)\n' +
        'Then fix what stopped it and run the update again.',
      3,
    )
   }
  }
  for (const { file, action } of plan) {
    if (action === 'add') report.added.push(file)
    else if (action === 'replace') report.replaced.push(file)
    else if (action === 'delete') report.deleted.push(file)
    if ((action === 'add' || action === 'replace') && file.startsWith('drizzle/')) migrations = true
  }
  report.packageJson.push(`petAdopt.version: "${from.version}" -> "${to.version}"`)
  if (takeLockfile) report.packageJson.push("pnpm-lock.yaml: replaced by this release's (yours was unchanged, and the dependencies are the release's own)")

  // The packages.
  /** @type {string[]} */
  const after = []
  if (options.dryRun) {
    // Nothing to install.
  } else if (!options.install) {
    after.push('Run "pnpm install" (--no-install was given).')
  } else if (!run('pnpm', ['--version']).ok) {
    after.push('pnpm was not found. Run "pnpm install" once it is there.')
  } else {
    console.log('Installing packages (pnpm install --no-frozen-lockfile)...')
    // --no-frozen-lockfile: package.json may have changed, and CI=true makes frozen the default.
    if (!run('pnpm', ['install', '--no-frozen-lockfile'], { cwd: site, show: true }).ok) {
      after.push(`pnpm install failed.${report.conflicts.length ? ' Resolve the conflicts first, then' : ''} Run it again.`)
      process.exitCode = 3
    }
  }

  const would = options.dryRun
  console.log(`\n${would ? 'Would update' : 'Updated'} this site from Pet Adopt ${from.version} to ${to.version}.${would ? ' Nothing was written (--dry-run).' : ''}`)
  /** @type {[string, string[]][]} */
  const sections = [
    [would ? 'Would replace (you had not changed them)' : 'Replaced (you had not changed them)', report.replaced],
    [would ? 'Would merge with your changes' : 'Merged with your changes', report.merged],
    [would ? 'Would add' : 'Added', report.added],
    [would ? 'Would delete' : 'Deleted', report.deleted],
    ['package.json', report.packageJson],
    [would ? 'CONFLICTS you would have to resolve by hand' : 'CONFLICTS to resolve by hand', report.conflicts],
    ['Needs a look', report.attention],
    ['Still to do', after],
  ]
  for (const [title, lines] of sections) {
    if (lines.length) console.log(`\n${title}:\n${lines.map((line) => `  ${line}`).join('\n')}`)
  }
  console.log(`\n${report.untouched} other file${report.untouched === 1 ? '' : 's'} of Pet Adopt needed nothing.`)
  if (migrations) {
    console.log('\nThis update brings database migrations. A local SQLite file applies them when the server starts. On PostgreSQL or a hosted libSQL database, `pnpm build` applies them, or run `pnpm migrate` before the new code serves requests.')
  }
  console.log(`\nWhat changed in Pet Adopt: ${PROJECT_URL}/blob/main/CHANGELOG.md`)
  if (!would) console.log('Nothing was committed. Review with `git status` and `git diff`, then commit.')
  // 2 for a conflict, written or (in a dry run) only foreseen, so a script can ask before updating.
  // A failed install keeps its 3.
  if (report.conflicts.length && !process.exitCode) process.exitCode = 2
}

// A folder that is really called "update" can be given as ./update.
const argv = process.argv.slice(2)
{
  // 22.18 is the first Node that runs the site's TypeScript scripts as they are; 23 is not supported.
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18) || major === 23) stop(`Pet Adopt needs Node.js 22 (22.18 or newer) or 24. This is ${process.versions.node}.`)
}
if (argv[0] === 'update') await update(argv.slice(1))
else await create(argv)
