import { redirect } from 'next/navigation'
import React from 'react'

import { AdminShell } from '#admin/components/admin/AdminShell'
import { DemoMode } from '#admin/components/admin/demo-mode'
import { EmailConfirmBanner } from '#admin/components/admin/EmailConfirmBanner'
import { isDemo } from '@pet-adopt/core/lib/demo'
import { loginPath } from '@pet-adopt/core/lib/paths'
import { needsEmailConfirmation } from '@pet-adopt/core/server/email-change'
import { getSessionUser } from '@pet-adopt/core/server/session'

// The frame for every screen under /admin. The root (admin) layout already redirects signed-out
// visitors; this one needs the user for the menu and role-based navigation.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser()
  if (!user) redirect(loginPath())
  // Not confirmed their email while the site can send email: a banner, and changes are refused.
  const banner = (await needsEmailConfirmation(user)) ? <EmailConfirmBanner email={user.email} /> : null
  return (
    // The public demo: client components below draw a DemoNotice where a control is turned off.
    <DemoMode value={isDemo()}>
      <AdminShell user={user} banner={banner}>
        {children}
      </AdminShell>
    </DemoMode>
  )
}
