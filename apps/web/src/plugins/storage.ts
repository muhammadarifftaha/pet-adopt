// Plugins' own tables at runtime: are they set up, set them up, and open them.
//
//   pnpm migrate           applies every plugin's pending migrations (after the site's own).
//   a local SQLite file    also applies them when the app opens the database, like the site's own.
//   PostgreSQL, Turso      never on their own: until `pnpm migrate` runs, the server warns at start and
//                          the plugin's admin screens show a notice in place of the screen.
//
// Server-only. The registry is imported lazily (it imports the plugins). Loading this module
// registers the storage provider that a plugin's `storage.open()` (from @pet-adopt/plugin-sdk) goes
// through; instrumentation.ts and registry.ts load it, so it is in place before any plugin code runs.
import { getDatabase, type Database, type Db } from '@/db/client'
import { applyPluginMigrations, pluginMigrationStates } from '@/db/plugin-migrations'
import { describeError, UserError } from '@/server/result'

import { provideStorage, type PluginStorage } from '@pet-adopt/plugin-sdk'

export type PluginStorageStatus = {
  plugin: string
  title: string
  ready: boolean
  /** Migrations that have not run yet. */
  pending: string[]
  /** What the owner should do, in one or two sentences; null when ready. */
  problem: string | null
}

const registry = () => import('./registry')

// Next compiles pages, route handlers and server actions apart, each with its own copy of this
// module, while one of them opened the database (and so ran the migrations). What that copy learnt
// is kept on globalThis, so every copy gives the same answer: an admin screen drawn by another copy
// says why setting up failed, not only "run pnpm migrate". Text only, never an error object.
type StorageState = {
  /** The last error per plugin from applying its migrations on start (local SQLite file), as `describeError` text, so the status can say why. */
  applyErrors: Map<string, string>
  cache: { at: number; statuses: PluginStorageStatus[] } | undefined
}
const STORAGE_STATE = Symbol.for('pet-adopt.plugin-storage-state')
const sharedState = globalThis as unknown as Record<symbol, StorageState | undefined>
const state = (sharedState[STORAGE_STATE] ??= { applyErrors: new Map<string, string>(), cache: undefined })
const applyErrors = state.applyErrors

/**
 * Applies pending plugin migrations. `pnpm migrate` passes `throwOnError` so a failure stops it with
 * the reason; on a local SQLite file's automatic run a failing plugin is logged and left not ready, and the rest
 * of the site keeps working.
 */
export async function migratePlugins(
  database: Database,
  opts: { throwOnError?: boolean } = {},
): Promise<Array<{ plugin: string; ran: string[] }>> {
  const sets = (await registry()).getPluginMigrationSets()
  const results: Array<{ plugin: string; ran: string[] }> = []
  for (const set of sets) {
    try {
      results.push({ plugin: set.plugin, ran: await applyPluginMigrations(database, set) })
      applyErrors.delete(set.plugin)
    } catch (error) {
      if (opts.throwOnError) throw error
      // describeError: a failed query must not print its bound values.
      applyErrors.set(set.plugin, describeError(error))
      console.error(`Plugin "${set.plugin}": could not set up its tables: ${describeError(error)}`)
    }
  }
  state.cache = undefined
  return results
}

/** Not-ready answers are re-checked this often, so the notice clears soon after `pnpm migrate`. */
const RECHECK_MS = 5_000

/** Every plugin that has tables, and whether they are set up. Cached: ready stays ready. */
export async function getPluginStorageStatus(): Promise<PluginStorageStatus[]> {
  const { cache } = state
  if (cache && (cache.statuses.every((s) => s.ready) || Date.now() - cache.at < RECHECK_MS)) return cache.statuses
  const sets = (await registry()).getPluginMigrationSets()
  if (!sets.length) return (state.cache = { at: Date.now(), statuses: [] }).statuses

  const database = await getDatabase()
  const states = await pluginMigrationStates(database, sets)
  const statuses = sets.map((set, i): PluginStorageStatus => {
    const migrations = states[i]
    let failed = applyErrors.get(set.plugin)
    // The reason holds only while something is still waiting. With nothing waiting (and nothing
    // changed), another process set the tables up since: `pnpm migrate` beside this server, after
    // its own try on opening the file failed. Forget the reason, or the plugin would stay off in
    // every copy until a restart.
    if (failed && !migrations.changed.length && !migrations.pending.length) {
      applyErrors.delete(set.plugin)
      failed = undefined
    }
    let problem: string | null = null
    if (migrations.changed.length) {
      problem = `Its migration ${migrations.changed.join(', ')} was changed after it ran, so it will not run again. Reinstall the plugin version that matches this database, or ask its author.`
    } else if (failed) {
      problem = `Setting up its tables failed: ${failed}`
    } else if (migrations.pending.length) {
      const n = migrations.pending.length
      problem = `Its tables are not set up yet: run \`pnpm migrate\` (${n} migration${n === 1 ? '' : 's'} waiting: ${migrations.pending.join(', ')}).`
    }
    return { plugin: set.plugin, title: set.title, ready: problem === null, pending: migrations.pending, problem }
  })
  state.cache = { at: Date.now(), statuses }
  return statuses
}

