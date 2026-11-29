import { can } from '@pet-adopt/plugin-sdk'
import type { SearchParams } from 'nuqs/server'

import { MediaLibrary } from '#admin/components/admin/MediaLibrary'
import { PageHeader } from '#admin/components/admin/PageHeader'
import { ViewOnly } from '#admin/components/admin/view-only'
import { requirePermissionPage, unwrap } from '#admin/lib/admin/unwrap'
import { loadMediaSearchParams } from '#admin/lib/admin/media-search-params'
import { listMediaAction } from '@pet-adopt/core/server/actions/media'

// Like the pets list: the view lives in the URL (?search=&page=&perPage=, see
// src/lib/admin/media-search-params.ts).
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
