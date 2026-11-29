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
// Prints one summary line, or one ::error:: line per problem and exits 1.
const fs = require('node:fs')
const path = require('node:path')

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
