import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import React from 'react'

import { RemountOnNavigate } from '#admin/components/admin/RemountOnNavigate'
import { SiteDemoBanner } from '@pet-adopt/site/components/demo/SiteDemoBanner'
import { PRE_PAINT, ThemeStyle } from '@pet-adopt/site/components/site/ThemeStyle'
import { demoResetMinutes, isDemo } from '@pet-adopt/core/lib/demo'
import { adminPath } from '@pet-adopt/core/lib/paths'
import { getSettings, siteIcons } from '@pet-adopt/core/lib/queries'
import { EditorDemoMode } from '@pet-adopt/site/puck/demo-mode'
import { puckDarkCss, resolveTheme } from '@pet-adopt/core/lib/theme'
import { getSessionUser } from '@pet-adopt/core/server/session'
import { needsTwoFactorSetup } from '@pet-adopt/core/server/two-factor'

// The CSS (Puck's, the site's fonts and styles.css, editor.css) is imported by the route file
// `src/app/(editor)/layout.tsx`, in that order.

// Cache Components: the builders and previews are drawn per request for the signed-in person and
// may wait for their data. Without this the build refuses them, because this layout reads the
// session first. It covers every page below; the pages repeat it only to keep `next dev` quiet.
// The route file `src/app/(editor)/layout.tsx` sets `instant = false`.

export async function generateMetadata(): Promise<Metadata> {
  return { icons: siteIcons(await getSettings()) }
}

export default async function EditorLayout({ children }: { children: React.ReactNode }) {
  // Each page checks who may see it. Someone whose role requires two-factor and who has not set it
  // up goes to the admin, which shows that setup instead.
  const user = await getSessionUser()
  if (user && (await needsTwoFactorSetup(user))) redirect(adminPath())
  const settings = await getSettings()
  // The editor's own interface follows the owner's light/dark choice, like the admin: their saved
  // choice (the pre-paint script sets data-mode), else their system setting. Only when the site has
  // dark mode at all; otherwise the admin is light only, and so is this. See editor.css.
  const theme = resolveTheme(settings)
  const followMode = theme.allowModeToggle
  return (
    // suppressHydrationWarning: the pre-paint script may set data-mode before React hydrates.
    <html lang="en" data-follow-mode={followMode ? '' : undefined} suppressHydrationWarning>
      {/* Next's rule knows a root layout by its place under `app`; this is one, re-exported from there. */}
      {/* eslint-disable-next-line @next/next/no-head-element */}
      <head>
        {/* The blocks use the site's theme, light only; the canvas has its own "Dark preview" switch. */}
        <ThemeStyle settings={settings} lightOnly />
        {/* A constant string: nothing from the settings goes into it. */}
        {followMode ? <script dangerouslySetInnerHTML={{ __html: PRE_PAINT }} /> : null}
        {/* Puck's colours in dark mode, from the site theme's dark colours (validated values only). */}
        {followMode ? <style dangerouslySetInnerHTML={{ __html: puckDarkCss(theme) }} /> : null}
      </head>
      <body>
        {/* The public demo (PET_ADOPT_DEMO=1): a strip above the builder, which then fills the rest
            of the window; the previews drawn here leave it out (both in styles.css). */}
        {isDemo() ? <SiteDemoBanner resetMinutes={demoResetMinutes()} editor /> : null}
        {/* A fresh builder on every navigation, as before Cache Components (see RemountOnNavigate).
            Today nothing navigates between two editor addresses in the browser; this keeps it so. */}
        {/* The builders' own controls say what the demo turns off (uploads, Send test). */}
        <EditorDemoMode value={isDemo()}>
          <RemountOnNavigate>{children}</RemountOnNavigate>
        </EditorDemoMode>
      </body>
    </html>
  )
}
