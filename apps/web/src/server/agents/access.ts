// Whether AI assistants may reach this site at all. Decided by whoever runs the server, never from the
// database: a site's admin is not trusted on the server's network, so nothing an admin can switch on
// may open the site to outside callers. Off by default.
//
// Off means the feature does not exist, not "refused": the endpoint answers like a path that was never
// built, the key screens are not drawn, the actions answer "not found", and keys that are stored verify
// as nothing. Nothing says it could be turned on.
import { isDemo, notInDemo } from '@/lib/demo'

import { UserError } from '../result'
import { isAgentAccessEnabled } from './switch'

export { isAgentAccessEnabled, setAgentSwitchForChecks } from './switch'

/** What every action answers while the feature is off: the same words as anything that is not there. */
export const NOT_FOUND = 'Not found.'

/**
 * Throws "Not found." while the feature is off (it does not exist then), and the demo's refusal on the
 * public demo (its one account is shared by every visitor, so a key would act as all of them).
 */
export function assertAgentAccess(): void {
  if (!isAgentAccessEnabled()) throw new UserError(NOT_FOUND)
  if (isDemo()) throw notInDemo('AI assistant keys', 'the account is shared by every visitor')
}
