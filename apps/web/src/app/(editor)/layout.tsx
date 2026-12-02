// Puck's stylesheet without its first line, an @import of the Inter font from rsms.me: the two files
// are otherwise the same. The Content-Security-Policy refuses that host, so the import only logged
// an error on every builder page. The builders' font is set in editor.css, from this site's own files.
import '@puckeditor/core/no-external.css'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import React from 'react'

import { RemountOnNavigate } from '@/components/admin/RemountOnNavigate'
import { SiteDemoBanner } from '@/components/demo/SiteDemoBanner'
import { PRE_PAINT, ThemeStyle } from '@/components/site/ThemeStyle'
import { demoResetMinutes, isDemo } from '@/lib/demo'
import { getSettings, siteIcons } from '@/lib/queries'
import { EditorDemoMode } from '@/puck/demo-mode'
import { puckDarkCss, resolveTheme } from '@/lib/theme'
import { getSessionUser } from '@/server/session'
import { needsTwoFactorSetup } from '@/server/two-factor'

import '../(frontend)/fonts'
import '../(frontend)/styles.css'
import '../(frontend)/primitives.css'
import './editor.css'

// Cache Components: the builders and previews are drawn per request for the signed-in person and
// may wait for their data. Without this the build refuses them, because this layout reads the
// session first. It covers every page below; the pages repeat it only to keep `next dev` quiet.
export const instant = false

export async function generateMetadata(): Promise<Metadata> {
  return { icons: siteIcons(await getSettings()) }
}

export default async function EditorLayout({ children }: { children: React.ReactNode }) {
  // Each page checks who may see it. Someone whose role requires two-factor and who has not set it
  // up goes to the admin, which shows that setup instead.
  const user = await getSessionUser()
  if (user && (await needsTwoFactorSetup(user))) redirect('/admin')
  const settings = await getSettings()
  // The editor's own interface follows the owner's light/dark choice, like the admin: their saved
  // choice (the pre-paint script sets data-mode), else their system setting. Only when the site has
  // dark mode at all; otherwise the admin is light only, and so is this. See editor.css.
  const theme = resolveTheme(settings)
  const followMode = theme.allowModeToggle
  return (
    // suppressHydrationWarning: the pre-paint script may set data-mode before React hydrates.
    <html lang="en" data-follow-mode={followMode ? '' : undefined} suppressHydrationWarning>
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
