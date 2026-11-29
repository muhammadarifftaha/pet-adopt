import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import React from 'react'

import { BuilderContent } from '#site/components/site/BuilderContent'
import { sitePath } from '@pet-adopt/core/lib/paths'
import { getPublishedPage, getSettings, oneBuilderPageSlug } from '@pet-adopt/core/lib/queries'
import { pageMetadata } from '@pet-adopt/core/lib/seo'
import { isPuckData, PET_PAGE_SLUG } from '@pet-adopt/core/puck/data'

// Rendered on a page's first visit, then cached, as `revalidate = 60` did: that first request waits
// for the complete page, gets the real status (404 for an unknown address) and is stored and sent
// with `s-maxage`. The price: everything this page, its metadata and the (frontend) layout read must
// come from the cached functions in src/lib/queries.ts. One uncached query, headers(), or new Date()
// outside them is a 500 for every real page at run time, and <Suspense> does not excuse it here.
// The route file, src/app/(frontend)/[slug]/page.tsx, sets `ensureStatic = 'navigation'`.

// params is awaited at the top on purpose: a <Suspense> or loading.tsx above notFound() would answer
// 200 to link-preview bots and Bing for an unknown address. The route file sets `instant = false`,
// which allows that, and keeps `next dev` quiet. Keep both exports there: with generateStaticParams,
// params at the top and neither of them, the route builds and works, then answers 500 for every page
// after the first revalidatePath('/', 'layout').

/** Never a real page: slugs are lower-case letters, digits and dashes (SLUG_PATTERN). */
const NO_SLUG = '__none__'

// Cache Components refuses an empty list. One live page when the database answers (not the homepage,
// the Pets page or the Pet page template, which this route does not draw), so the build checks a real
// page; with no database, an address that can never exist, which the page turns into a 404. Every
// other page is rendered on its first visit.
export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return [{ slug: (await oneBuilderPageSlug()) ?? NO_SLUG }]
}

type Args = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { slug } = await params
  // The Pet page template draws /pets/<slug>; it has no address of its own.
  if (slug === PET_PAGE_SLUG) return {}
  const [page, settings] = await Promise.all([getPublishedPage(slug), getSettings()])
  if (!page) return {}
  return pageMetadata({ path: sitePath(page.slug), siteName: settings.siteName, title: page.title, description: page.seo?.description, image: page.seo?.image })
}

export default async function BuilderPage({ params }: Args) {
  const { slug } = await params
  if (slug === 'home') redirect(sitePath())
  if (slug === PET_PAGE_SLUG) notFound()
  const page = await getPublishedPage(slug)
  if (!page || !isPuckData(page.puckData)) notFound()
  return <BuilderContent data={page.puckData} title={page.title} />
}
