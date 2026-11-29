import { can } from '@pet-adopt/plugin-sdk'
import Link from 'next/link'

import { PagesTable } from '#admin/components/admin/pages/PagesTable'
import { EmptyState } from '#admin/components/admin/EmptyState'
import { PageHeader } from '#admin/components/admin/PageHeader'
import { buttonVariants } from '@pet-adopt/ui/components/button'
import { ViewOnly } from '#admin/components/admin/view-only'
import { requirePermissionPage, unwrap } from '#admin/lib/admin/unwrap'
import { adminPath } from '@pet-adopt/core/lib/paths'
import { getSettings } from '@pet-adopt/core/lib/queries'
import { resolveTheme } from '@pet-adopt/core/lib/theme'
import { listPagesAction } from '@pet-adopt/core/server/actions/pages'

export default async function PagesPage() {
  const user = await requirePermissionPage('pages:view')
  const canEdit = can(user.role, 'pages:edit')
  const [pages, settings] = await Promise.all([listPagesAction().then(unwrap), getSettings()])
  // Dark previews only when visitors can see the dark theme (Settings: light/dark toggle).
  const darkMode = resolveTheme(settings).allowModeToggle

  return (
    <>
      <PageHeader
        title="Pages"
        description="Open a row to preview the page and its saved versions. Archive a page to take it off the site; an archived page can be restored or deleted."
        actions={
          canEdit ? (
            <Link href={adminPath('pages/new')} className={buttonVariants()}>
              New page
            </Link>
          ) : null
        }
      />

      {pages.length === 0 ? (
        <EmptyState title="No pages yet">Create a page, then open the page builder to lay it out.</EmptyState>
      ) : (
        <ViewOnly value={!canEdit}>
          <PagesTable pages={pages} darkMode={darkMode} />
        </ViewOnly>
      )}
    </>
  )
}
