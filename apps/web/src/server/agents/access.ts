// Whether AI assistants may reach this site at all. Decided by whoever runs the server, never from the
// database: a site's admin is not trusted on the server's network, so nothing an admin can switch on
// may open the site to outside callers. Off by default.
import { isDemo, notInDemo } from '@/lib/demo'

import { UserError } from '../result'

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

/** Throws a message people can act on when keys cannot be used here (off, or the public demo). */
export function assertAgentAccess(): void {
  // The demo shares one admin account between every visitor: a key would act as all of them.
  if (isDemo()) throw notInDemo('AI assistant keys', 'the account is shared by every visitor')
  if (!isAgentAccessEnabled()) {
    throw new UserError('AI assistant access is not turned on for this site. Whoever runs the server turns it on with MCP_ENABLED=1.')
  }
}
