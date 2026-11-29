import { AUTHENTICATION_ROUTES } from '#admin/lib/admin/route-table'
import { routerMetadata, ScreenRouter, type RouterProps } from '#admin/lib/admin/screen-router'

import { AUTHENTICATION_SCREENS } from './authentication-screens'

// The Authentication section's router: the one page behind `/admin/authentication/[[...path]]`,
// inside the section's layout (./authentication-layout.tsx), which stays while people move between
// its screens. See ./main.tsx.
//
// Per request, and may wait for its data: the route file
// `src/app/(admin)/admin/authentication/[[...path]]/page.tsx` sets `instant = false` (see
// ./root-layout.tsx).
export function generateMetadata(props: RouterProps) {
  return routerMetadata(AUTHENTICATION_ROUTES, AUTHENTICATION_SCREENS, props)
}

export default function AdminAuthenticationPage(props: RouterProps) {
  return <ScreenRouter routes={AUTHENTICATION_ROUTES} screens={AUTHENTICATION_SCREENS} {...props} />
}
