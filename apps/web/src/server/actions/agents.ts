'use server'

// Keys that let an AI assistant act for the signed-in person (src/server/agents/keys.ts). Their own
// account's business, like two-factor: any signed-in person whose role may hold keys, never an
// assistant (requireUser refuses it). Changes are logged against the person, never with the key itself.
import { quoted, recordActivity } from '../activity'
import { isAgentAccessEnabled } from '../agents/access'
import { createAgentKey, listAgentKeys, revokeAgentKey, type AgentKeyInfo } from '../agents/keys'
import { canHoldKeys } from '../agents/revoke'
import { assertNotDemo, isDemo } from '@/lib/demo'
import { run, UserError, type ActionResult } from '../result'
import { requireUser } from '../session'

/** What the Account page needs: whether keys can be used here, whether this person may have any, and theirs. */
export type AgentKeysView = { enabled: boolean; mayHaveKeys: boolean; keys: AgentKeyInfo[] }

export async function getAgentKeysAction(): Promise<ActionResult<AgentKeysView>> {
  return run(async () => {
    const user = await requireUser()
    // Off, or the public demo: the section is simply not there.
    const enabled = isAgentAccessEnabled() && !isDemo()
    const mayHaveKeys = canHoldKeys(user.role)
    return { enabled, mayHaveKeys, keys: enabled && mayHaveKeys ? await listAgentKeys(user.id) : [] }
  })
}

/**
 * Makes a key: `{ name, expiresInDays?, password }`. The key itself is in the answer once and is never
 * stored or logged; only its hash is kept.
 */
export async function createAgentKeyAction(input: unknown): Promise<ActionResult<{ key: string; info: AgentKeyInfo }>> {
  return run(async () => {
    // The demo's one account is shared by every visitor: a key would act as all of them.
    assertNotDemo('AI assistant keys', 'the account is shared by every visitor')
    const user = await requireUser()
    const made = await createAgentKey(user, input)
    await recordActivity({
      actor: user,
      action: 'agents.key.create',
      area: 'agents',
      summary: `Made a key for AI assistants called ${quoted(made.info.name)}`,
      subject: { id: made.info.id, label: made.info.name },
    })
    return made
  })
}

/** Deletes one of your own keys: an assistant using it stops working at once. */
export async function revokeAgentKeyAction(keyId: string): Promise<ActionResult> {
  return run(async () => {
    assertNotDemo('AI assistant keys', 'the account is shared by every visitor')
    const user = await requireUser()
    if (typeof keyId !== 'string' || !keyId || keyId.length > 100) throw new UserError('That key no longer exists.')
    const revoked = await revokeAgentKey(user.id, keyId)
    if (!revoked) throw new UserError('That key no longer exists.')
    await recordActivity({
      actor: user,
      action: 'agents.key.revoke',
      area: 'agents',
      summary: `Deleted the AI assistant key ${quoted(revoked.name)}`,
      subject: { id: keyId, label: revoked.name },
    })
  })
}
