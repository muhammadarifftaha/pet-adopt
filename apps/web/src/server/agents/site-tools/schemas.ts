// Small pieces the site's tools share.
import { z } from 'zod'

/** A record id, in the range the app's `assertId` accepts. */
export const idSchema = z.number().int().min(1).max(2_147_483_647)

/** A calendar day, `YYYY-MM-DD`. The data layer checks it is a real one. */
export const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a day like 2026-03-27.')

/** The values of an options list ({ label, value }[]) as a zod enum. */
export const oneOf = <T extends string>(options: ReadonlyArray<{ value: T }>) => z.enum(options.map((option) => option.value) as [T, ...T[]])

/** A date as the ISO text clients get; the data layer's `Date`s are never sent as objects. */
export const instant = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null)

export const pageNumber = z.number().int().min(1).max(10_000)
export const pageSize = z.number().int().min(1).max(50)