/**
 * Drops the cached answer, for every copy of this module (a ready plugin is otherwise never checked
 * again). For tests, scripts and the demo's reset. Why a setup failed is kept: it belongs to the
 * migration run, and the next run (a new database is migrated when it opens) replaces it; the
 * status drops it by itself once nothing is waiting any more.
 */
export function forgetPluginStorageStatus() {
  state.cache = undefined
}

export async function getPluginStorageStatusFor(plugin: string): Promise<PluginStorageStatus | null> {
  return (await getPluginStorageStatus()).find((s) => s.plugin === plugin) ?? null
}

/** Called on server start: one warning per plugin whose tables are not ready. Never throws. */
export async function warnAboutPluginStorage(): Promise<void> {
  try {
    for (const status of await getPluginStorageStatus()) {
      if (!status.ready) console.warn(`Plugin "${status.plugin}" is installed but not ready. ${status.problem}`)
    }
  } catch (error) {
    console.warn(`Could not check plugin tables: ${describeError(error)}`)
  }
}

const PLUGIN_NOT_READY = Symbol.for('pet-adopt.plugin-not-ready')

/** A plugin's tables were used before they were set up. Its message is safe to show to an owner. */
export class PluginNotReadyError extends UserError {
  constructor(title: string) {
    super(`${title} is not set up yet. An admin needs to run \`pnpm migrate\`.`)
    Object.defineProperty(this, PLUGIN_NOT_READY, { value: true })
  }
}

/** Use this, not `instanceof`: the error may have been thrown by another copy of this module (see `StorageState`). */
export function isPluginNotReadyError(error: unknown): error is PluginNotReadyError {
  if (error instanceof PluginNotReadyError) return true
  return error instanceof Error && (error as unknown as Record<symbol, unknown>)[PLUGIN_NOT_READY] === true
}

export type PluginDatabase<Tables> = {
  dialect: Database['dialect']
  db: Db
  /** The plugin's tables for this database, typed as the SQLite ones (like the site's own `t`). */
  t: Tables
  withTransaction: Database['withTransaction']
}

/**
 * Opens a plugin's tables. Throws PluginNotReadyError until its migrations have run, so a plugin
 * never queries a table that is not there. Write the plugin's queries once against `t` (typed as the
 * SQLite tables); on PostgreSQL `t` holds the Postgres twins, as for the site's own repositories.
 */
export async function getPluginDatabase<Tables extends Record<string, unknown>>(
  plugin: string,
  tables: { sqlite: Tables; pg: PluginStorage['tables']['pg'] },
): Promise<PluginDatabase<Tables>> {
  const status = await getPluginStorageStatusFor(plugin)
  if (!status) throw new Error(`Plugin "${plugin}" is not registered or declares no storage.`)
  if (!status.ready) throw new PluginNotReadyError(status.title)
  const database = await getDatabase()
  return {
    dialect: database.dialect,
    db: database.db,
    t: database.dialect === 'pg' ? (tables.pg as unknown as Tables) : tables.sqlite,
    withTransaction: database.withTransaction,
  }
}

// A plugin opens its tables with `storage.open()` from its `definePluginStorage` handle. Find the
// registered plugin that owns that handle (the same object it passed as `storage`) and open them.
provideStorage(async (storage) => {
  const { getPluginByStorage } = await registry()
  const plugin = getPluginByStorage(storage)
  if (!plugin) throw new Error('This plugin storage does not belong to any plugin registered in pet-adopt.config.ts.')
  return getPluginDatabase(plugin, storage.tables)
})
