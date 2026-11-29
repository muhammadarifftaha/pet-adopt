import { accessOf, accessPermission, can } from '@pet-adopt/plugin-sdk'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { PageHeader } from '#admin/components/admin/PageHeader'
import { PluginNotReady } from '#admin/components/admin/plugins/PluginNotReady'
import { PluginOverview } from '#admin/components/admin/plugins/PluginOverview'
import type { RouteParams } from '#admin/lib/admin/route-table'
import { adminPath, loginPath } from '@pet-adopt/core/lib/paths'
import { findPluginScreen, getPluginInfo } from '@pet-adopt/core/plugins/registry'
import { getPluginStorageStatusFor } from '@pet-adopt/core/plugins/storage'
import { getSessionUser } from '@pet-adopt/core/server/session'

type Props = {
  params: Promise<{ plugin: string; path?: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

// Next cannot add routes while it runs, so every plugin screen is served by this one screen, behind
// the admin's catch-all route (pattern `plugins/[plugin]/[[...path]]` in src/lib/admin/route-table.ts).
// `findPluginScreen` matches the URL against the screens declared in `pet-adopt.config.ts`. Every
// plugin has a page: a plugin without a home screen of its own (`path: ''`) gets the built-in
// overview at /admin/plugins/<name>, for roles with `plugins:view` (admins and developers; audit
// views it), as it shows how the plugin is set up.

/** The built-in overview applies at a plugin's root when the plugin declares no home screen. */
function overviewFor(plugin: string, path: string[]) {
  if (path.length) return null
  const info = getPluginInfo(plugin)
  return info && !info.hasOwnHome ? info : null
}

/** The tab's title: the route table has none for plugin screens, so the admin's router asks here. */
export function screenMetadata(params: RouteParams): Metadata {
  const plugin = typeof params.plugin === 'string' ? params.plugin : ''
  const path = Array.isArray(params.path) ? params.path : []
  const match = findPluginScreen(plugin, path)
  return { title: match?.screen.title ?? overviewFor(plugin, path)?.title ?? 'Not found' }
}

export default async function PluginScreenPage({ params, searchParams }: Props) {
  const { plugin, path = [] } = await params
  const match = findPluginScreen(plugin, path)
  const overview = match ? null : overviewFor(plugin, path)
  if (!match && !overview) notFound()

  const user = await getSessionUser()
  if (!user) redirect(loginPath())

  // A plugin with tables of its own that `pnpm migrate` has not set up yet: say so instead of
  // rendering a screen that would fail on a missing table.
  const storage = await getPluginStorageStatusFor(plugin)
  const notReady = storage && !storage.ready ? <PluginNotReady status={storage} user={user} /> : null

  if (overview) {
    if (!can(user.role, 'plugins:view')) redirect(adminPath())
    return (
      <>
        <PageHeader title={overview.title} />
        {notReady ? <div className="mb-6">{notReady}</div> : null}
        <PluginOverview info={overview} user={user} />
      </>
    )
  }

  // The menu hides screens a role cannot open, but the URL still works, so check here too.
  if (!can(user.role, accessPermission(accessOf(match!.screen), 'view'))) redirect(adminPath())
  const Screen = match!.screen.component
  return (
    <>
      <PageHeader title={match!.screen.title} />
      {notReady ?? <Screen user={user} params={match!.params} searchParams={await searchParams} />}
    </>
  )
}
