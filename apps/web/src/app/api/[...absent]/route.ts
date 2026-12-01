// Any /api path nothing serves. Answers with the same bare 404 as the AI assistant endpoint does while
// it is switched off (src/app/api/mcp/route.ts), so that endpoint, when off, looks like any path that
// was never built. A more specific route (/api/auth/..., /api/mcp) always wins over this one.
import { connection } from 'next/server'

import { absentResponse } from '@/server/agents/absent'

async function handle(): Promise<Response> {
  // Read at request time like the route it must look like.
  await connection()
  return absentResponse()
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as HEAD, handle as OPTIONS }
