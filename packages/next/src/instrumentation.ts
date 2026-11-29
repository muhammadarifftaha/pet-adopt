// Runs once when the server starts. A site's own instrumentation.ts re-exports it:
//   export { register } from '@pet-adopt/next/instrumentation'
// The files named in the comments below are the core package's (packages/core/src/...).
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  // Demo mode (PET_ADOPT_DEMO=1, src/lib/demo.ts): anyone can open the admin, so the server refuses
  // to start while a setting points at a real database or bucket, in development and production
  // alike. The data layer refuses them too (src/db/client.ts, src/server/storage.ts).
  const { demoProblem, isDemo } = await import('@pet-adopt/core/lib/demo')
  const demo = isDemo()
  if (demo) {
    const problem = demoProblem()
    if (problem) throw new Error(problem)
    // Loaded here, outside any request: the demo's resets run in this context (see client.ts).
    await import('@pet-adopt/core/db/client')
  }

  // A configuration mistake must stop a production server from starting, not be logged and
  // ignored: otherwise the public pages work, every sign-in fails, and nothing says why. This
  // throws for a weak or missing BETTER_AUTH_SECRET, and loading the module throws for a missing
  // NEXT_PUBLIC_SERVER_URL. (Neither is enforced in development or during `next build`.)
  const { assertAuthConfig } = await import('@pet-adopt/core/server/auth')
  assertAuthConfig()

  // Uploads live only in S3-compatible storage. Production refuses to start with missing or
  // malformed S3_* settings; development says so once and keeps going (pages work, images 502).
  // The demo keeps its pictures in memory and has no S3_* settings to check.
  if (!demo) {
    const { s3Settings } = await import('@pet-adopt/core/server/storage')
    try {
      s3Settings()
    } catch (error) {
      // `next build` never touches uploads, so it must not need the bucket settings.
      if (process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') throw error
      console.warn(`Upload storage is not set up: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // The page builder's blocks, handed to the data layer (src/server/block-configs.ts), which checks
  // every saved page against them and refuses to save without them. Next awaits register() before
  // it answers a request, so server actions find them in place. A failure here is logged, not
  // thrown: the site keeps serving its pages and only page saves are refused, with a message.
  try {
    await import('@pet-adopt/site/puck/register-block-configs')
  } catch (error) {
    const { logError } = await import('@pet-adopt/core/server/result')
    logError(error, "Could not load the page builder's blocks, so page saves are refused")
  }

  // Everything below opens the database, and some of it writes. `next build` runs this too, and must
  // not: the database may be unreachable, a local file must not be created, and a preview build may
  // share production's database (which migrate-on-build.ts keeps away from on purpose).
  if (process.env.NEXT_PHASE === 'phase-production-build') return

  if (demo) {
    // The demo has its account from the start (the shared one visitors open the admin as), so
    // there is no first account to make from SEED_ADMIN_* and no setup link. Opening the database
    // makes and fills this instance's throwaway copy; any later request would do it too, so a
    // failure here is logged and tried again then.
    try {
      const { demoCopyFile, getDatabase } = await import('@pet-adopt/core/db/client')
      const { demoResetEvery } = await import('@pet-adopt/core/lib/demo')
      await getDatabase()
      console.log(`Demo mode: a throwaway copy of the sample site in ${demoCopyFile()}, pictures in memory, made again ${demoResetEvery()}.`)
    } catch (error) {
      const { logError } = await import('@pet-adopt/core/server/result')
      logError(error, 'Could not make the demo copy')
    }
  } else {
    // The first account. Unattended installs set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD and get it
    // made here. Otherwise, while no account exists, the setup link (src/server/setup.ts) is printed
    // to this log: only someone who can read it can claim the new site.
    try {
      const { ensureOwner } = await import('@pet-adopt/core/server/users')
      await ensureOwner()
      const { announceSetupLink, ensureSetupLink } = await import('@pet-adopt/core/server/setup')
      const link = await ensureSetupLink()
      if (link) announceSetupLink(link)
    } catch (error) {
      // Most likely the schema is not there yet (run `pnpm migrate` first on Postgres). Log a short
      // description, never the error object: database errors carry the bound values.
      const { logError } = await import('@pet-adopt/core/server/result')
      logError(error, 'Could not create the first account or the setup link')
    }
  }

  // Search text is folded in JavaScript, so rows saved before migration 0011 are filled here.
  try {
    const { backfillSearchText } = await import('@pet-adopt/core/server/search-text')
    await backfillSearchText()
  } catch (error) {
    const { logError } = await import('@pet-adopt/core/server/result')
    logError(error, 'Could not fill the search text of older pets and images')
  }

  // The homepage and the Pets page are pages like any other; create them from their built-in layouts if missing.
  try {
    const { ensureSystemPages } = await import('@pet-adopt/core/server/pages')
    await ensureSystemPages()
  } catch (error) {
    const { logError } = await import('@pet-adopt/core/server/result')
    logError(error, 'Could not create the system pages')
  }

  // Activity log entries older than ACTIVITY_LOG_DAYS (default 365). Never throws; it runs again at
  // most hourly while someone reads the log.
  const { purgeOldActivitySometimes } = await import('@pet-adopt/core/server/activity')
  await purgeOldActivitySometimes()
  // Accounts whose owners asked to delete them, once their 30 days are over.
  const { purgeDueDeletionsSometimes } = await import('@pet-adopt/core/server/users')
  await purgeDueDeletionsSometimes()

  // Plugins' default email templates (Email > Templates), created if missing. Never throws.
  const { ensurePluginTemplates } = await import('@pet-adopt/core/server/email-templates')
  await ensurePluginTemplates()

  // A plugin added since the last `pnpm migrate` (PostgreSQL) has no tables yet: say so now, not on
  // the first request that needs them. Its admin screens show the same notice.
  await import('@pet-adopt/core/plugins/host') // the services plugins reach through `host()`
  const { warnAboutPluginStorage } = await import('@pet-adopt/core/plugins/storage')
  await warnAboutPluginStorage()
}
