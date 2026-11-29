'use client'

import { usePathname } from 'next/navigation'
import React from 'react'

// With Cache Components on, Next keeps visited pages mounted but hidden (React <Activity>), so a page
// came back as it was left (a public form's "sent" message, a gallery's chosen photo). Keyed by the
// path, the page area is fresh on every navigation to another path, as before the switch. The path
// only, never the query string (the catalogue's filters keep their page). Same as the admin's
// RemountOnNavigate (src/components/admin), kept apart so the public site imports nothing from it.
export function RemountOnNavigate({ children }: { children: React.ReactNode }) {
  return <React.Fragment key={usePathname()}>{children}</React.Fragment>
}
