// What a tool for AI assistants looks like, and what it gets. The site's own tools are in
// site-tools/; the gateway (gateway.ts) is the only thing that runs one.
//
// A tool is a plain function that the gateway wraps: the gateway checks the key, the permission
// (decided by the tool's `kind` and `area`, never by the tool), the limits and the time, and the
// tool's output is cut down to the fields its `output` schema names, so a field added to a data-layer
// type later is never exposed by accident.
import type { Permission } from '@pet-adopt/plugin-sdk'
import type { z } from 'zod'

import type { SessionUser } from '../types'

/** `read` looks, `draft` creates or changes something hidden from visitors until a person publishes it. Never deletes. */
export type ToolKind = 'read' | 'draft'
/** The area a site tool belongs to. Plugins' tools are always `pluginContent`. */
export type ToolArea = 'pets' | 'pages' | 'media' | 'pluginContent'

export type ToolContext = {
  /** The key's person: the activity log names them. */
  user: SessionUser
  key: { id: string; name: string }
  /** Aborted at the call's time limit. */
  signal: AbortSignal
}

export type Tool<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> = {
  /** The name clients see: `site_list_pets`. Lowercase letters, digits and `_`, at most 64 characters. */
  name: string
  /** At most 80 characters. */
  title: string
  /** A fixed sentence or two for the assistant and the person making a key. Never built from data. */
  description: string
  /** The heading it is listed under when a person ticks tools ("Pets", "Pages"). */
  group: string
  area: ToolArea
  kind: ToolKind
  /** Strict: a key the tool does not know is an error, never ignored. */
  input: I
  /** What leaves the site. Keys not named here are dropped. */
  output: O
  /** Largest answer in bytes; the gateway's cap applies when it is left out. */
  maxOutputBytes?: number
  /** Largest input in bytes; the gateway's cap applies when it is left out. */
  maxInputBytes?: number
  run(input: z.output<I>, ctx: ToolContext): Promise<z.input<O>>
}

/** Keeps the types of one tool's input and output while it is built. */
export function defineTool<I extends z.ZodType, O extends z.ZodType>(tool: Tool<I, O>): Tool<I, O> {
  return tool
}

// Tools sit in one list with different schemas; this is the type that list holds.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool keeps its own schemas
export type AnyTool = Tool<any, any>

/** What a call to this tool needs: view for a read, view and edit for a draft. */
export function toolPermissions(tool: Pick<AnyTool, 'area' | 'kind'>): Permission[] {
  const view = `${tool.area}:view` as Permission
  return tool.kind === 'read' ? [view] : [view, `${tool.area}:edit` as Permission]
}
