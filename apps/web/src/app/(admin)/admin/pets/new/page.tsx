import { PageHeader } from '@/components/admin/PageHeader'
import { PetTimelineUnsaved } from '@/components/admin/pets/timeline/PetTimeline'
import { requirePermissionPage } from '@/lib/admin/unwrap'
import { siteCountryCode } from '@/lib/places'
import { getSettings } from '@/server/settings'

import { PetForm } from '../PetForm'

// Per request, and may wait for its data: see `instant` in the root layout.
export const instant = false

export const metadata = { title: 'Add pet' }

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
