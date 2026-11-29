import type { AdminMainScreen } from '#admin/lib/admin/route-table'
import type { ScreenMap } from '#admin/lib/admin/screen-router'

/**
 * One module per screen of the admin's main router, loaded when its address is asked for. Keys:
 * ADMIN_ROUTES in src/lib/admin/route-table.ts. The Email and Authentication sections have maps of
 * their own (./email-screens.ts, ./authentication-screens.ts): a route is sent the browser code of
 * every screen in its map, so each router lists only its own.
 */
export const ADMIN_SCREENS: ScreenMap<AdminMainScreen> = {
  dashboard: () => import('./screens/dashboard'),
  account: () => import('./screens/account'),
  activity: () => import('./screens/activity'),
  'media-list': () => import('./screens/media-list'),
  'media-item': () => import('./screens/media-item'),
  'pages-list': () => import('./screens/pages-list'),
  'page-new': () => import('./screens/page-new'),
  'page-settings': () => import('./screens/page-settings'),
  'pets-list': () => import('./screens/pets-list'),
  'pet-new': () => import('./screens/pet-new'),
  'pet-edit': () => import('./screens/pet-edit'),
  'plugins-list': () => import('./screens/plugins-list'),
  'plugin-screen': () => import('./screens/plugin-screen'),
  'site-settings': () => import('./screens/site-settings'),
  'theme-list': () => import('./screens/theme-list'),
  'theme-edit': () => import('./screens/theme-edit'),
  users: () => import('./screens/users'),
}
