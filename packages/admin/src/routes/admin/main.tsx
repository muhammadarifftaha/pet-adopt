import { ADMIN_ROUTES } from '#admin/lib/admin/route-table'
import { routerMetadata, ScreenRouter, type RouterProps } from '#admin/lib/admin/screen-router'

import { ADMIN_SCREENS } from './screens'

// The admin's router: the one page behind `/admin/[[...path]]`. It matches the address against
// ADMIN_ROUTES and draws that screen's module from ./screens (src/lib/admin/screen-router.tsx says
// how); an address no pattern matches is `notFound()`. Each screen does its own checks (session,
// permission, unknown ids), as when it was a route file of its own. The Email and Authentication
// sections have routers of their own (./email.tsx, ./authentication.tsx), inside their layouts.
//
// Per request, and may wait for its data: the route file `src/app/(admin)/admin/[[...path]]/page.tsx`
// sets `instant = false` (see the note in ./root-layout.tsx).
export function generateMetadata(props: RouterProps) {
  return routerMetadata(ADMIN_ROUTES, ADMIN_SCREENS, props)
}

export default function AdminMainPage(props: RouterProps) {
  return <ScreenRouter routes={ADMIN_ROUTES} screens={ADMIN_SCREENS} {...props} />
}
