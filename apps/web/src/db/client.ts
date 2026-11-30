// The one place that knows which database is in use.
//
// DATABASE_URL picks the dialect:
//   postgres://...      -> PostgreSQL
//   file:./pet-adopt.db -> SQLite in a local file (zero setup). The default is data/pet-adopt.db at
//                          the repo root (DEFAULT_SQLITE_URL).
//   libsql://...        -> SQLite hosted by a libSQL server such as Turso (optional; token in
//                          DATABASE_AUTH_TOKEN). https:// and http:// (a local `turso dev`) work too.
// Both SQLite kinds go through @libsql/client, so they share one schema, one set of migrations and
// the same queries.
//
// Drizzle's SQLite and Postgres tables are different TypeScript types, so the repositories are
// written once against the SQLite-typed objects and this file hands them the right ones at runtime.
// Both query builders share the same API (select / insert / update / delete / where / returning),
// and `scripts/check-schemas.ts` plus the dual-database test run guard against the two drifting.
//
// Demo mode (PET_ADOPT_DEMO=1, src/lib/demo.ts) ignores DATABASE_URL: each server instance keeps a
// throwaway SQLite file in the system's temporary folder, filled with the sample content
// (src/server/demo-site.ts) and made again every DEMO_RESET_MINUTES. See "Demo mode" below.
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { sql } from 'drizzle-orm'
import type { Client, InStatement, Transaction } from '@libsql/client'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'

import { demoProblem, demoResetMinutes, isDemo } from '@/lib/demo'
import { logError } from '@/server/result'

import * as pgSchema from './schema/pg'
import * as sqliteSchema from './schema/sqlite'

export type Dialect = 'sqlite' | 'pg'
export type Schema = typeof sqliteSchema
/** The type every repository is written against (see the note above). */
export type Db = LibSQLDatabase<Schema>

export type TransactionOptions = {
  /**
   * Serialises transactions that use the same name, across processes (PostgreSQL advisory lock).
   * Use it when a rule spans several rows, like "never remove the last admin": without it two
   * transactions can each see the other's row, both pass the check, and both commit. SQLite
   * transactions already run one at a time (see openSqlite), so it ignores this.
   */
  lock?: string
}

export type Database = {
  dialect: Dialect
  /**
   * True for a local SQLite file: its migrations (the site's and plugins') run when it is opened.
   * PostgreSQL and hosted libSQL are shared by every server instance, so they need `pnpm migrate`.
   */
  migratesOnOpen: boolean
  db: Db
  /** The tables for this dialect. */
  t: Schema
  /**
   * Runs `fn` atomically. Everything inside should use the `tx` it is given. A transaction started
   * inside another one joins it.
   *
   * SQLite note: transactions run one at a time per process, and on a local file every other
   * statement waits while one is open. Keep transaction bodies short and free of slow awaits (file
   * or network work belongs outside).
   */
  withTransaction<T>(fn: (tx: Db) => Promise<T>, options?: TransactionOptions): Promise<T>
  close(): Promise<void>
}

// Read at runtime from the project folder, so keep Turbopack from tracing the whole project for it.
const MIGRATIONS_ROOT = path.resolve(/* turbopackIgnore: true */ process.cwd(), 'drizzle')
export const migrationsFolder = (dialect: Dialect) => path.join(MIGRATIONS_ROOT, dialect)

/**
 * Local data lives in data/ at the monorepo root (git-ignored), not inside the app: relative to the
 * app's folder (apps/web), which is the working directory for `next` and the scripts.
 */
export const DEFAULT_SQLITE_URL = 'file:../../data/pet-adopt.db'

