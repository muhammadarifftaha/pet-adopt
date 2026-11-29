import { PageHeader } from '@/components/admin/PageHeader'
import { requirePermissionPage } from '@/lib/admin/unwrap'

import { PageForm } from '../PageForm'

// Per request, and may wait for its data: see `instant` in the root layout.
export const instant = false

export const metadata = { title: 'New page' }

export default async function NewPagePage() {
  await requirePermissionPage('pages:edit')
  return (
    <>
      <PageHeader title="New page" />
      <PageForm page={null} />
    </>
  )
}
