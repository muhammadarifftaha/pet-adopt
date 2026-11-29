import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import React from 'react'

import { SiteDemoBanner } from '#site/components/demo/SiteDemoBanner'
import { RemountOnNavigate } from '#site/components/site/RemountOnNavigate'
import { SmartLink } from '#site/components/site/SmartLink'
import { SocialLinks } from '#site/components/site/SocialIcons'
import { ThemeStyle } from '#site/components/site/ThemeStyle'
import { ThemeToggle } from '#site/components/site/ThemeToggle'
import { WhatsAppButton } from '#site/components/site/WhatsAppButton'
import { demoResetMinutes, isDemo } from '@pet-adopt/core/lib/demo'
import { petsPath, sitePath } from '@pet-adopt/core/lib/paths'
import { getPrivacyPolicy, getSettings, mediaOf, siteIcons } from '@pet-adopt/core/lib/queries'
import { robotsFor } from '@pet-adopt/core/lib/seo'
import { fillMessage } from '@pet-adopt/core/lib/whatsapp'

// The CSS is imported by the route file (src/app/(frontend)/layout.tsx), in this order:
// @pet-adopt/ui/globals.css, ./fonts, ./styles.css. styles.css comes after globals.css on purpose:
// this plain CSS is unlayered, so it wins over Tailwind's base.

const serverURL = process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000'

// The homepage, pet pages and builder pages set `ensureStatic = 'navigation'`, which covers this
// layout too: it and its metadata may read only cached functions from src/lib/queries.ts and
// environment values. An uncached query, headers(), cookies() or new Date() here breaks every one of
// those pages. No segment config on the layout itself (its route file, src/app/(frontend)/layout.tsx,
// sets none): /pets reads searchParams, which `ensureStatic` forbids.

export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings()
  return {
    metadataBase: new URL(serverURL),
    title: { default: settings.siteName, template: `%s | ${settings.siteName}` },
    description: settings.tagline ?? undefined,
    openGraph: { siteName: settings.siteName, type: 'website' },
    // Pages with their own metadata repeat this (pageMetadata in src/lib/seo.ts): a preview or
    // staging copy of the site is never indexed.
    robots: robotsFor(),
    icons: siteIcons(settings),
  }
}

export default async function FrontendLayout({ children }: { children: React.ReactNode }) {
  const [settings, privacy] = await Promise.all([getSettings(), getPrivacyPolicy()])
  const logo = mediaOf(settings.logo)
  const nav = settings.nav?.length
    ? settings.nav
    : [
        { label: 'Pets', href: petsPath() },
      ]

  return (
    // suppressHydrationWarning: a small script may set data-mode on <html> (the visitor's saved
    // light/dark choice) before React loads.
    <html lang="en" suppressHydrationWarning>
      {/* A root layout of the App Router draws <head> itself. The lint rule is meant for the Pages
          Router and only skips files under src/app, where this body used to be. */}
      {/* eslint-disable-next-line @next/next/no-head-element */}
      <head>
        <ThemeStyle settings={settings} />
      </head>
      <body>
        {/* The public demo (PET_ADOPT_DEMO=1) says so above everything. An environment value, so
            it is allowed here (see the note above) and baked into pages built with the switch on. */}
        {isDemo() ? <SiteDemoBanner resetMinutes={demoResetMinutes()} /> : null}
        <header className="site-header">
          <div className="container header-inner">
            <Link href={sitePath()} className="brand">
              {logo ? <Image src={logo.url} alt={logo.alt || settings.siteName} width={40} height={40} className="brand-logo" /> : null}
              <span>{settings.siteName}</span>
            </Link>
            <nav className="nav">
              {nav.map((item, i) => (
                <SmartLink key={`${item.href}-${i}`} href={item.href}>
                  {item.label}
                </SmartLink>
              ))}
              {settings.allowModeToggle !== false && <ThemeToggle />}
              <WhatsAppButton
                phone={settings.whatsappNumber}
                message={fillMessage(settings.whatsappMessage, null)}
                label="WhatsApp"
                className="btn-small"
              />
            </nav>
          </div>
        </header>
        <main>
          <RemountOnNavigate>{children}</RemountOnNavigate>
        </main>
        <footer className="site-footer">
          <div className="container footer-inner">
            <div>
              <strong>{settings.siteName}</strong>
              {settings.footerText && <p className="pre-line">{settings.footerText}</p>}
              {privacy ? (
                <p className="footer-links">
                  <Link href={privacy.href}>{privacy.title}</Link>
                </p>
              ) : null}
            </div>
            <SocialLinks items={settings.socials} />
          </div>
        </footer>
      </body>
    </html>
  )
}
