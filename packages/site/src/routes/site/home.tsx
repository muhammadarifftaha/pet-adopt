import type { Metadata } from 'next'
import React from 'react'

import { BuilderContent } from '#site/components/site/BuilderContent'
import { sitePath } from '@pet-adopt/core/lib/paths'
import { getPublishedPage, getSettings } from '@pet-adopt/core/lib/queries'
import { jsonLd, organizationLd, pageMetadata } from '@pet-adopt/core/lib/seo'
import { DEFAULT_HOME_DATA, isPuckData } from '@pet-adopt/core/puck/data'

// Static: rendered at build, then kept fresh by the cached reads it uses. After a minute the next visit
// starts a refresh in the background (stale-while-revalidate); saving a page, pet or setting refreshes
// it at once (safeRevalidate in src/lib/revalidate.ts).
// `ensureStatic` is a guard: the build fails if anything this page, its metadata or the (frontend)
// layout reads stops being cached (an uncached query, headers(), new Date() outside a cached function).
// The route file, src/app/(frontend)/page.tsx, sets `ensureStatic = 'navigation'`.

// The homepage's own search description and share image (Page settings), else the site's tagline;
// its title is the site's name as it is.
export async function generateMetadata(): Promise<Metadata> {
  const [page, settings] = await Promise.all([getPublishedPage('home'), getSettings()])
  return pageMetadata({
    path: sitePath(),
    siteName: settings.siteName,
    title: settings.siteName,
    absoluteTitle: true,
    description: page?.seo?.description || settings.tagline,
    image: page?.seo?.image,
  })
}

export default async function HomePage() {
  const page = await getPublishedPage('home')
  const data = page && isPuckData(page.puckData) ? page.puckData : DEFAULT_HOME_DATA
  const settings = await getSettings()
  const title = page?.title ?? settings.siteName
  return (
    <>
      {/* Structured data (JSON, not run as a script): who runs the site, for search results. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(organizationLd(settings)) }} />
      <BuilderContent data={data} title={title} />
    </>
  )
}
