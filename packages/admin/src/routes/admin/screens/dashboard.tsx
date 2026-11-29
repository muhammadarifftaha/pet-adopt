import { can } from '@pet-adopt/plugin-sdk'
import Link from 'next/link'

import { RecentActivity } from '#admin/components/admin/activity/RecentActivity'
import { PageHeader } from '#admin/components/admin/PageHeader'
import { PluginWidgets } from '#admin/components/admin/PluginWidgets'
import { buttonVariants } from '@pet-adopt/ui/components/button'
import { Card, CardContent, CardHeader, CardTitle } from '@pet-adopt/ui/components/card'
import { requirePermissionPage, unwrap } from '#admin/lib/admin/unwrap'
import { PetStatus } from '@pet-adopt/core/lib/options'
import { adminPath, setupPath } from '@pet-adopt/core/lib/paths'
import { listMediaAction } from '@pet-adopt/core/server/actions/media'
import { listPagesAction } from '@pet-adopt/core/server/actions/pages'
import { listPetsAction } from '@pet-adopt/core/server/actions/pets'
import { isSetupDone } from '@pet-adopt/core/server/setup'
import { redirect } from 'next/navigation'

// Counts come from the list actions (there is no dedicated stats action): `limit: 1` keeps them cheap
// and `totalDocs` is the number that matches.
export default async function DashboardPage() {
  const user = await requirePermissionPage('pets:view')
  // The guided first-time setup until an admin finishes or skips it (src/server/setup.ts).
  if (can(user.role, 'settings:edit') && !(await isSetupDone())) redirect(setupPath())
  const [available, pending, adopted, pages, media] = await Promise.all([
    listPetsAction({ status: PetStatus.Available, limit: 1 }),
    listPetsAction({ status: PetStatus.Pending, limit: 1 }),
    listPetsAction({ status: PetStatus.Adopted, limit: 1 }),
    listPagesAction(),
    listMediaAction({ limit: 1 }),
  ])

  const stats = [
    { label: 'Available pets', value: unwrap(available).totalDocs },
    { label: 'Pending pets', value: unwrap(pending).totalDocs },
    { label: 'Adopted pets', value: unwrap(adopted).totalDocs },
    { label: 'Pages', value: unwrap(pages).length },
    { label: 'Images', value: unwrap(media).totalDocs },
  ]

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          <>
            {can(user.role, 'pets:edit') ? (
              <Link href={adminPath('pets/new')} className={buttonVariants()}>
                Add pet
              </Link>
            ) : null}
            {can(user.role, 'pages:edit') ? (
              <Link href={adminPath('pages/new')} className={buttonVariants({ variant: 'outline' })}>
                New page
              </Link>
            ) : null}
          </>
        }
      />
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {stats.map(({ label, value }) => (
          <li key={label}>
            <Card>
              <CardHeader>
                <CardTitle className="text-sm font-medium">{label}</CardTitle>
              </CardHeader>
              <CardContent className="text-3xl font-semibold">{value}</CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {can(user.role, 'activity:own') ? <RecentActivity /> : null}
      <PluginWidgets />
    </>
  )
}
