// The one place an AI assistant's call is checked and run. The MCP layer (mcp.ts) lists the tools a
// key may use and hands each call here; nothing else runs a tool.
//
// In order: the key is not locked for refused calls; no more than two calls at once; the limits (per
// minute and day, per tool); the permissions the tool's kind and area need, asked of the key's person
// with the ceiling applied (requirePermission, so two-factor and a confirmed email count); the input's
// size; the tool, with a time limit; the output cut down to its declared fields and capped. A tool
// never decides who may call it, and never sees the key.
import { toFailure, logError, UserError, ValidationError } from '../result'
import { consumeAttempt, peekAttempts } from '../throttle'
import { recordActivity, recordedRecently } from '../activity'
import { requirePermission } from '../session'
import {
  CALL_TIMEOUT_MS,
  CONCURRENT_CALLS,
  DRAFT_CALLS_PER_DAY,
  DRAFT_TOOL_PER_DAY,
  DRAFT_TOOL_PER_MINUTE,
  MAX_INPUT_BYTES,
  MAX_OUTPUT_BYTES,
  READ_TOOL_PER_DAY,
  READ_TOOL_PER_MINUTE,
  REFUSED_CALLS,
  REFUSED_LOG_EVERY_MS,
} from './limits'
import type { VerifiedKey } from './keys'
import { narrowToCeiling, runAsAgent } from './principal'
import { SITE_TOOLS } from './site-tools'
import { toolPermissions, type AnyTool } from './tool'

/** Every tool that exists on this site, in the order clients see them. Plugins' tools join in step 4. */
export function allTools(): readonly AnyTool[] {
  return SITE_TOOLS
}

export type InventoryEntry = { name: string; title: string; description: string; group: string; kind: AnyTool['kind'] }

/** What a person ticks when making a key: every tool, with what it is and what it does. */
export function toolInventory(): InventoryEntry[] {
  return allTools().map(({ name, title, description, group, kind }) => ({ name, title, description, group, kind }))
}

/** The tools this key may use: the ones its person ticked that still exist. */
export function toolsFor(key: Pick<VerifiedKey['key'], 'tools'>): AnyTool[] {
  const ticked = new Set(key.tools)
  return allTools().filter((tool) => ticked.has(tool.name))
}

export type ToolOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; error: string; fieldErrors?: Record<string, string> }

const running = new Map<string, number>()

const keyOf = (verified: VerifiedKey) => `agent:${verified.user.id}:${verified.key.id}`

/** A refused call: counted toward the key's lock, and written to the log now and then. */
async function refused(verified: VerifiedKey, tool: AnyTool): Promise<void> {
  await consumeAttempt(`${keyOf(verified)}:refused`, REFUSED_CALLS).catch(() => undefined)
  try {
    if (await recordedRecently(verified.user.id, 'agents.call-refused', `${verified.key.id}:${tool.name}`, REFUSED_LOG_EVERY_MS)) return
    await recordActivity({
      actor: verified.user,
      action: 'agents.call-refused',
      area: 'agents',
      summary: 'An AI assistant\'s call was refused',
      subject: { id: `${verified.key.id}:${tool.name}`, label: tool.name },
    })
  } catch (error) {
    logError(error, 'could not log a refused AI assistant call')
  }
}

function withTimeout<T>(work: Promise<T>, controller: AbortController, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new UserError('This took too long. Ask for less at a time.'))
    }, timeoutMs)
  })
  return Promise.race([work, limit]).finally(() => clearTimeout(timer))
}

/**
 * Runs one call. Never throws: everything becomes an outcome with a message a person can read (a
 * `UserError` or `ValidationError` as written; anything else as "Something went wrong").
 */
export async function callTool(verified: VerifiedKey, tool: AnyTool, rawArgs: unknown, opts: { timeoutMs?: number } = {}): Promise<ToolOutcome> {
  const base = keyOf(verified)
  // A call is counted from the moment it starts until its WORK ends. A call that runs out of time is
  // answered then, but its work may go on (the data layer does not stop when told to), so it keeps
  // counting until it settles: otherwise a key could pile up runs by letting them time out.
  let counted = false
  let handedOff = false
  const release = () => {
    if (!counted) return
    counted = false
    const left = (running.get(base) ?? 1) - 1
    if (left <= 0) running.delete(base)
    else running.set(base, left)
  }
  try {
    // A key that keeps asking for what it may not have is paused for the rest of the window.
    if ((await peekAttempts(`${base}:refused`, REFUSED_CALLS.windowMs)) >= REFUSED_CALLS.max) {
      throw new UserError('This key is paused for a few minutes because too many of its calls were refused.')
    }
    if (!verified.key.tools.includes(tool.name)) {
      await refused(verified, tool)
      throw new UserError('This key may not use that tool.')
    }
    if ((running.get(base) ?? 0) >= CONCURRENT_CALLS) throw new UserError('Too many calls at once. Wait for one to finish.')
    running.set(base, (running.get(base) ?? 0) + 1)
    counted = true

    const read = tool.kind === 'read'
    await consumeAttempt(`${base}:tool:${tool.name}:min`, read ? READ_TOOL_PER_MINUTE : DRAFT_TOOL_PER_MINUTE)
    await consumeAttempt(`${base}:tool:${tool.name}:day`, read ? READ_TOOL_PER_DAY : DRAFT_TOOL_PER_DAY)
    if (!read) await consumeAttempt(`${base}:day`, DRAFT_CALLS_PER_DAY)

    if (Buffer.byteLength(JSON.stringify(rawArgs ?? {})) > (tool.maxInputBytes ?? MAX_INPUT_BYTES)) throw new UserError('That input is too large. Send less at a time.')
    // Strict: a key the tool does not know is an error, keyed as it was sent (`layout.content.0.type`).
    const parsed = tool.input.safeParse(rawArgs ?? {})
    if (!parsed.success) {
      throw new ValidationError(Object.fromEntries(parsed.error.issues.map((issue: { path: PropertyKey[]; message: string }) => [issue.path.map(String).join('.') || 'input', issue.message])))
    }

    const controller = new AbortController()
    const call = { user: verified.user, key: { id: verified.key.id, name: verified.key.name }, permissions: narrowToCeiling(toolPermissions(tool)) }
    const result = await runAsAgent(call, async () => {
      // The tool's kind and area decide what it needs, and the person's own rules still apply
      // (role, two-factor, a confirmed email); outside the ceiling the call is refused here.
      try {
        for (const permission of toolPermissions(tool)) await requirePermission(permission)
      } catch (error) {
        await refused(verified, tool)
        throw error
      }
      const work = tool.run(parsed.data, { user: verified.user, key: call.key, signal: controller.signal })
      // From here the count is released when the work settles, not when this call returns.
      handedOff = true
      void work.then(release, release)
      return withTimeout(work, controller, opts.timeoutMs ?? CALL_TIMEOUT_MS)
    })

    // Only the fields the tool declares leave the site, and nothing is cut off: too large is an error.
    const data = tool.output.parse(result) as Record<string, unknown>
    if (Buffer.byteLength(JSON.stringify(data)) > (tool.maxOutputBytes ?? MAX_OUTPUT_BYTES)) throw new UserError('That result is too large. Ask for less.')
    return { ok: true, data }
  } catch (error) {
    const failure = toFailure(error)
    return { ok: false, error: failure.error, ...(failure.fieldErrors ? { fieldErrors: failure.fieldErrors } : {}) }
  } finally {
    if (!handedOff) release()
  }
}
