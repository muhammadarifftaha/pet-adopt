import { EMAIL_ROUTES } from '#admin/lib/admin/route-table'
import { routerMetadata, ScreenRouter, type RouterProps } from '#admin/lib/admin/screen-router'

import { EMAIL_SCREENS } from './email-screens'

// The Email section's router: the one page behind `/admin/email/[[...path]]`, inside the section's
// layout (./email-layout.tsx), which stays while people move between its screens. See ./main.tsx.
//
// Per request, and may wait for its data: the route file
// `src/app/(admin)/admin/email/[[...path]]/page.tsx` sets `instant = false` (see ./root-layout.tsx).
export function generateMetadata(props: RouterProps) {
  return routerMetadata(EMAIL_ROUTES, EMAIL_SCREENS, props)
}

export default function AdminEmailPage(props: RouterProps) {
  return <ScreenRouter routes={EMAIL_ROUTES} screens={EMAIL_SCREENS} {...props} />
}
