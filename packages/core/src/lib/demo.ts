// Demo mode: the public demo at demo.pet-adopt.dev, switched on with PET_ADOPT_DEMO=1.
//
// Every server instance keeps its own throwaway copy of the site: a SQLite file in the system's
// temporary folder and the pictures in memory, filled with the sample content when the instance
// first opens its database and filled again every DEMO_RESET_MINUTES (default 60). Visitors open
// the admin with one click as the shared demo account. Anything that could lock other visitors out
// (the demo account's password, two-factor, email address, deletion), reach an address someone
// typed (mail servers, sign-in providers) or publish a file someone chose (uploads) is refused.
//
// The demo never touches a real database or bucket: with the switch on, the server refuses to
// start while DATABASE_URL, DATABASE_AUTH_TOKEN or any S3_ setting is present (`demoProblem`), so
// the one-click sign-in can only ever reach throwaway data.
//
// Pure (no server imports): the public site, the admin and the data layer all read it.
import { UserError } from '@pet-adopt/plugin-sdk'

type Env = Record<string, string | undefined>

/** Whether this server runs the public demo. Only the exact value "1" switches it on. */
export function isDemo(env: Env = process.env): boolean {
  return (env.PET_ADOPT_DEMO ?? '').trim() === '1'
}

/** The shared account every visitor uses. example.com is reserved: it never reaches a real mailbox. */
export const DEMO_ACCOUNT = { email: 'demo@example.com', name: 'Demo admin' } as const

/** The cookie that marks a visitor who opened the admin (any server instance honours it). */
export const DEMO_COOKIE = 'pet-adopt-demo'

const DEFAULT_RESET_MINUTES = 60

/** How long one copy of the demo lives before it is filled with the sample content again. */
export function demoResetMinutes(env: Env = process.env): number {
  const value = Number((env.DEMO_RESET_MINUTES ?? '').trim())
  return Number.isInteger(value) && value >= 1 && value <= 1440 ? value : DEFAULT_RESET_MINUTES
}

/**
 * How often the demo is filled again, as words for notices: 60 minutes is "every hour", 120 "every 2
 * hours", 90 "every 90 minutes", 1 "every minute". The banner and the sign-in page both say it.
 */
export function demoResetEvery(minutes: number = demoResetMinutes()): string {
  if (!Number.isInteger(minutes) || minutes < 1) return 'regularly'
  if (minutes === 1) return 'every minute'
  if (minutes === 60) return 'every hour'
  if (minutes % 60 === 0) return `every ${minutes / 60} hours`
  return `every ${minutes} minutes`
}

/** Settings that point at real data. Empty values count as unset (Next leaves those alone). */
const REAL_DATA_SETTINGS = /^(DATABASE_URL|DATABASE_AUTH_TOKEN|S3_[A-Z_]+)$/

/**
 * Why the demo must not start, or null. With the switch on, a setting that points at a real
 * database or bucket is refused rather than ignored: the demo hands its admin to anyone, so it must
 * be impossible to switch it on over a real site's data by mistake.
 */
export function demoProblem(env: Env = process.env): string | null {
  if (!isDemo(env)) return null
  const found = Object.keys(env)
    .filter((key) => REAL_DATA_SETTINGS.test(key) && (env[key] ?? '').trim() !== '')
    .sort()
  if (!found.length) return null
  return `PET_ADOPT_DEMO=1 runs a throwaway demo that anyone can sign in to, so it refuses to start while ${found.join(', ')} ${found.length === 1 ? 'is' : 'are'} set. Remove ${found.length === 1 ? 'it' : 'them'}, or remove PET_ADOPT_DEMO to run a real site.`
}

/**
 * The refusal for anything the demo turns off. `what` names it ("Changing the password"); `why`,
 * when given, is one short reason ("every visitor shares this account").
 */
export function notInDemo(what: string, why?: string): UserError {
  return new UserError(`${what} is turned off in the demo${why ? `: ${why}` : ''}. Install Pet Adopt to try it on your own site.`)
}

/** Throws `notInDemo(what, why)` when the demo is running. Call it first in an action the demo turns off. */
export function assertNotDemo(what: string, why?: string): void {
  if (isDemo()) throw notInDemo(what, why)
}
