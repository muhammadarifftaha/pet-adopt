// Every instruction to add a plugin from npm installs the SDK in the same command, so the two are
// always on the same release:
//
//   pnpm add @pet-adopt/plugin-form-builder@latest @pet-adopt/plugin-sdk@latest
//
// This fails on a line that adds a plugin (or a <package> placeholder, or <name> on a line about
// plugins) without the SDK.
//
//   node .github/scripts/check-plugin-installs.cjs            every tracked text file of the repository
//   node .github/scripts/check-plugin-installs.cjs <folder>   every text file under a folder (a built
//                                                             template, or a created site)
//
// Not checked: a line with `@workspace:` (the repository's own workspace plugins, which share its
// SDK), CHANGELOG.md (history), and this file. A packed file (`pnpm add ./plugin.tgz`) names no
// package, so it does not match. Plain Node, no dependencies.
// Prints one summary line, or one ::error:: line per problem and exits 1.
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ADDS_A_PLUGIN = /\b(pnpm|npm|yarn|bun)\b.*\badd\b.*(@pet-adopt\/plugin-(?!sdk\b)[a-z0-9-]+|<(package|plugin)[^>]*>)/
// `<name>` is also how the docs write "any dependency", so it counts only on a line about plugins.
const ADDS_A_NAMED_PLUGIN = /\b(pnpm|npm|yarn|bun)\b.*\badd\b.*<name[^>]*>/
// `--filter <package>` says where to add, not what.
const FILTER = /--filter[ =](<[^>]*>|\S+)/g
const TEXT_FILE = /\.(md|mdx|ts|tsx|js|mjs|cjs|yml|yaml)$/
// In a folder: what an installed or built site holds that is not its own text.
const SKIPPED_FOLDERS = new Set(['node_modules', '.git', '.next', 'data', 'dist'])

/** @param {string} line */
const lineFails = (line) => {
  if (line.includes('@workspace:') || line.includes('@pet-adopt/plugin-sdk@')) return false
  const what = line.replace(FILTER, '')
  return ADDS_A_PLUGIN.test(what) || (/plugin/i.test(line) && ADDS_A_NAMED_PLUGIN.test(what))
}

const folder = process.argv[2]
/** @type {{ root: string, files: string[] }} */
let found
if (folder) {
  const root = path.resolve(folder)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    console.error(`::error::check-plugin-installs: ${folder} is not a folder.`)
    process.exit(2)
  }
  /** @type {string[]} */
  const files = []
  /** @param {string} inside */
  const walk = (inside) => {
    for (const entry of fs.readdirSync(path.join(root, inside), { withFileTypes: true })) {
      const relative = inside ? `${inside}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name)) walk(relative)
      } else if (entry.isFile()) files.push(relative)
    }
  }
  walk('')
  found = { root, files }
} else {
  const root = path.resolve(__dirname, '..', '..')
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (listed.status !== 0) {
    console.error(`::error::check-plugin-installs: git ls-files failed: ${(listed.stderr ?? '').trim() || 'is git installed?'}`)
    process.exit(2)
  }
  const self = path.relative(root, __filename).split(path.sep).join('/')
  found = { root, files: listed.stdout.split('\0').filter((file) => file && file !== 'CHANGELOG.md' && file !== self) }
}

let checked = 0
/** @type {string[]} */
const problems = []
for (const file of found.files) {
  if (!TEXT_FILE.test(file)) continue
  const full = path.join(found.root, file)
  // A file deleted in the working tree is still listed until the deletion is committed.
  if (!fs.existsSync(full)) continue
  checked++
  fs.readFileSync(full, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (lineFails(line)) problems.push(`${file}:${index + 1}: ${line.trim().slice(0, 160)}`)
    })
}

if (problems.length) {
  for (const problem of problems) console.error(`::error::${problem}`)
  console.error(
    `\n${problems.length} instruction${problems.length === 1 ? '' : 's'} to add a plugin without the SDK. ` +
      'Write: pnpm add <package>@latest @pet-adopt/plugin-sdk@latest',
  )
  process.exit(1)
}
console.log(`check-plugin-installs: ${checked} files, every instruction to add a plugin installs the SDK with it.`)