export function resolveDatabaseUrl(): { dialect: Dialect; url: string } {
  // The demo never reads DATABASE_URL: it refuses to run while one is set, and otherwise uses this
  // instance's throwaway copy (a fresh file per process and per reset).
  if (isDemo()) return { dialect: 'sqlite', url: `file:${demoFile()}` }
  const url = process.env.DATABASE_URL || DEFAULT_SQLITE_URL
  if (/^postgres(ql)?:\/\//.test(url)) return { dialect: 'pg', url }
  if (/^(file:|sqlite:)/.test(url) || isRemoteSqlite(url) || !url.includes('://')) return { dialect: 'sqlite', url }
  throw new Error(`Unsupported DATABASE_URL "${url.split('@').pop()}". Use postgres://..., file:./path.db or libsql://...`)
}

/** A libSQL server (Turso, or `turso dev` locally) rather than a file. */
export const isRemoteSqlite = (url: string) => /^(libsql|https?|wss?):\/\//.test(url)

const isBuildPhase = () => process.env.NEXT_PHASE === 'phase-production-build'

/** How long a statement waits for another process's write lock, or for this process's open transaction (ms). */
const BUSY_TIMEOUT_MS = 5000

/**
 * A shared/exclusive gate for one local SQLite file. Plain statements share it; a transaction takes
 * it alone. Why: libSQL's local driver is synchronous. If a statement from another request needed
 * the write lock while a transaction held it, it would busy-wait inside native code, blocking the
 * event loop, so the transaction could never reach its COMMIT. Waiting here is asynchronous instead.
 * A waiting transaction goes before new statements, so a steady stream of reads cannot starve it.
 */
class Gate {
  private shared = 0
  private exclusive = false
  private exclusiveWaiting = 0
  private waiters: Array<() => void> = []

  constructor(private readonly timeoutMs: number) {}

  /**
   * Waits for a wake-up, but never past `deadline`. Without a limit, code inside a transaction that
   * awaits a promise another request started (a shared cache, say) would wait for that request,
   * which waits for the transaction: forever. Giving up turns that into an error, as SQLite's own
   * busy timeout does.
   */
  private wait(deadline: number) {
    return new Promise<void>((resolve, reject) => {
      // performance.now(), never Date.now(): this gate runs for every query, also while Next
      // prerenders a page, and a clock read there is a build error under Cache Components.
      const ms = deadline - performance.now()
      if (ms <= 0) return reject(busyError(this.timeoutMs))
      const wake = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== wake)
        reject(busyError(this.timeoutMs))
      }, ms)
      this.waiters.push(wake)
    })
  }

  private wake() {
    const waiters = this.waiters
    this.waiters = []
    for (const resolve of waiters) resolve()
  }

  async share<T>(fn: () => Promise<T>): Promise<T> {
    // performance.now(), not Date.now(): see wait() (a clock read during a prerender fails the build).
    const deadline = performance.now() + this.timeoutMs
    while (this.exclusive || this.exclusiveWaiting > 0) await this.wait(deadline)
    this.shared++
    try {
      return await fn()
    } finally {
      if (--this.shared === 0) this.wake()
    }
  }

  async alone<T>(fn: () => Promise<T>): Promise<T> {
    // performance.now(), not Date.now(): see wait() (a clock read during a prerender fails the build).
    const deadline = performance.now() + this.timeoutMs
    this.exclusiveWaiting++
    try {
      while (this.exclusive || this.shared > 0) await this.wait(deadline)
    } catch (error) {
      // Gave up: statements held back for this transaction may go now.
      this.exclusiveWaiting--
      this.wake()
      throw error
    }
    this.exclusiveWaiting--
    this.exclusive = true
    try {
      return await fn()
    } finally {
      this.exclusive = false
      this.wake()
    }
  }
}

/** Same code SQLite gives a statement that waited too long for a lock. */
const busyError = (ms: number) =>
  Object.assign(new Error(`The database is busy: waited ${ms / 1000} s for another transaction to finish.`), { code: 'SQLITE_BUSY' })

/** SQLITE_BUSY (or one of its extended codes) on the error or a cause: libSQL sets `code`, and `extendedCode` beside it. */
function isBusy(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const { code, extendedCode, cause } = current as { code?: unknown; extendedCode?: unknown; cause?: unknown }
    if ([code, extendedCode].some((value) => typeof value === 'string' && value.startsWith('SQLITE_BUSY'))) return true
    current = cause
  }
  return false
}

/** Between tries at switching a new file to WAL (ms): the other process needs a few milliseconds. */
const WAL_RETRY_MS = 25

