import { accessPermission, can, host, type PluginUser } from '@pet-adopt/plugin-sdk'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@pet-adopt/ui/components/card'
import { FiInfo } from 'react-icons/fi'

import { getCaptchaSettings } from '../captcha'
import { SpamProtectionForm } from './SpamProtectionForm'

// Spam protection for public forms (captcha with the owner's own keys): admins and developers
// change it, audit views it (the screen's access level is `admin`).
//
// The public demo (host().isDemo()) has no spam protection: its actions refuse and forms never show
// a captcha (src/captcha.ts), so the screen explains instead of offering a form that cannot be saved.
export async function SpamProtection({ user }: { user: PluginUser }) {
  if (host().isDemo()) return <SpamProtectionInDemo />
  const settings = await getCaptchaSettings()
  return <SpamProtectionForm initial={settings} canEdit={can(user.role, accessPermission('admin', 'edit'))} timeZone={await host().timeZone()} />
}

function SpamProtectionInDemo() {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Spam protection</CardTitle>
          <CardDescription>
            A check from a captcha service before a form is sent, with your own keys from that service. Forms also have a hidden spam trap and
            sending limits either way.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* The same look as the admin's own demo notices (plugins cannot import the app's). */}
          <p className="flex items-start gap-2 rounded-md border bg-muted px-3 py-2 text-sm">
            <FiInfo aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>Spam protection is turned off in the demo: every visitor would get the captcha one of them set up.</span>
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
