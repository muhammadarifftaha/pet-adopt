import { can } from '@pet-adopt/plugin-sdk'
import type { SearchParams } from 'nuqs/server'

import { MediaLibrary } from '@/components/admin/MediaLibrary'
import { PageHeader } from '@/components/admin/PageHeader'
import { ViewOnly } from '@/components/admin/view-only'
import { requirePermissionPage, unwrap } from '@/lib/admin/unwrap'
import { listMediaAction } from '@/server/actions/media'

import { loadMediaSearchParams } from './search-params'

// Per request, and may wait for its data: see `instant` in the root layout.
export const instant = false

export const metadata = { title: 'Media' }

// Like the pets list: the view lives in the URL (?search=&page=&perPage=, see ./search-params.ts).
// This server component only loads the first render, the URL as it was when the page opened and
// the images for it. After that MediaLibrary changes the URL without asking the server and fetches
// and caches the images with SWR.
export default async function MediaPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const user = await requirePermissionPage('media:view')
  const filters = await loadMediaSearchParams(searchParams)
  const initialData = unwrap(await listMediaAction({ search: filters.search || undefined, page: filters.page, limit: filters.perPage }))

  return (
    <>
      <PageHeader title="Media" description="Every image used on the site: pet photos, page images, the logo and the site icon." />
      <ViewOnly value={!can(user.role, 'media:edit')}>
        <MediaLibrary initialFilters={filters} initialData={initialData} />
      </ViewOnly>
    </>
  )
}
