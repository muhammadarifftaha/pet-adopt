'use server'

// The public demo's one-click admin (src/lib/demo.ts). Visitors press "Open the admin" on the
// sign-in page and become the shared demo account: no password, no Better Auth session, just the
// demo cookie, which getSessionUser (src/server/session.ts) honours on any server instance while the
// demo is switched on. Off the demo this action refuses, so a real site can never be opened this way.

import { isDemo } from '#core/lib/demo'

import { recordActivity } from '../activity'
import { run, UserError, type ActionResult } from '../result'
import { demoAccount, hasDemoCookie, setDemoCookie } from '../session'

/**
 * Signs this browser in as the demo account. The screen then navigates to the admin itself: /admin
 * is another root layout, so that is a full page load that sends the new cookie.
 */
export async function enterDemoAction(): Promise<ActionResult> {
  return run(async () => {
    if (!isDemo()) throw new UserError('This site is not the demo.')
    // This instance's copy normally has it (it is filled when the database opens); a missing or
    // archived account would only send the visitor back here, so say so instead.
    const user = await demoAccount()
    if (!user) throw new UserError('The demo is not ready yet. Try again in a moment.')
    // A second press from the same browser is not a second visit: only the first one is logged.
    const returning = await hasDemoCookie()
    await setDemoCookie()
    if (!returning) await recordActivity({ actor: user, action: 'auth.sign-in', area: 'sign-in', summary: 'Opened the demo' })
  })
}
