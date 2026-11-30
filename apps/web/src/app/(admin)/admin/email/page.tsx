import { can } from '@pet-adopt/plugin-sdk'

import { DemoNotice } from '@/components/admin/DemoNotice'
import { SendTestEmail } from '@/components/admin/plugins/SendTestEmail'
import { EmailSettingsForm } from '@/components/admin/settings/EmailSettingsForm'
import { ViewOnly, ViewOnlyNotice } from '@/components/admin/view-only'
import { requirePermissionPage, unwrap } from '@/lib/admin/unwrap'
import { isDemo } from '@/lib/demo'
import { getEmailSettingsAction } from '@/server/actions/email'

// Per request, and may wait for its data: see `instant` in the root layout.
export const instant = false

export const metadata = { title: 'Email' }

// Email > Sending: the built-in SMTP sender (src/server/email.ts). Admins and developers change it
// (`settings:edit`); audit sees it, never the password. The demo sends no email (getEmailSender is
// null there): the form is read-only with a note, and there is no test email.
export default async function EmailSettingsPage() {
  const user = await requirePermissionPage('settings:view')
  const view = unwrap(await getEmailSettingsAction())
  const demo = isDemo()
  const canEdit = can(user.role, 'settings:edit') && !demo

  return (
    <>
      <ViewOnly value={!canEdit}>
        {demo ? (
          <DemoNotice className="mb-4 max-w-3xl">Sending email is turned off in the demo, so these settings cannot be saved.</DemoNotice>
        ) : (
          <ViewOnlyNotice role={user.role} what="the email settings" />
        )}
        <EmailSettingsForm initial={view} />
      </ViewOnly>
      {canEdit ? (
        <section className="mt-8 max-w-3xl rounded-lg border p-4">
          {/* Uses whatever sends the site's email: this SMTP server, or an email plugin. */}
          <SendTestEmail defaultTo={user.email} disabled={!view.ready && !view.plugin?.ready} />
        </section>
      ) : null}
    </>
  )
}
