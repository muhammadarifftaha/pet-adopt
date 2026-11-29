import { PageHeader } from '#admin/components/admin/PageHeader'
import { requirePermissionPage } from '#admin/lib/admin/unwrap'

import { PageForm } from '#admin/components/admin/pages/PageForm'

export default async function NewPagePage() {
  await requirePermissionPage('pages:edit')
  return (
    <>
      <PageHeader title="New page" />
      <PageForm page={null} />
    </>
  )
}
