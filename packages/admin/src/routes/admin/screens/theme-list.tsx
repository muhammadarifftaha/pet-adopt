import { can } from '@pet-adopt/plugin-sdk'

import { ViewOnly, ViewOnlyNotice } from '#admin/components/admin/view-only'
import { ThemeLibrary } from '#admin/components/admin/theme/ThemeLibrary'
import { PageHeader } from '#admin/components/admin/PageHeader'
import { requirePermissionPage, unwrap } from '#admin/lib/admin/unwrap'
import { listThemesAction } from '@pet-adopt/core/server/actions/themes'

// The look of the whole site: built-in presets and the owner's own themes (admin only).
export default async function ThemePage() {
  const user = await requirePermissionPage('theme:view')
  const { themes, activeThemeId, preset } = unwrap(await listThemesAction())
  return (
    <>
      <PageHeader
        title="Theme"
        description="Choose how the whole site looks. Use a built-in preset as it is, or make your own theme from one and change its colours, fonts and shapes."
      />
      <ViewOnly value={!can(user.role, 'theme:edit')}>
        <ViewOnlyNotice role={user.role} what="the themes" />
        <ThemeLibrary themes={themes} activeThemeId={activeThemeId} preset={preset} />
      </ViewOnly>
    </>
  )
}
