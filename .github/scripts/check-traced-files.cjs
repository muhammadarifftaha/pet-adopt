// Checks, after `next build`, that every route's file trace lists the files the server reads from
// disk at run time: the SQLite migrations (each .sql file and the journal) and the sample pets'
// picture. A host that packs each route with only its traced files (the demo on Vercel) leaves out
// anything else, and the demo then cannot make its database. `next start` in CI has the whole
// folder on disk, so only this check notices when `outputFileTracingIncludes` in
// apps/web/next.config.ts stops matching.
//
//   node .github/scripts/check-traced-files.cjs [app folder, default apps/web]
//
// Prints one summary line, or one ::error:: line per problem and exits 1.
const fs = require('node:fs')
const path = require('node:path')

const appRoot = path.resolve(process.argv[2] ?? 'apps/web')
const tracesRoot = path.join(appRoot, '.next', 'server', 'app')
const migrations = path.join(appRoot, 'drizzle', 'sqlite')

const needed = [
  ...fs
    .readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .map((name) => path.join(migrations, name)),
  path.join(migrations, 'meta', '_journal.json'),
  path.join(appRoot, 'assets', 'sample-pet.png'),
]

const traces = []
const collect = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collect(full)
    else if (entry.name.endsWith('.nft.json')) traces.push(full)
  }
}
if (fs.existsSync(tracesRoot)) collect(tracesRoot)

const problems = []
if (traces.length === 0) problems.push(`no route traces under ${path.relative(process.cwd(), tracesRoot)}: build the site first`)
for (const trace of traces) {
  // A trace names its files relative to its own folder.
  const listed = new Set(JSON.parse(fs.readFileSync(trace, 'utf8')).files.map((file) => path.resolve(path.dirname(trace), file)))
  const missing = needed.filter((file) => !listed.has(file))
  if (missing.length > 0) {
    const names = missing.slice(0, 3).map((file) => path.relative(appRoot, file))
    const more = missing.length > names.length ? ` and ${missing.length - names.length} more` : ''
    problems.push(`${path.relative(tracesRoot, trace)} does not list ${names.join(', ')}${more}`)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.log(`::error::${problem}`)
  console.log('See outputFileTracingIncludes in apps/web/next.config.ts.')
  process.exit(1)
}
console.log(`PASS  ${traces.length} route traces list the ${needed.length - 2} SQLite migrations, their journal and the sample picture`)
