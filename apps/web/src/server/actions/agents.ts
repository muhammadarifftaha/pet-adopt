'use server'

// Keys that let an AI assistant act for the signed-in person (src/server/agents/keys.ts). Their own
// account's business, like two-factor: any signed-in person whose role may hold keys, never an
// assistant (requireUser refuses it). Changes are logged against the person, never with the key itself.
import { changedFields, recordActivity } from '../activity'
import { SITE_URL } from '@/lib/seo'
import { assertAgentAccess, isAgentAccessEnabled } from '../agents/access'
import { toolInventory, type InventoryEntry } from '../agents/gateway'
import { createAgentKey, listAgentKeys, revokeAgentKey, updateAgentKeyTools, type AgentKeyInfo } from '../agents/keys'
import { canHoldKeys } from '../agents/revoke'
import { isDemo } from '@/lib/demo'
import { run, UserError, type ActionResult } from '../result'
import { requireUser } from '../session'

/** What the Account page needs: whether keys can be used here, whether this person may have any, and theirs. */
export type AgentKeysView = {
  enabled: boolean
  mayHaveKeys: boolean
  keys: AgentKeyInfo[]
  /** Every tool a key can be given, for the ticks. */
  tools: InventoryEntry[]
  /** The address an assistant connects to. */
  endpoint: string
}

const knownTools = () => new Set(toolInventory().map((tool) => tool.name))

export async function getAgentKeysAction(): Promise<ActionResult<AgentKeysView>> {
  return run(async () => {
    const user = await requireUser()
    // Off, or the public demo: the section is simply not there.
    const enabled = isAgentAccessEnabled() && !isDemo()
    const mayHaveKeys = canHoldKeys(user.role)
    const on = enabled && mayHaveKeys
    return { enabled, mayHaveKeys, keys: on ? await listAgentKeys(user.id) : [], tools: on ? toolInventory() : [], endpoint: on ? `${SITE_URL}/api/mcp` : '' }
  })
}

/**
 * Makes a key: `{ name, expiresInDays?, password }`. The key itself is in the answer once and is never
 * stored or logged; only its hash is kept.
 */
export async function createAgentKeyAction(input: unknown): Promise<ActionResult<{ key: string; info: AgentKeyInfo }>> {
  return run(async () => {
    // Off: not found. The demo: refused (its one account is shared by every visitor).
    assertAgentAccess()
    const user = await requireUser()
    const made = await createAgentKey(user, input, knownTools())
    await recordActivity({
      actor: user,
      action: 'agents.key.create',
      area: 'agents',
      // The name is something the person typed, perhaps their own: it lives only on the subject (cleared when the account is deleted).
      summary: 'Made a key for AI assistants',
      subject: { id: made.info.id, label: made.info.name },
    })
    return made
  })
}

/** Changes which tools one of your keys may use: `{ id, tools, password? }`. Adding a tool needs your password. */
export async function updateAgentKeyToolsAction(input: unknown): Promise<ActionResult<AgentKeyInfo>> {
  return run(async () => {
    assertAgentAccess()
    const user = await requireUser()
    const before = (await listAgentKeys(user.id)).find((key) => key.id === (input as { id?: unknown } | null)?.id)
    const info = await updateAgentKeyTools(user, input, knownTools())
    await recordActivity({
      actor: user,
      action: 'agents.key.update',
      area: 'agents',
      summary: 'Changed the tools of an AI assistant key',
      subject: { id: info.id, label: info.name },
      fields: changedFields(before ? { tools: before.tools } : null, { tools: info.tools }),
    })
    return info
  })
}

/** Deletes one of your own keys: an assistant using it stops working at once. */
export async function revokeAgentKeyAction(keyId: string): Promise<ActionResult> {
  return run(async () => {
    assertAgentAccess()
    const user = await requireUser()
    if (typeof keyId !== 'string' || !keyId || keyId.length > 100) throw new UserError('That key no longer exists.')
    const revoked = await revokeAgentKey(user.id, keyId)
    if (!revoked) throw new UserError('That key no longer exists.')
    await recordActivity({
      actor: user,
      action: 'agents.key.revoke',
      area: 'agents',
      summary: 'Deleted an AI assistant key',
      subject: { id: keyId, label: revoked.name },
    })
  })
}
