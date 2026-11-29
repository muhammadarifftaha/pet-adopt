import { PageHeader } from '#admin/components/admin/PageHeader'
import { PetTimelineUnsaved } from '#admin/components/admin/pets/timeline/PetTimeline'
import { requirePermissionPage } from '#admin/lib/admin/unwrap'
import { siteCountryCode } from '@pet-adopt/core/lib/places'
import { getSettings } from '@pet-adopt/core/server/settings'

import { PetForm } from '#admin/components/admin/pets/PetForm'

export default async function NewPetPage() {
  // First, like every admin page: the session lookup reads the request before the database.
  await requirePermissionPage('pets:edit')
  const settings = await getSettings()
  const { siteName } = settings

  return (
    <>
      <PageHeader title="Add pet" />
      <PetForm pet={null} siteName={siteName} siteCountry={siteCountryCode(settings)} timeline={<PetTimelineUnsaved />} />
    </>
  )
}
