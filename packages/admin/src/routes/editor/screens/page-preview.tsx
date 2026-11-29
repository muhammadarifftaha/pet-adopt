import { can } from '@pet-adopt/plugin-sdk'
import type { Data } from '@puckeditor/core'
import { notFound, redirect } from 'next/navigation'
import React from 'react'

import { BuilderContent } from '@pet-adopt/site/components/site/BuilderContent'
import { unwrap } from '#admin/lib/admin/unwrap'
import { adminPath, editorPath, loginPath } from '@pet-adopt/core/lib/paths'
import { getPetPagePreview, getSettings } from '@pet-adopt/core/lib/queries'
import { forcedModeCss, resolveTheme } from '@pet-adopt/core/lib/theme'
import { listPetChoicesAction } from '@pet-adopt/core/puck/actions'
import { isPuckData, PET_PAGE_SLUG } from '@pet-adopt/core/puck/data'
import { getPageById, getPageVersionData } from '@pet-adopt/core/server/pages'
import { getSessionUser } from '@pet-adopt/core/server/session'

// A signed-in preview of a page's layout, in the site's own styles (the editor layout loads them):
//   /edit/3/preview             the latest draft (or what is live, if it was never edited)
//   /edit/3/preview?version=7   saved version 7
//   ...&mode=dark               in the theme's dark colours (the editor layout is light only)
//   ...&pet=12                  the Pet page template drawn for pet 12 (default: the newest visible pet)
// The admin pages table shows it in a small iframe. Drawn per request for the signed-in person (it
// reads the session before the page), never indexed. The draft itself is never handed to a cached
// read: blocks fetch their pets and plugin data through the cached public reads, by id and options.
// Its title is in the route table (src/lib/admin/route-table.ts); never indexed (../main.tsx).
// Per request, and may wait for its data: the route file `src/app/(editor)/edit/[[...path]]/page.tsx`
// sets `instant = false` (see `instant` in the root layout).

type Args = {
  params: Promise<{ id: string }>
  searchParams: Promise<{ version?: string | string[]; mode?: string | string[]; pet?: string | string[] }>
}

export default async function PreviewPage({ params, searchParams }: Args) {
  const [{ id }, { version, mode, pet: petParam }] = await Promise.all([params, searchParams])
  const pageId = Number(id)
  if (!Number.isSafeInteger(pageId) || pageId < 1) notFound()

  const user = await getSessionUser()
  if (!user) redirect(loginPath(editorPath(`${pageId}/preview`)))
  if (!can(user.role, 'pages:view')) redirect(adminPath())

  const page = await getPageById(pageId)
  if (!page) notFound()

  let data: unknown
  if (version !== undefined) {
    const number = typeof version === 'string' && /^\d{1,9}$/.test(version) ? Number(version) : NaN
    if (!Number.isSafeInteger(number)) notFound()
    data = await getPageVersionData(pageId, number)
  } else {
    data = isPuckData(page.puckDraft) ? page.puckDraft : page.puckPublished
  }

  // A fixed constant from validated theme values (see themeCss), so it is safe to inline.
  const darkStyle =
    mode === 'dark' ? <style dangerouslySetInnerHTML={{ __html: forcedModeCss(resolveTheme(await getSettings()), 'dark') }} /> : null

  if (!isPuckData(data)) {
    return (
      <main style={{ padding: '2rem', fontFamily: 'system-ui, sans-serif' }}>
        {darkStyle}
        <p>This page has no layout yet. Open the page builder to add blocks.</p>
      </main>
    )
  }
  // The Pet page template is drawn for a pet, like on the site.
  let pet = undefined
  if (page.slug === PET_PAGE_SLUG) {
    const asked = typeof petParam === 'string' && /^\d{1,9}$/.test(petParam) ? Number(petParam) : null
    const choices = asked === null ? unwrap(await listPetChoicesAction()) : []
    const petId = asked ?? (choices.find((choice) => !choice.note) ?? choices[0])?.id
    pet = petId ? ((await getPetPagePreview(petId)) ?? undefined) : undefined
  }
  return (
    <main>
      {darkStyle}
      <BuilderContent data={data as Data} title={pet?.name ?? page.title} pet={pet} />
    </main>
  )
}