/**
 * Puts a local file in WAL mode, unless it is already. Two processes that create the file at the
 * same moment (the server and `pnpm migrate` on a fresh checkout) both ask for the switch, which
 * needs the file to itself, and SQLite refuses the loser at once with SQLITE_BUSY: it does not wait
 * out the busy timeout here as it does for a statement (the connection has it: `timeout` above).
 * So wait and look again, for as long as a statement would have waited; by then the other process
 * has made the switch and there is nothing left to do. Any other error is thrown as it is; still
 * busy at the end, the first busy error.
 */
async function switchToWal(client: Client): Promise<void> {
  const deadline = Date.now() + BUSY_TIMEOUT_MS
  let first: unknown
  for (;;) {
    try {
      const { rows } = await client.execute('PRAGMA journal_mode')
      if (String(Object.values(rows[0] ?? {})[0]).toLowerCase() === 'wal') return
      await client.execute('PRAGMA journal_mode = WAL')
      return
    } catch (error) {
      if (!isBusy(error)) throw error
      first ??= error
      if (Date.now() >= deadline) throw first
      await new Promise((resolve) => setTimeout(resolve, WAL_RETRY_MS))
    }
  }
}

async function openSqlite(url: string): Promise<Database> {
  const [{ createClient }, { drizzle }] = await Promise.all([import('@libsql/client'), import('drizzle-orm/libsql')])
  const remote = isRemoteSqlite(url)

  let clientUrl = url
  if (!remote) {
    const file = path.resolve(/* turbopackIgnore: true */ process.cwd(), url.replace(/^(sqlite:\/\/|sqlite:|file:)/, ''))
    if (isBuildPhase()) {
      // `next build` must not create an empty database file (or its folder) as a side effect, and
      // libSQL creates a missing file on open. Same code the old driver reported, for the fallback.
      if (!existsSync(file)) throw Object.assign(new Error(`SQLite database ${file} does not exist`), { code: 'SQLITE_CANTOPEN' })
    } else {
      mkdirSync(path.dirname(file), { recursive: true })
    }
    clientUrl = `file:${file}`
  }

  const raw = createClient({
    url: clientUrl,
    authToken: remote ? process.env.DATABASE_AUTH_TOKEN || undefined : undefined,
    timeout: remote ? undefined : BUSY_TIMEOUT_MS,
  })
  try {
    // WAL lets readers carry on while one connection writes. It is stored in the file, so once is
    // enough; a hosted database manages its own journal. Skipped by the build, which only reads.
    if (!remote && !isBuildPhase()) await switchToWal(raw)
    // The schema relies on foreign keys (cascade, restrict). libSQL enables them on every connection
    // by default; refuse to run on a server where they are off rather than lose data quietly.
    const { rows } = await raw.execute('PRAGMA foreign_keys')
    if (Number(Object.values(rows[0] ?? {})[0]) !== 1) {
      throw new Error('This SQLite database does not enforce foreign keys (PRAGMA foreign_keys is off), which the site relies on.')
    }
  } catch (error) {
    raw.close()
    throw error
  }

  // The open transaction of the current async context (see withTransaction).
  const current = new AsyncLocalStorage<Transaction>()
  const openTransaction = () => {
    const tx = current.getStore()
    return tx && !tx.closed ? tx : undefined
  }
  const gate = new Gate(BUSY_TIMEOUT_MS)
  // Statements made while a transaction is open in this async context join it, as nested
  // withTransaction calls do. Anything else waits its turn on a local file (see Gate); a hosted
  // database queues writers itself, so there they run straight away.
  const outside = <T>(fn: () => Promise<T>) => (remote ? fn() : gate.share(fn))
  const client = new Proxy(raw, {
    get(target, prop, receiver) {
      if (prop === 'execute') {
        return (stmt: InStatement | string, args?: never) => {
          const statement = (typeof stmt === 'string' ? { sql: stmt, args: args ?? [] } : stmt) as InStatement
          const tx = openTransaction()
          return tx ? tx.execute(statement) : outside(() => target.execute(statement))
        }
      }
      if (prop === 'batch') {
        return (stmts: InStatement[], mode?: 'write' | 'read' | 'deferred') => {
          const tx = openTransaction()
          return tx ? tx.batch(stmts) : outside(() => target.batch(stmts, mode))
        }
      }
      if (prop === 'migrate') {
        return (stmts: InStatement[]) => {
          // Migrations need their own transaction (with foreign keys off), so they cannot join one,
          // and waiting for the open one would wait for ourselves.
          if (openTransaction()) return Promise.reject(new Error('Migrations cannot run inside a transaction.'))
          return outside(() => target.migrate(stmts))
        }
      }
      if (prop === 'transaction') {
        return () => {
          throw new Error('Use withTransaction() from src/db/client.ts, not db.transaction(), on SQLite.')
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as Client
  const db = drizzle(client, { schema: sqliteSchema })

  // Transactions take turns in this process, on a local file and on a hosted database alike.
  const queue = new Gate(BUSY_TIMEOUT_MS)
  const withTransaction = <T>(fn: (tx: Db) => Promise<T>): Promise<T> => {
    // Already inside a transaction (this call is part of its work): join it. Queueing behind
    // ourselves would wait for a transaction that is waiting for us.
    if (openTransaction()) return fn(db)
    const run = async () => {
      const tx = await raw.transaction('write')
      try {
        // `db` routes every statement made in this async context into `tx`, so code that is handed
        // `tx` and code that reaches for the database itself both take part.
        const result = await current.run(tx, () => fn(db))
        await tx.commit()
        return result
      } catch (error) {
        try {
          await tx.rollback()
        } catch {
          // The transaction already ended (for example a failed COMMIT). Report the original error.
        }
        throw error
      } finally {
        tx.close()
      }
    }
    return queue.alone(() => (remote ? run() : gate.alone(run)))
  }

  return {
    dialect: 'sqlite',
    migratesOnOpen: !remote,
    db,
    t: sqliteSchema,
    withTransaction,
    close: async () => {
      raw.close()
    },
  }
}

async function openPostgres(url: string): Promise<Database> {
  const [{ Pool }, { drizzle }] = await Promise.all([import('pg'), import('drizzle-orm/node-postgres')])
  // A query that runs longer than this is cancelled by the server, so one stuck statement cannot
  // hold a pooled connection forever. 0 turns it off (the migrate script does, for slow DDL).
  const statementTimeout = Number(process.env.DB_STATEMENT_TIMEOUT_MS ?? 15_000) || 0
  const pool = new Pool({
    connectionString: url,
    max: Number(process.env.DB_POOL_MAX) || 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: statementTimeout || undefined,
    query_timeout: statementTimeout ? statementTimeout + 5_000 : undefined,
    idle_in_transaction_session_timeout: 30_000,
    application_name: 'pet-adopt',
  })
  // An idle connection can be dropped at any time (database restart, failover, a proxy's idle
  // timeout). The pool reports that as an 'error' event; with no listener Node treats it as an
  // uncaught exception and the whole server exits. The pool discards the dead connection itself.
  pool.on('error', (error) => logError(error, 'postgres pool'))
  const db = drizzle(pool, { schema: pgSchema })
  // The open transaction of the current async context: a nested withTransaction call joins it, so
  // its work commits or rolls back with the outer one. (Otherwise it would run on another pooled
  // connection: committed on its own, and stuck behind any row or lock the outer one holds.)
  const current = new AsyncLocalStorage<typeof db>()
  return {
    dialect: 'pg',
    migratesOnOpen: false,
    db: db as unknown as Db,
    t: pgSchema as unknown as Schema,
    withTransaction: async (fn, options) => {
      const lock = (tx: typeof db) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${options!.lock!}))`)
      const outer = current.getStore()
      if (outer) {
        // A session may take an advisory lock it already holds, so a nested lock never waits on itself.
        if (options?.lock) await lock(outer)
        return fn(outer as unknown as Db)
      }
      return db.transaction(async (tx) => {
        if (options?.lock) await lock(tx as unknown as typeof db)
        return current.run(tx as unknown as typeof db, () => fn(tx as unknown as Db))
      })
    },
    close: () => pool.end(),
  }
}

type Holder = { promise?: Promise<Database>; reboundTo?: Schema; demo?: DemoState }
// Kept on globalThis so hot reloads in development reuse the connection.
const holder = ((globalThis as { __petAdoptDb?: Holder }).__petAdoptDb ??= {})

const tablesFor = (dialect: Dialect): Schema => (dialect === 'pg' ? (pgSchema as unknown as Schema) : sqliteSchema)

/**
 * Opens the database once per process. A local SQLite file also applies pending migrations (the
 * site's, then plugins') on first use.
 *
 * In development the connection outlives hot reloads, but a reload can bring a changed schema
 * module (a new column). The cached tables would then be stale and Drizzle fails on the new column
 * ("Cannot convert undefined or null to object"). So the tables are re-bound to the current module
 * when it changes, and a local SQLite file applies any new migrations then too. In production the module never
 * changes, so this is one identity check.
 *
 * In demo mode it hands out this instance's throwaway copy, filled first and made again once it is
 * older than DEMO_RESET_MINUTES (see "Demo mode" below).
 */
export async function getDatabase(): Promise<Database> {
  return isDemo() ? demoDatabase() : currentDatabase()
}

async function currentDatabase(): Promise<Database> {
  const database = await openOnce()
  const t = tablesFor(database.dialect)
  if (database.t === t) return database
  // Synchronous after the await, so concurrent callers start one re-bind, not several.
  if (holder.reboundTo !== t) {
    holder.reboundTo = t
    const rebound: Database = { ...database, t }
    holder.promise = (async () => {
      if (rebound.migratesOnOpen && !isBuildPhase()) {
        const { runMigrations } = await import('./migrate')
        await runMigrations(rebound)
        await migratePluginsQuietly(rebound)
      }
      return rebound
    })()
  }
  return holder.promise!
}

/**
 * A local SQLite file: plugins' own migrations run right after the site's, as the site's do. A plugin that fails
 * is logged and shown as not ready in the admin; it never stops the site from opening its database.
 * (Must not call getDatabase: the database is still being opened.)
 */
async function migratePluginsQuietly(database: Database) {
  try {
    const { migratePlugins } = await import('@/plugins/storage')
    await migratePlugins(database)
  } catch (error) {
    logError(error, 'Could not set up plugin tables')
  }
}

function openOnce(): Promise<Database> {
  holder.promise ??= (async () => {
    const { dialect, url } = resolveDatabaseUrl()
    const database = dialect === 'pg' ? await openPostgres(url) : await openSqlite(url)
    if (database.migratesOnOpen && !isBuildPhase()) {
      try {
        const { runMigrations } = await import('./migrate')
        await runMigrations(database)
      } catch (error) {
        // Don't leave the file open: the next call opens it again, and they would pile up.
        await database.close().catch(() => undefined)
        throw error
      }
      await migratePluginsQuietly(database)
    }
    return database
  })().catch((error) => {
    holder.promise = undefined // let the next call try again
    throw error
  })
  return holder.promise
}

export async function closeDatabase() {
  const current = holder.promise
  holder.promise = undefined
  if (isDemo()) return closeDemoCopy(current)
  if (current) await (await current).close()
}

// ---- Demo mode -------------------------------------------------------------------------------------
//
// PET_ADOPT_DEMO=1 (src/lib/demo.ts): this instance's own throwaway copy of the site. Nothing here
// runs with the switch off.
//
//   - The copy is a SQLite file in os.tmpdir() with a fresh name per process and per reset, opened
//     like any local file (WAL, the site's and plugins' migrations on open). `next build` creates
//     nothing: the file is missing, so the public reads fall back to their build-time defaults.
//   - The first getDatabase() fills it (src/server/demo-site.ts), and so does the first one after it
//     is DEMO_RESET_MINUTES old: one copy is made at a time and every caller waits for it.
//   - The fill runs where getDatabase() hands it the copy being filled (the `fill` scope below), so
//     the data layer it calls does not wait for the fill itself.
//   - A caller inside an open transaction keeps the copy that transaction runs on.
//   - The fill runs outside any request (`outside`, captured when this module is first loaded, which
//     is in register(), before the server answers anything): a reset is set off by whatever request
//     reaches the database first, which can be a cached read or a background prerender, where Next
//     refuses clock reads and page refreshes. Outside, the fill is like `pnpm seed`.
//   - The replaced copy is closed and deleted RETIRE_AFTER_MS later, so a request that fetched it just
//     before the swap finishes on it instead of failing on a closed client.

type DemoState = {
  /** The current copy's file (made on first use). */
  file?: string
  /** Settles once the current copy is open and filled. Replaced by each new copy. */
  ready?: Promise<void>
  /** performance.now() when the current copy was filled; unset while one is being made. */
  filledAt?: number
  /** The copy being filled, for the data layer the fill calls. */
  fill: AsyncLocalStorage<Database>
  /** The copy an open transaction runs on. */
  tx: AsyncLocalStorage<{ database: Database; open: boolean }>
  /** Runs a function outside any request (see above). */
  outside: <R>(fn: () => R) => R
  /** Each copy with its transactions tracked (see withDemoScope). */
  wrapped: WeakMap<Database, Database>
  /** Replaced copies' files, deleted after RETIRE_AFTER_MS or when the process exits. */
  retiring: Set<string>
  /** check:demo shortens RETIRE_AFTER_MS (expireDemoCopyForChecks). */
  retireAfterMs?: number
}

/** How long a replaced copy stays open for requests that fetched it just before the swap. */
const RETIRE_AFTER_MS = 30_000
/** A reset that failed is tried again this much later (the current copy is kept meanwhile). */
const RETRY_RESET_MS = 60_000
/** The only files the demo ever deletes: its own copies in the temporary folder. */
const DEMO_FILE = /^pet-adopt-demo-\d+-[0-9a-f]{12}\.db$/

function demoState(): DemoState {
  if (!holder.demo) {
    const state: DemoState = {
      fill: new AsyncLocalStorage(),
      tx: new AsyncLocalStorage(),
      outside: AsyncLocalStorage.snapshot(),
      wrapped: new WeakMap(),
      retiring: new Set(),
    }
    holder.demo = state
    // Leave nothing behind in the temporary folder when the process ends normally.
    process.once('exit', () => {
      for (const file of [state.file, ...state.retiring]) removeDemoFiles(file)
    })
  }
  return holder.demo
}
// Taken when this module is first loaded (in register(), outside any request), not on first use.
if (isDemo()) demoState()

function demoFile(): string {
  const problem = demoProblem()
  if (problem) throw new Error(problem)
  const demo = demoState()
  return (demo.file ??= path.join(os.tmpdir(), `pet-adopt-demo-${process.pid}-${randomBytes(6).toString('hex')}.db`))
}

/** Deletes a copy's file and SQLite's files beside it. Never anything but a demo copy. */
function removeDemoFiles(file: string | undefined) {
  if (!file || path.dirname(file) !== os.tmpdir() || !DEMO_FILE.test(path.basename(file))) return
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      rmSync(file + suffix, { force: true })
    } catch (error) {
      logError(error, `Could not delete the demo copy ${path.basename(file)}${suffix}`)
    }
  }
}

const copyAge = (demo: DemoState) => (demo.filledAt === undefined ? 0 : performance.now() - demo.filledAt)

async function demoDatabase(): Promise<Database> {
  const demo = demoState()
  const filling = demo.fill.getStore()
  if (filling) return filling
  const tx = demo.tx.getStore()
  if (tx?.open) return tx.database
  // `next build`: open the (missing) file and fail, as any missing local database does.
  if (isBuildPhase()) return currentDatabase()
  for (;;) {
    // A new copy is made at first, and once the current one is too old. While one is being made
    // (filledAt unset), every caller waits for it.
    if (!demo.ready || (demo.filledAt !== undefined && copyAge(demo) >= demoResetMinutes() * 60_000)) {
      const previous = demo.ready ? holder.promise : undefined
      demo.filledAt = undefined
      const making = demo.outside(() => makeDemoCopy(demo, previous))
      demo.ready = making
      // No copy to fall back on: forget the failure, so the next caller tries again.
      making.catch(() => {
        if (demo.ready === making) demo.ready = undefined
      })
    }
    const ready = demo.ready
    await ready
    // Another copy was started while this caller waited (only after a failure): wait for that one.
    if (demo.ready === ready) return withDemoScope(await currentDatabase())
  }
}

/**
 * Opens a new copy in a new file and fills it. On success the previous copy (if any) is retired; on
 * failure the new file is deleted, and the previous copy is kept for RETRY_RESET_MS more, or, with
 * none to keep, the next caller tries again.
 */
async function makeDemoCopy(demo: DemoState, previous: Promise<Database> | undefined): Promise<void> {
  const previousFile = demo.file
  let site: typeof import('@/server/demo-site') | undefined
  try {
    const problem = demoProblem()
    if (problem) throw new Error(problem)
    site = await import('@/server/demo-site')
    holder.promise = undefined
    holder.reboundTo = undefined
    demo.file = undefined
    site.beginDemoCopy()
    const database = await currentDatabase()
    await demo.fill.run(database, () => site!.fillDemoSite())
    site.finishDemoCopy()
    demo.filledAt = performance.now()
  } catch (error) {
    const failed = holder.promise
    const failedFile = demo.file
    holder.promise = undefined
    if (failed && failed !== previous) await failed.then((database) => database.close()).catch(() => undefined)
    if (failedFile !== previousFile) removeDemoFiles(failedFile)
    site?.abandonDemoCopy()
    if (previous) {
      logError(error, 'Could not make a fresh copy of the demo; the current one is kept and the reset is tried again in a minute')
      holder.promise = previous
      demo.file = previousFile
      demo.filledAt = performance.now() - demoResetMinutes() * 60_000 + RETRY_RESET_MS
      return
    }
    demo.file = undefined
    throw error
  }
  if (previous && previousFile) retireDemoCopy(demo, previous, previousFile)
}

function retireDemoCopy(demo: DemoState, previous: Promise<Database>, file: string) {
  demo.retiring.add(file)
  const timer = setTimeout(() => {
    void previous
      .then((database) => database.close())
      .catch(() => undefined)
      .finally(() => {
        removeDemoFiles(file)
        demo.retiring.delete(file)
      })
  }, demo.retireAfterMs ?? RETIRE_AFTER_MS)
  timer.unref?.()
}

/**
 * The copy with its transactions tracked: getDatabase() inside one returns this copy, even after a
 * new one replaced it, so a reset never pulls the database out from under an open transaction.
 */
function withDemoScope(database: Database): Database {
  const demo = demoState()
  let scoped = demo.wrapped.get(database)
  if (!scoped) {
    const tracked: Database = {
      ...database,
      withTransaction: (fn, options) => {
        const scope = { database: tracked, open: true }
        return demo.tx.run(scope, () => database.withTransaction(fn, options)).finally(() => {
          scope.open = false
        })
      },
    }
    demo.wrapped.set(database, tracked)
    scoped = tracked
  }
  return scoped
}

/** closeDatabase() in demo mode: closes and deletes this copy and empties the pictures (scripts, checks). */
async function closeDemoCopy(current: Promise<Database> | undefined) {
  const demo = demoState()
  const file = demo.file
  demo.file = undefined
  demo.ready = undefined
  demo.filledAt = undefined
  holder.reboundTo = undefined
  if (current) await current.then((database) => database.close()).catch(() => undefined)
  removeDemoFiles(file)
  const { dropDemoCopy } = await import('@/server/demo-site')
  dropDemoCopy()
}

/**
 * For check:demo: makes the next getDatabase() replace the copy, as if it were DEMO_RESET_MINUTES
 * old. `retireAfterMs` shortens how long the replaced copy stays open before it is deleted.
 */
export function expireDemoCopyForChecks(opts: { retireAfterMs?: number } = {}): void {
  const demo = demoState()
  if (opts.retireAfterMs !== undefined) demo.retireAfterMs = opts.retireAfterMs
  if (demo.filledAt !== undefined) demo.filledAt = performance.now() - demoResetMinutes() * 60_000
}

/** The current demo copy's file, for logs and checks (null outside demo mode or before it exists). */
export function demoCopyFile(): string | null {
  return isDemo() ? (holder.demo?.file ?? null) : null
}
