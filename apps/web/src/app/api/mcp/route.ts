// The endpoint AI assistants talk to (MCP over HTTP). While AI assistant access is off, which is the
// default, this does not exist: every method answers exactly as a path that was never built does (the
// same bare 404 as any unknown /api path, see src/app/api/[...absent]/route.ts), and nothing else is
// loaded. See src/server/agents/access.ts.
import { connection } from 'next/server'

import { absentResponse } from '@/server/agents/absent'
import { isAgentAccessEnabled } from '@/server/agents/switch'

async function handle(request: Request): Promise<Response> {
  // Read the request first: the switch is the server's setting at run time, and a handler that does
  // not read the request could be prerendered by `next build` with the build's own setting baked in.
  await connection()
  if (!isAgentAccessEnabled()) return absentResponse()
  // Loaded only now: with the switch off, none of the agent code (or the MCP package) is.
  const { serveMcp } = await import('@/server/agents/serve')
  return serveMcp(request)
}

// Every method goes through the same door: one that is not exported would answer 405, which says the path exists.
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as HEAD, handle as OPTIONS }
