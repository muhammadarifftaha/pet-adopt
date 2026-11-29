import { can } from '@pet-adopt/plugin-sdk'

import { DemoNotice } from '#admin/components/admin/DemoNotice'
import { AuthProviders } from '#admin/components/admin/settings/AuthProviders'
import { ViewOnly, ViewOnlyNotice } from '#admin/components/admin/view-only'
import { requirePermissionPage, unwrap } from '#admin/lib/admin/unwrap'
import { isDemo } from '@pet-adopt/core/lib/demo'
import { listAuthProvidersAction } from '@pet-adopt/core/server/actions/auth-providers'

// Authentication > Sign-in providers (OAuth 2 / OpenID Connect). Admins change them; audit views.
// In the demo the screen is read-only, with a note (the server would connect to addresses visitors
// type, and the actions refuse).
export default async function SignInProvidersPage() {
  const me = await requirePermissionPage('users:view')
  const providers = unwrap(await listAuthProvidersAction())
  const demo = isDemo()

  return (
    <ViewOnly value={demo || !can(me.role, 'users:edit')}>
      {demo ? (
        <DemoNotice className="mb-4 max-w-3xl" what="Adding sign-in providers" why="it connects to no outside services" />
      ) : (
        <ViewOnlyNotice role={me.role} what="the sign-in providers" />
      )}
      <AuthProviders providers={providers} />
    </ViewOnly>
  )
}
