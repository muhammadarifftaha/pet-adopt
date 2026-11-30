import { can } from '@pet-adopt/plugin-sdk'

import { DemoNotice } from '@/components/admin/DemoNotice'
import { AuthProviders } from '@/components/admin/settings/AuthProviders'
import { ViewOnly, ViewOnlyNotice } from '@/components/admin/view-only'
import { requirePermissionPage, unwrap } from '@/lib/admin/unwrap'
import { isDemo } from '@/lib/demo'
import { listAuthProvidersAction } from '@/server/actions/auth-providers'

// Per request, and may wait for its data: see `instant` in the root layout.
export const instant = false

export const metadata = { title: 'Sign-in providers' }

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
