import { can } from '@pet-adopt/plugin-sdk'

import { ViewOnly, ViewOnlyNotice } from '#admin/components/admin/view-only'
import { PageHeader } from '#admin/components/admin/PageHeader'
import { UsersTable } from '#admin/components/admin/users/UsersTable'
import { requirePermissionPage, unwrap } from '#admin/lib/admin/unwrap'
import { DEMO_ACCOUNT, isDemo } from '@pet-adopt/core/lib/demo'
import { listUsersAction } from '@pet-adopt/core/server/actions/users'
import { MIN_PASSWORD_LENGTH } from '@pet-adopt/core/server/auth'

// Accounts that can sign in to the admin (admins only). The table and its dialogs are client
// components; every rule is enforced by the actions in src/server/actions/users.ts. In the demo, the
// shared demo account (everyone's own) keeps only Edit, for its name; the actions refuse the rest.
export default async function UsersPage() {
  const me = await requirePermissionPage('users:view')
  const users = unwrap(await listUsersAction())
  const demoAccountId = isDemo() ? (users.find((user) => user.email.toLowerCase() === DEMO_ACCOUNT.email)?.id ?? null) : null

  return (
    <>
      <PageHeader title="Users" />
      <ViewOnly value={!can(me.role, 'users:edit')}>
        <ViewOnlyNotice role={me.role} what="the users" />
        <UsersTable users={users} meId={me.id} minPasswordLength={MIN_PASSWORD_LENGTH} demoAccountId={demoAccountId} />
      </ViewOnly>
    </>
  )
}
