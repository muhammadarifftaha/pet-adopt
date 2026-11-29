/**
 * Writes the generated files core reads at runtime (see inlined-files.ts):
 *   pnpm generate:inlined         writes src/db/migrations.ts and src/server/sample-pet-picture.ts
 *   pnpm check:inlined            exits 1 when one of them is out of date (writes nothing)
 *
 * `pnpm db:generate` runs it after drizzle-kit, so a new migration is inlined in the same step. Commit
 * the generated files with the SQL they come from.
 */
import fs from 'node:fs'
import path from 'node:path'

import { APP_DIR, inlinedFiles, staleInlinedFiles } from './inlined-files'

try {
  if (process.argv.includes('--check')) {
    const stale = staleInlinedFiles()
    if (stale.length) {
      console.error(`Out of date: ${stale.join(', ')}. Run \`pnpm --filter @pet-adopt/core generate:inlined\` and commit the result.`)
      process.exit(1)
    }
    console.log('The inlined migrations and sample picture are up to date.')
  } else {
    for (const { file, source } of inlinedFiles()) {
      const full = path.join(APP_DIR, file)
      const changed = !fs.existsSync(full) || fs.readFileSync(full, 'utf8') !== source
      if (changed) fs.writeFileSync(full, source)
      console.log(`${changed ? 'Wrote' : 'Unchanged:'} ${file}`)
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
