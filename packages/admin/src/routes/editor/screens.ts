import type { EditorScreen } from '#admin/lib/admin/route-table'
import type { ScreenMap } from '#admin/lib/admin/screen-router'

/** One module per builder or preview, loaded when its address is asked for. Keys: src/lib/admin/route-table.ts. */
export const EDITOR_SCREENS: ScreenMap<EditorScreen> = {
  'theme-preview': () => import('./screens/theme-preview'),
  'email-builder': () => import('./screens/email-builder'),
  'page-builder': () => import('./screens/page-builder'),
  'page-preview': () => import('./screens/page-preview'),
}
