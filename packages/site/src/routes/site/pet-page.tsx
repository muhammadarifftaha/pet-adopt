import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import React from 'react'

import { BuilderContent } from '#site/components/site/BuilderContent'
import { SPECIES, labelFor } from '@pet-adopt/core/lib/options'
import { petPath, petsPath } from '@pet-adopt/core/lib/paths'
import { petSeo } from '@pet-adopt/core/lib/pet-seo'
import { getPetBySlug, getPetPage, getPublishedPage, getSettings, onePetSlug } from '@pet-adopt/core/lib/queries'
import { jsonLd, pageMetadata, petBreadcrumbsLd } from '@pet-adopt/core/lib/seo'
import { DEFAULT_PET_PAGE_DATA, isPuckData, PET_PAGE_SLUG } from '@pet-adopt/core/puck/data'

// Rendered on a pet's first visit, then cached, as `revalidate = 60` did: that first request waits
// for the complete page, gets the real status (404 for an unknown pet) and is stored and sent with
// `s-maxage`. The price: everything this page, its metadata and the (frontend) layout read must come
// from the cached functions in src/lib/queries.ts. One uncached query, headers(), or new Date()
// outside them is a 500 for every real pet at run time, and <Suspense> does not excuse it here.
// The route file, src/app/(frontend)/pets/[slug]/page.tsx, sets `ensureStatic = 'navigation'`.

// params is awaited at the top on purpose: a <Suspense> or loading.tsx above notFound() would answer
// 200 to link-preview bots and Bing for an unknown pet. The route file sets `instant = false`, which
// allows that, and keeps `next dev` quiet. Keep both exports there: with generateStaticParams, params
// at the top and neither of them, the route builds and works, then answers 500 for every pet after the
// first revalidatePath('/', 'layout').

/** Never a real pet: slugs are lower-case letters, digits and dashes (SLUG_PATTERN). */
const NO_SLUG = '__none__'

// Cache Components refuses an empty list. One real pet when the database answers, so the build checks
// a real page; with no database, an address that can never exist, which the page turns into a 404.
// Every other pet is rendered on its first visit.
export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return [{ slug: (await onePetSlug()) ?? NO_SLUG }]
}

type Args = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { slug } = await params
  const [pet, settings] = await Promise.all([getPetBySlug(slug), getSettings()])
  if (!pet) return {}
  // Owners can override the search and share text and image per pet (SEO tab); otherwise build them.
  const image = pet.seo?.image ?? pet.photos?.[0] ?? null
  // The same fallbacks the admin's "Search and sharing" preview shows (src/lib/pet-seo.ts).
  const { title, description } = petSeo({
    name: pet.name,
    status: pet.status,
    speciesLabel: labelFor(SPECIES, pet.species),
    breed: pet.breed,
    ageDescription: pet.ageDescription,
    location: pet.location,
    seoTitle: pet.seo?.title,
    seoDescription: pet.seo?.description,
  })
  return pageMetadata({
    path: petPath(pet.slug),
    siteName: settings.siteName,
    title,
    description,
    image,
    // Unlisted pets are for people with the link, not for search engines.
    robots: pet.unlisted ? 'noindex' : 'index',
  })
}

// A pet's page: the Pet page template (system page "pet-page", edited in the page builder with the
// pet blocks, src/puck/pet-page-config.tsx) drawn for this pet; its built-in layout until the owners
// publish one. The status notice is automatic, not a block (agreed with the owner).
export default async function PetPage({ params }: Args) {
  const { slug } = await params
  const [pet, template, petsPage] = await Promise.all([getPetPage(slug), getPublishedPage(PET_PAGE_SLUG), getPublishedPage('pets')])
  if (!pet) notFound()
  const data = template && isPuckData(template.puckData) ? template.puckData : DEFAULT_PET_PAGE_DATA

  return (
    <>
      {/* Structured data (JSON, not run as a script): Home › Pets › this pet in search results. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(petBreadcrumbsLd(petsPage?.title || 'Adoptable pets', pet)) }} />
      <div className="container pet-page-top">
        <Link href={petsPath()} className="link-more">
          ← All pets
        </Link>
        {pet.status === 'adopted' ? (
          <p className="notice pet-status-notice">{pet.name} has found a home. Have a look at the other pets below.</p>
        ) : pet.status === 'pending' ? (
          <p className="notice pet-status-notice">{pet.name}’s adoption is pending. Message us if you are interested: plans sometimes change.</p>
        ) : null}
      </div>
      <BuilderContent data={data} title={pet.name} pet={pet} />
    </>
  )
}
