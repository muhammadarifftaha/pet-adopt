// The MCP server for one request: the tools a key may use, offered to the client, each call handed to
// the gateway. The only file that imports the MCP package, and it is only imported (dynamically) while
// AI assistant access is on, so a site that never turns it on never loads it.
//
// Stateless: a new server is built for every request from what the key allows, so a tool a person
// unticks is gone on the next call, and nothing lives between requests (no sessions, no streams).
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'

import { callTool, toolsFor, type ToolOutcome } from './gateway'
import type { VerifiedKey } from './keys'
import { MAX_BODY_BYTES, SERVER_INSTRUCTIONS, SERVER_NAME } from './limits'
import { describeBlocks } from './site-tools/blocks'
import pkg from '../../../package.json'

/** The verified key travels with the request in `authInfo.extra`. */
const KEY = 'petAdoptKey'

/** What a tool's answer looks like to the client: the data as structured content and as one text block, or an error. */
function toResult(outcome: ToolOutcome) {
  if (outcome.ok) return { structuredContent: outcome.data, content: [{ type: 'text' as const, text: JSON.stringify(outcome.data) }] }
  return { isError: true as const, content: [{ type: 'text' as const, text: JSON.stringify({ error: outcome.error, ...(outcome.fieldErrors ? { fieldErrors: outcome.fieldErrors } : {}) }) }] }
}

function buildServer(verified: VerifiedKey): McpServer {
  // Nothing here streams or notifies (every request is one answer), so no list change is promised.
  const server = new McpServer(
    { name: SERVER_NAME, version: pkg.version },
    { instructions: SERVER_INSTRUCTIONS, capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } } },
  )
  const tools = toolsFor(verified.key)
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
        // Hints for the client's own confirmation prompts: nothing here deletes or reaches outside the site.
        annotations: { readOnlyHint: tool.kind === 'read', destructiveHint: false, openWorldHint: false },
      },
      async (args: unknown) => toResult(await callTool(verified, tool, args)),
    )
  }
  // The block catalogue is also a resource (some clients only read tools, others only resources).
  if (tools.some((tool) => tool.name === 'site_list_blocks')) {
    server.registerResource('blocks', 'site://blocks', { title: 'Page blocks', description: 'Every block a page layout can hold, with its options.', mimeType: 'application/json' }, async () => ({
      contents: [{ uri: 'site://blocks', mimeType: 'application/json', text: JSON.stringify({ blocks: await describeBlocks() }) }],
    }))
  }
  return server
}

let handler: ReturnType<typeof createMcpHandler> | null = null

/** Serves one request for an already verified key. Built once: it holds no per-request state. */
export function serveWithKey(request: Request, verified: VerifiedKey): Promise<Response> {
  handler ??= createMcpHandler(
    (ctx) => {
      const found = ctx.authInfo?.extra?.[KEY] as VerifiedKey | undefined
      if (!found) throw new Error('No key')
      return buildServer(found)
    },
    // One request, one answer as JSON: no streams, so it works on serverless hosts and behind any proxy.
    // `legacy: 'stateless'` also serves the 2025-era clients (Cursor speaks only up to 2025-11-25).
    { legacy: 'stateless', responseMode: 'json', maxRequestBodySize: MAX_BODY_BYTES },
  )
  return handler.fetch(request, { authInfo: { token: '', clientId: verified.key.id, scopes: [], extra: { [KEY]: verified } } })
}
