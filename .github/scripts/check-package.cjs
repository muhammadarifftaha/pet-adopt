// Checks one packed npm package before it can be published. Used by ci.yml (every pull request) and
// publish-packages.yml (every publish), so the two can never check different things.
//
//   node .github/scripts/check-package.cjs <source folder> <unpacked folder> <expected name>
//
// <unpacked folder> is the tarball extracted (the folder holding its package.json, usually
// <somewhere>/package). Checks: no .env file or node_modules folder in it; the packed package.json
// has the expected name, is not private, has a version and no `workspace:` range; every address in
// "exports" is a compiled file in dist/ inside the package; and a source file that starts with
// 'use client' or 'use server' still starts with it once compiled (without the line, Next treats a
// client component as a server one, and a server action as plain code).
//
// create-pet-adopt is not a library: it has no dist and no exports. For it, the last three checks
// are replaced by checks of the command and of the site template it carries (see checkCreate).
// Prints one summary line, or one ::error:: line per problem and exits 1.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const CREATE = 'create-pet-adopt'
const SDK = '@pet-adopt/plugin-sdk'

const [sourceRoot, packedRoot, expectedName] = process.argv.slice(2)
if (!sourceRoot || !packedRoot || !expectedName) {
  console.error('Usage: node check-package.cjs <source folder> <unpacked folder> <expected name>')
  process.exit(2)
}
const problems = []

// Files that must never be published.
const packedFiles = []
const listPacked = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const relative = path.relative(packedRoot, full)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') problems.push(`the tarball holds a node_modules folder: ${relative}`)
      else listPacked(full)
    } else {
      packedFiles.push(relative)
      if (entry.name === '.env' || /^\.env\..*local$/.test(entry.name)) problems.push(`the tarball holds an environment file: ${relative}`)
    }
  }
}
listPacked(packedRoot)

const manifestText = fs.readFileSync(path.join(packedRoot, 'package.json'), 'utf8')
const manifest = JSON.parse(manifestText)
if (manifest.name !== expectedName) problems.push(`the packed package is named ${manifest.name}, expected ${expectedName}`)
if (manifest.private) problems.push('the packed package.json says "private": npm would refuse it')
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(manifest.version ?? '')) problems.push(`not a version: ${manifest.version}`)
if (manifestText.includes('workspace:')) problems.push('the packed package.json still has a workspace: range')

/**
 * create-pet-adopt: the command, and the template of a new site. A published version can never be
 * taken back, and every site made from it starts with these files.
 */
