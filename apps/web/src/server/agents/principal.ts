// The agent principal: who an AI assistant's call acts as, and the most it may ever do.
//
// A call made with a key runs inside `runAsAgent`. While it does, `getSessionUser` answers with the
// key's person (never the cookie session) and `requirePermission` (src/server/session.ts) refuses any
// permission outside the call's set, which is the fixed ceiling below narrowed to what the tool needs.
// Keep this file free of imports from the rest of the app: the session code and the gateway read it.
import { AsyncLocalStorage } from 'node:async_hooks'

import type { Permission } from '@pet-adopt/plugin-sdk'

import type { SessionUser } from '../types'

/**
 * The most an AI assistant can ever do, whoever made the key and whatever a tool or plugin asks for.
 * A constant on purpose: widening it is an edit to this line, which a check compares with a snapshot.
 * Not in it, so never reachable: uploads (`media:edit`), every export, personal data, users, settings,
 * theme, plugins (their settings) and the activity log.
 */
export const AGENT_CEILING = [
  'pets:view',
  'pets:edit',
  'pages:view',
  'pages:edit',
  'media:view',
  'pluginContent:view',
  'pluginContent:edit',
] as const satisfies readonly Permission[]

export type AgentCall = {
  /** The key's person, as `getSessionUser` returns them for this call (`signInMethod` is 'agent'). */
  user: SessionUser
  /** The key, for the activity log: its id and the name its person gave it. */
  key: { id: string; name: string }
  /** What this call may use: the ceiling narrowed to the tool's own permissions. */
  permissions: ReadonlySet<Permission>
}

/** The permissions a tool needs, cut down to the ceiling (anything else is dropped, never granted). */
export function narrowToCeiling(wanted: readonly Permission[]): ReadonlySet<Permission> {
  const ceiling = new Set<Permission>(AGENT_CEILING)
  return new Set(wanted.filter((permission) => ceiling.has(permission)))
}

// One slot on globalThis, so every bundle (instrumentation, route handlers, server actions) and every
// hot reload shares the same store, as the transaction and provider-guard stores do. Created with `??=`.
const SLOT = Symbol.for('pet-adopt.agent-call')
type Slots = { [SLOT]?: AsyncLocalStorage<AgentCall> }

const store = (): AsyncLocalStorage<AgentCall> => ((globalThis as Slots)[SLOT] ??= new AsyncLocalStorage<AgentCall>())

/** Runs `fn` as the agent. Only the MCP gateway (and checks) call this: it is never offered to plugins. */
export function runAsAgent<T>(call: AgentCall, fn: () => Promise<T>): Promise<T> {
  return store().run(call, fn)
}

/** How an agent's change is marked in the activity log and the page history: `agent:<key id>`, or null for a person. */
export function agentVia(call: AgentCall | null = currentAgentCall()): string | null {
  return call ? `agent:${call.key.id}` : null
}

/** The current agent call, or null for everything else (a person's own session, a script). */
export function currentAgentCall(): AgentCall | null {
  return store().getStore() ?? null
}
