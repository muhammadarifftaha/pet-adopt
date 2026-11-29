import type { Metadata } from 'next'

import { EDITOR_ROUTES } from '#admin/lib/admin/route-table'
import { routerMetadata, ScreenRouter, type RouterProps } from '#admin/lib/admin/screen-router'

import { EDITOR_SCREENS } from './screens'

// The one page behind `/edit/[[...path]]`: the page builder, the email builder and the signed-in
// previews. The address is matched against EDITOR_ROUTES and that screen's module is drawn; each
// screen does its own checks (id, session, permission) in its own order. An address no pattern
// matches is `notFound()`.
// Per request, and may wait for its data: the route file `src/app/(editor)/edit/[[...path]]/page.tsx`
// sets `instant = false` (see `instant` in the root layout).

// Every builder and preview is for the team only: never indexed. (Each page said so itself before.)
const NEVER_INDEXED: Metadata = { robots: { index: false, follow: false } }

export function generateMetadata(props: RouterProps) {
  return routerMetadata(EDITOR_ROUTES, EDITOR_SCREENS, props, NEVER_INDEXED)
}

export default function EditorMainPage(props: RouterProps) {
  return <ScreenRouter routes={EDITOR_ROUTES} screens={EDITOR_SCREENS} {...props} />
}
