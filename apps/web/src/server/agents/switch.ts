// The server's switch for AI assistant access, alone in a file with no imports so the proxy (which
// answers for the endpoint before anything else loads) can read it cheaply. See access.ts for what off means.
let forChecks: boolean | null = null

/**
 * Whether AI assistant access is on: `MCP_ENABLED=1`. Anything else, `MCP_ENABLED=0` included, is
 * off. Read on every call (cheap), so a check can try both states in one process.
 */
export function isAgentAccessEnabled(): boolean {
  if (forChecks !== null) return forChecks
  return (process.env.MCP_ENABLED ?? '').trim() === '1'
}

/** For check:backend only: force the switch on or off, or back to the environment with null. */
export function setAgentSwitchForChecks(on: boolean | null): void {
  if (process.env.NODE_ENV === 'production') throw new Error('setAgentSwitchForChecks is for checks only.')
  forChecks = on
}
