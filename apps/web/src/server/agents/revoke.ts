// Deleting a person's keys, and who may hold one. Kept apart from keys.ts (which reaches Better Auth)
// so the account code (archiving, password and two-factor recovery) can call it without a cycle, the
// way pending-links.ts is kept apart from the modules that make links.
import type { Role } from '@pet-adopt/plugin-sdk'
import { eq } from 'drizzle-orm'

import { getDatabase, type Db, type Schema } from '@/db/client'

/** The roles that may hold a key. Audit only views, so it cannot make one. */
export const KEY_ROLES: readonly Role[] = ['admin', 'editor', 'developer']
export const canHoldKeys = (role: Role): boolean => KEY_ROLES.includes(role)

/**
 * Deletes every key a person has, inside the open transaction. Called wherever the account is
 * recovered, archived or loses the right to hold keys, so a key never outlives what it was made
 * under. Returns how many were deleted.
 */
export async function revokeAgentKeys(tx: Db, t: Schema, userId: string): Promise<number> {
  const deleted = await tx.delete(t.apikeys).where(eq(t.apikeys.referenceId, userId)).returning({ id: t.apikeys.id })
  return deleted.length
}

/**
 * After someone changed their own password. That path is not one transaction (Better Auth changes the
 * password, then this runs), so it never throws: it is tried twice, and a failure is left to the
 * per-call check (a key made before the latest password change is refused, see verifyAgentKey).
 */
export async function forgetAgentKeys(userId: string): Promise<void> {
  const { t, withTransaction } = await getDatabase()
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await withTransaction((tx) => revokeAgentKeys(tx, t, userId))
      return
    } catch {
      // Tried again once; the error object is never logged (a failed query carries its values).
    }
  }
}
