import { can, type Permission } from '@pet-adopt/plugin-sdk'
import { notFound, redirect } from 'next/navigation'

import { adminPath } from '@pet-adopt/core/lib/paths'
import type { ActionResult } from '@pet-adopt/core/server/result'
import { getSessionUser } from '@pet-adopt/core/server/session'
import { needsTwoFactorSetup } from '@pet-adopt/core/server/two-factor'
import type { SessionUser } from '@pet-adopt/core/server/types'

/**
 * For server components: the data of a successful action, or throw so the nearest `error.tsx`
 * shows the message. (Client components handle `ok: false` themselves, with toasts and field errors.)
 */
export function unwrap<T>(result: ActionResult<T>): T {
  if (!result.ok) throw new Error(result.error)
  return result.data
}

/** Like `unwrap`, for a lookup by id: a missing record becomes the 404 page. */
export function unwrapOrNotFound<T>(result: ActionResult<T | null>): T {
  const data = unwrap(result)
  if (data == null) notFound()
  return data
}

/** Page ids come from the URL. Anything that is not a whole number is a 404. */
export function parseId(value: string): number {
  if (!/^\d{1,10}$/.test(value)) notFound()
  return Number(value)
}

/** A screen that needs `permission` (`pets:view`, `users:view`...). Others go back to the dashboard. */
export async function requirePermissionPage(permission: Permission): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) redirect(adminPath('login'))
  // Two-factor still to set up (their role requires it): the admin layout shows that screen.
  if (!can(user.role, permission) || (await needsTwoFactorSetup(user))) redirect(adminPath())
  return user
}
