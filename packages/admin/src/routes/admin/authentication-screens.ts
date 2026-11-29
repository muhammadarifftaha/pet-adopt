import type { AuthenticationScreen } from '#admin/lib/admin/route-table'
import type { ScreenMap } from '#admin/lib/admin/screen-router'

/** One module per screen of the Authentication section. Keys: AUTHENTICATION_ROUTES in src/lib/admin/route-table.ts. See ./screens.ts. */
export const AUTHENTICATION_SCREENS: ScreenMap<AuthenticationScreen> = {
  'two-factor': () => import('./screens/two-factor'),
  'archived-accounts': () => import('./screens/archived-accounts'),
  'sign-in-providers': () => import('./screens/sign-in-providers'),
}
