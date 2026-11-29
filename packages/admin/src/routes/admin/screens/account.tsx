import { redirect } from 'next/navigation'

import { PageHeader } from '#admin/components/admin/PageHeader'
import { ConnectedProviders } from '#admin/components/admin/account/ConnectedProviders'
import { DeleteAccountCard } from '#admin/components/admin/account/DeleteAccountCard'
import { EmailCard } from '#admin/components/admin/account/EmailCard'
import { ProfilePicture } from '#admin/components/admin/account/ProfilePicture'
import { TwoFactorCard } from '#admin/components/admin/two-factor/TwoFactorCard'
import { errorCode, providerConnectError } from '#admin/lib/auth-provider-errors'
import { getMyProvidersAction } from '@pet-adopt/core/server/actions/auth-providers'
import { getEmailChangeStatusAction } from '@pet-adopt/core/server/actions/email-change'
import { unwrap } from '#admin/lib/admin/unwrap'
import { loginPath } from '@pet-adopt/core/lib/paths'
import { getSettings } from '@pet-adopt/core/lib/queries'
import { getTwoFactorStatusAction } from '@pet-adopt/core/server/actions/two-factor'
import { MIN_PASSWORD_LENGTH } from '@pet-adopt/core/server/auth'
import { getSessionUser } from '@pet-adopt/core/server/session'
import { DELETION_GRACE_DAYS, isLastActiveAdmin } from '@pet-adopt/core/server/users'

import { AccountForms } from '#admin/components/admin/account/AccountForms'

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ connected?: string | string[]; error?: string | string[] }> }) {
  const user = await getSessionUser()
  if (!user) redirect(loginPath())

  const [status, settings, providers, query, emailStatus, lastAdmin] = await Promise.all([
    getTwoFactorStatusAction().then(unwrap),
    getSettings(),
    getMyProvidersAction().then((result) => (result.ok ? result.data : [])),
    searchParams,
    getEmailChangeStatusAction().then(unwrap),
    isLastActiveAdmin(user.id),
  ])
  // Back from connecting a provider: ?connected=<slug>, or ?error=<code> from Better Auth.
  const failed = errorCode(query.error)
  const connected = providers.find((provider) => provider.slug === query.connected && provider.connected)
  const notice = failed
    ? { text: providerConnectError(failed), isError: true }
    : connected
      ? { text: `${connected.name} is connected. You can now sign in with it.`, isError: false }
      : null
  return (
    <>
      <PageHeader title="Account" description={user.email} />
      <div className="flex max-w-2xl flex-col gap-6">
        <ProfilePicture user={user} />
        <AccountForms user={user} minPasswordLength={MIN_PASSWORD_LENGTH} />
        <EmailCard user={user} status={emailStatus} />
        <TwoFactorCard status={status} siteName={settings.siteName} />
        <ConnectedProviders providers={providers} notice={notice} />
        <DeleteAccountCard user={user} graceDays={DELETION_GRACE_DAYS} lastAdmin={lastAdmin} />
      </div>
    </>
  )
}
