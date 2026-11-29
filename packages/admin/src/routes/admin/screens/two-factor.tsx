import { can } from '@pet-adopt/plugin-sdk'

import { DemoNotice } from '#admin/components/admin/DemoNotice'
import { TwoFactorRoles } from '#admin/components/admin/users/TwoFactorRoles'
import { ViewOnly, ViewOnlyNotice } from '#admin/components/admin/view-only'
import { requirePermissionPage, unwrap } from '#admin/lib/admin/unwrap'
import { isDemo } from '@pet-adopt/core/lib/demo'
import { getTwoFactorRolesAction } from '@pet-adopt/core/server/actions/two-factor'

// Authentication > Two-factor: which roles must use two-factor sign-in. Admins change it; audit
// views it. Each person sets up their own on the Account page; an admin turns it off for someone
// who lost their phone on the Users screen. In the demo the screen is read-only, with a note (every
// visitor shares one account, and the action refuses).
export default async function TwoFactorSettingsPage() {
  const me = await requirePermissionPage('users:view')
  const roles = unwrap(await getTwoFactorRolesAction())
  const demo = isDemo()

  return (
    <ViewOnly value={demo || !can(me.role, 'users:edit')}>
      {demo ? (
        <DemoNotice className="mb-4 max-w-2xl" what="Requiring two-factor sign-in" why="every visitor shares one account" />
      ) : (
        <ViewOnlyNotice role={me.role} what="the sign-in rules" />
      )}
      <div className="max-w-2xl">
        <TwoFactorRoles roles={roles} meRole={me.role} meEnabled={me.twoFactorEnabled} />
      </div>
    </ViewOnly>
  )
}