function checkCreate() {
  const inPackage = (file) => path.join(packedRoot, file)
  const has = (file) => fs.existsSync(inPackage(file))
  const version = manifest.version

  // The command.
  const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin && manifest.bin[CREATE]
  if (bin !== './index.js' && bin !== 'index.js') problems.push(`"bin" should point ${CREATE} at ./index.js, not ${JSON.stringify(manifest.bin)}`)
  if (!has('index.js')) problems.push('index.js is not in the tarball')
  else if (!fs.readFileSync(inPackage('index.js'), 'utf8').startsWith('#!/usr/bin/env node\n')) problems.push('index.js does not start with #!/usr/bin/env node')
  if (manifest.dependencies && Object.keys(manifest.dependencies).length) problems.push(`it has dependencies (${Object.keys(manifest.dependencies).join(', ')}); the command runs on Node alone`)
  if (manifest.type !== 'module') problems.push('package.json is not "type": "module", which index.js needs')

  // Files a site never holds.
  for (const file of ['template/turbo.json', 'template/CLAUDE.md', 'template/AGENTS.md', 'template/.env', 'template/.gitignore', 'template/pnpm-lock.yaml']) {
    if (has(file)) problems.push(`the tarball holds ${file}`)
  }
  for (const file of packedFiles) {
    const name = path.basename(file)
    if (name === 'CLAUDE.md' || name === 'AGENTS.md' || name === 'turbo.json') problems.push(`the tarball holds ${file}`)
  }

  // The site's package.json.
  if (!has('template/package.json')) {
    problems.push('template/package.json is not in the tarball (was the template built?)')
    return 'no template'
  }
  const siteText = fs.readFileSync(inPackage('template/package.json'), 'utf8')
  const site = JSON.parse(siteText)
  if (/"workspace:/.test(siteText)) problems.push('template/package.json has a workspace: range')
  if (!site.petAdopt || site.petAdopt.version !== version) problems.push(`template/package.json: petAdopt.version is ${site.petAdopt && site.petAdopt.version}, not ${version}`)
  if (site.private !== true) problems.push('template/package.json: a site is private')
  for (const group of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const name of Object.keys(site[group] || {})) {
      if (name.startsWith('@pet-adopt/plugin-') && name !== SDK) problems.push(`template/package.json depends on ${name}; a new site has no plugins`)
      if (name === 'turbo') problems.push('template/package.json depends on turbo')
    }
  }
  if (!site.dependencies || site.dependencies[SDK] !== `^${version}`) problems.push(`template/package.json: ${SDK} is ${JSON.stringify(site.dependencies && site.dependencies[SDK])}, not "^${version}"`)
  if (!site.scripts || site.scripts['pet-adopt:update'] !== `pnpm dlx ${CREATE}@latest update`) problems.push('template/package.json has no pet-adopt:update script that runs this package')

  // .gitignore travels as _gitignore (npm leaves the real name out of a package).
  if (!has('template/_gitignore')) problems.push('template/_gitignore is not in the tarball')
  else {
    const ignored = fs.readFileSync(inPackage('template/_gitignore'), 'utf8').split('\n').map((line) => line.trim())
    for (const needed of ['.env', 'node_modules']) {
      if (!ignored.includes(needed)) problems.push(`template/_gitignore does not ignore ${needed}`)
    }
  }

  // The manifest: the release, and a hash of every file under the name it has in a site. Text is
  // hashed with CRLF as LF; a file with a NUL byte in its first 8000 bytes is hashed as it is.
  const realName = (file) => (file === '_gitignore' ? '.gitignore' : file === '_pnpm-lock.yaml' ? 'pnpm-lock.yaml' : file)
  const hashOf = (bytes) => crypto.createHash('sha256').update(bytes.subarray(0, 8000).includes(0) ? bytes : bytes.toString('utf8').replaceAll('\r\n', '\n')).digest('hex')
  const MANIFEST = '.pet-adopt/template.json'
  let listed = 0
  if (!has(`template/${MANIFEST}`)) problems.push(`template/${MANIFEST} is not in the tarball`)
  else {
    const record = JSON.parse(fs.readFileSync(inPackage(`template/${MANIFEST}`), 'utf8'))
    if (record.version !== version) problems.push(`template/${MANIFEST} is for ${record.version}, not ${version}`)
    const files = record.files && typeof record.files === 'object' ? record.files : {}
    const inTemplate = new Map()
    for (const file of packedFiles) {
      const relative = file.split(path.sep).join('/')
      if (!relative.startsWith('template/')) continue
      const inside = relative.slice('template/'.length)
      if (inside !== MANIFEST) inTemplate.set(realName(inside), file)
    }
    for (const [name, file] of inTemplate) {
      if (!(name in files)) problems.push(`template/${MANIFEST} does not list ${name}`)
      else if (files[name] !== hashOf(fs.readFileSync(inPackage(file)))) problems.push(`template/${MANIFEST} has the wrong hash for ${name}`)
    }
    for (const name of Object.keys(files)) {
      if (!inTemplate.has(name)) problems.push(`template/${MANIFEST} lists ${name}, which is not in the tarball`)
    }
    listed = Object.keys(files).length
    for (const group of ['scripts', 'dependencies', 'devDependencies']) {
      if (JSON.stringify(record.package && record.package[group]) !== JSON.stringify(site[group])) problems.push(`template/${MANIFEST}: package.${group} is not template/package.json's`)
    }
  }

  // The lockfile, so a site installs what was tested. It must name the SDK of this release as the
  // registry does, never a file on the machine that packed it.
  if (!has('template/_pnpm-lock.yaml')) problems.push('template/_pnpm-lock.yaml is not in the tarball: pack with PET_ADOPT_PACKAGES=<folder holding the packed SDK>')
  else {
    const lock = fs.readFileSync(inPackage('template/_pnpm-lock.yaml'), 'utf8')
    if (!lock.includes(`'${SDK}@${version}':`)) problems.push(`template/_pnpm-lock.yaml does not name ${SDK}@${version}`)
    if (/[\s@']file:/.test(lock)) problems.push('template/_pnpm-lock.yaml points at a local file')
    if (!lock.includes('specifier: link:./ui')) problems.push('template/_pnpm-lock.yaml does not link ./ui')
  }
  return `the command starts with a shebang and has no dependencies; the template is for ${version}, lists ${listed} files with correct hashes, and its lockfile names ${SDK}@${version}`
}

if (expectedName === CREATE) {
  const summary = checkCreate()
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::${expectedName}: ${problem}`)
    process.exit(1)
  }
  console.log(`${expectedName}@${manifest.version}: ${packedFiles.length} files; ${summary}.`)
  process.exit(0)
}

if (!fs.existsSync(path.join(packedRoot, 'dist'))) problems.push('the tarball has no dist folder')

// Every address in "exports" is a compiled file inside the package.
const targets = []
const collect = (value) => {
  if (typeof value === 'string') targets.push(value)
  else if (value && typeof value === 'object') Object.values(value).forEach(collect)
}
collect(manifest.exports)
if (targets.length === 0) problems.push('package.json has no exports')
for (const target of targets) {
  if (!target.startsWith('./dist/')) problems.push(`exports points outside dist: ${target}`)
  else if (!fs.existsSync(path.join(packedRoot, target))) problems.push(`exports names a file that is not in the tarball: ${target}`)
}

// The directive a file opens with, comments and blank lines aside.
const directiveOf = (file) => {
  let text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '')
  for (;;) {
    const before = text
    text = text.replace(/^\s+/, '').replace(/^\/\/[^\n]*\n?/, '').replace(/^\/\*[\s\S]*?\*\//, '')
    if (text === before) break
  }
  const match = /^(['"])(use client|use server)\1/.exec(text)
  return match ? match[2] : null
}

const SKIP = new Set(['node_modules', 'dist', 'drizzle'])
const sources = []
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) sources.push(full)
  }
}
walk(sourceRoot)

let marked = 0
for (const source of sources) {
  const directive = directiveOf(source)
  if (!directive) continue
  marked += 1
  const relative = path.relative(sourceRoot, source).replace(/\.tsx?$/, '.js')
  // dist/src/x.js when the build keeps the folder, dist/x.js when it compiles from src.
  const candidates = [path.join(packedRoot, 'dist', relative)]
  if (relative.startsWith(`src${path.sep}`)) candidates.push(path.join(packedRoot, 'dist', relative.slice(4)))
  const compiled = candidates.find((file) => fs.existsSync(file))
  if (!compiled) problems.push(`${relative}: starts with '${directive}' in the source, but its compiled file is not in the tarball`)
  else if (directiveOf(compiled) !== directive) problems.push(`${path.relative(packedRoot, compiled)}: lost its '${directive}' line`)
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`::error::${expectedName}: ${problem}`)
  process.exit(1)
}
console.log(
  `${expectedName}@${manifest.version}: ${packedFiles.length} files; ${targets.length} export addresses are in dist; ${marked} of ${sources.length} source files carry 'use client' or 'use server' and kept it.`,
)
