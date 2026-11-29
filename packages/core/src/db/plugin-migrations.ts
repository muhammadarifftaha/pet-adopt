// Plugins' own migrations, through the one runner (./migrate.ts): recorded in `schema_migrations`
// with the plugin's name as the owner, so a plugin added to a site that is already running gets its
// tables on the next `pnpm migrate` (or the next start, on SQLite) without touching the site's
// schema. The site's own migrations run first and create that table.
//
// Knows nothing about the plugin registry: callers pass the plugins in (src/plugins/storage.ts).
import type { PluginMigration } from '@pet-adopt/plugin-sdk'

import type { Database } from './client'
import { appliedMigrations, applyMigrations, CORE_OWNER, MigrationError, migrationState, MIGRATIONS_TABLE } from './migrate'

export { migrationChecksum, splitStatements, STATEMENT_BREAK } from './migrate'
/** Errors from a plugin's migrations (the runner's own class; the old name is kept for callers). */
export { MigrationError as PluginMigrationError } from './migrate'

export type PluginMigrationSet = { plugin: string; migrations: readonly PluginMigration[] }

export type PluginMigrationState = {
  plugin: string
  applied: string[]
  /** Not run yet, in the order they will run. */
  pending: string[]
  /** Ran, but the plugin now ships different SQL for it. Never re-run: someone must look. */
  changed: string[]
  /** Recorded as run, but the plugin no longer ships it. Harmless, reported for the record. */
  unknown: string[]
}

/** The site's own migrations are recorded as "core": a plugin by that name would mix with them. */
function assertPluginName(plugin: string) {
  if (plugin === CORE_OWNER) throw new MigrationError(`A plugin cannot be named "${CORE_OWNER}": that name is the site's own in ${MIGRATIONS_TABLE}. Rename the plugin.`)
}

export async function pluginMigrationStates(database: Database, sets: PluginMigrationSet[]): Promise<PluginMigrationState[]> {
  if (!sets.length) return []
  sets.forEach((set) => assertPluginName(set.plugin))
  const records = await appliedMigrations(database)
  return sets.map((set) => {
    const { owner, ...state } = migrationState(set.plugin, set.migrations, database.dialect, records)
    return { plugin: owner, ...state }
  })
}

/**
 * Runs a plugin's pending migrations in order, each in its own transaction with its record, so a
 * failure leaves it exactly as it was before that migration. Two servers starting at once cannot
 * both run one. Returns the ids it ran.
 */
export async function applyPluginMigrations(database: Database, set: PluginMigrationSet): Promise<string[]> {
  assertPluginName(set.plugin)
  return applyMigrations(database, set.plugin, set.migrations)
}
