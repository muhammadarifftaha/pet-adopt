/**
 * Fails when the SQLite and Postgres schemas disagree about tables or columns.
 *   pnpm check:schemas
 *
 * The repositories are written once and run on both databases, so the two schema files must stay
 * twins: same tables, same column names, same nullability. (Column *types* differ on purpose.)
 * Plugins' own tables get the same check when the plugin registry loads.
 *
 * It also fails when the site's migrations are not in the order of their dates. Drizzle keeps only
 * the date of the newest migration a database has run and runs whatever is dated after it, so a
 * migration dated before one that already ran is skipped without a word. That happens when two
 * branches each add a migration and the one made first is merged second.
 *
 * Not caught: the same merge resolved by slotting the older migration in before the newer one and
 * renumbering. The journal is then in order, yet every database that ran the newer one still skips
 * the older. A migration always goes last, with a date after every one already on `main`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { compareTables, sqliteShapes } from '../src/db/compare-tables'
import * as pg from '../src/db/schema/pg'
import * as sqlite from '../src/db/schema/sqlite'

const problems = compareTables(sqlite, pg)
if (problems.length) {
  console.error(`The schemas have drifted:\n - ${problems.join('\n - ')}`)
  process.exit(1)
}

type Journal = { entries: { idx: number; when: number; tag: string }[] }
// Drizzle's migrator reads only the dates; the numbers are drizzle-kit's, which names the next
// migration and its snapshot after them.
const misnumbered: string[] = []
const outOfOrder: string[] = []
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
for (const dialect of ['sqlite', 'pg']) {
  const file = path.join(appDir, 'drizzle', dialect, 'meta', '_journal.json')
  const shown = path.relative(process.cwd(), file)
  const { entries } = JSON.parse(readFileSync(file, 'utf8')) as Journal
  entries.forEach((entry, i) => {
    if (entry.idx !== i) misnumbered.push(`${shown}: ${entry.tag} is entry ${i} but numbered ${entry.idx}`)
    const before = entries[i - 1]
    if (before && entry.when <= before.when) outOfOrder.push(`${shown}: ${entry.tag} is dated ${new Date(entry.when).toISOString()}, not after ${before.tag} (${new Date(before.when).toISOString()})`)
  })
}
if (misnumbered.length) console.error(`The journal's numbering is broken (each entry's idx must be its place in the list):\n - ${misnumbered.join('\n - ')}`)
if (outOfOrder.length) {
  console.error(
    `The migrations are out of order, so a database that already ran the later one would skip the earlier:\n - ${outOfOrder.join('\n - ')}\n` +
      'Make the newer migration again on top of the current ones: for sqlite and pg, delete its .sql file, its meta/<number>_snapshot.json and its entry in meta/_journal.json, run pnpm db:generate, and put back any hand edits to the SQL.\n' +
      'Only for a migration that has not been released: never re-date one a database may have run.',
  )
}
if (misnumbered.length || outOfOrder.length) process.exit(1)

console.log(`Schemas match (${sqliteShapes(sqlite).size} tables).`)
