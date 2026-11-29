import type { EmailScreen } from '#admin/lib/admin/route-table'
import type { ScreenMap } from '#admin/lib/admin/screen-router'

/** One module per screen of the Email section. Keys: EMAIL_ROUTES in src/lib/admin/route-table.ts. See ./screens.ts. */
export const EMAIL_SCREENS: ScreenMap<EmailScreen> = {
  'email-sending': () => import('./screens/email-sending'),
  'email-templates': () => import('./screens/email-templates'),
}
