import type { Metadata } from "next";
import { redirect } from "next/navigation";
import React from "react";

import { DemoBanner } from "@pet-adopt/site/components/demo/DemoBanner";
import { ThemeStyle } from "@pet-adopt/site/components/site/ThemeStyle";
import { demoResetMinutes, isDemo } from "@pet-adopt/core/lib/demo";
import { getSettings, siteIcons } from "@pet-adopt/core/lib/queries";
import { getSessionUser } from "@pet-adopt/core/server/session";
import { needsTwoFactorSetup } from "@pet-adopt/core/server/two-factor";
import { TwoFactorRequired } from "#admin/components/admin/two-factor/TwoFactorRequired";
import Providers from "#admin/components/admin/AdminProviders";
import { loginPath } from "@pet-adopt/core/lib/paths";

// The CSS is imported by the route file (src/app/(admin)/layout.tsx), in this order: Tailwind and
// the shadcn tokens, bridged to the site theme (see the notes in globals.css), then the self-hosted
// fonts (the theme decides which one is used).
// Do NOT import the public site's styles.css (src/routes/site/styles.css) there: it is unlayered
// plain CSS, so it would beat Tailwind's utilities (for example the link colour) and fight with the
// shadcn components.

// Cache Components: every admin screen is drawn per request for the signed-in person and may wait
// for its data (no static shell, no loading skeleton). Without this the build refuses the routes,
// because this layout reads the session before anything else. The route file
// `src/app/(admin)/layout.tsx` sets `instant = false`. It covers every page below; the page route
// files repeat it only to keep `next dev`'s per-page check quiet.

// Tabs read "Pets | <site name> admin", so owners with several sites can tell them apart.
export async function generateMetadata(): Promise<Metadata> {
  const settings = await getSettings();
  const { siteName } = settings;
  return {
    title: { default: `${siteName} admin`, template: `%s | ${siteName} admin` },
    // The admin is for the owners only.
    robots: { index: false, follow: false },
    icons: siteIcons(settings),
  };
}

export default async function AdminRootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Everything under (admin) is for signed-in owners. The sign-in page lives in the separate (auth)
  // group, so this cannot loop. Each action still checks the session itself: this guard only
  // keeps signed-out visitors from seeing the screens. (A layout cannot read the current path, so
  // the sign-in form cannot know where the person was headed; it goes to /admin afterwards.)
  const user = await getSessionUser();
  if (!user) redirect(loginPath());

  const settings = await getSettings();
  // Their role must use two-factor sign-in and they have not set it up: that setup, and nothing
  // else, on every admin address (a layout cannot read the path, so no redirect loop to avoid).
  // The actions refuse too (requirePermission).
  const setupFirst = await needsTwoFactorSetup(user);
  return (
    // suppressHydrationWarning: a small script may set data-mode on <html> (the owner's saved
    // light/dark choice) before React hydrates, exactly like the public layout.
    <html lang="en" suppressHydrationWarning>
      {/* A root layout draws <head> itself; the lint rule only knows that for files under src/app. */}
      {/* eslint-disable-next-line @next/next/no-head-element */}
      <head>
        {/* Writes the theme's CSS variables (--bg, --ink, --primary ...) that globals.css maps
            shadcn's colours onto, plus the light/dark pre-paint script. */}
        <ThemeStyle settings={settings} />
      </head>
      {/* The page background, text colour and font come from the shadcn tokens, which follow the theme. */}
      <body className="min-h-screen bg-background font-sans text-foreground antialiased">
        {/* The public demo (PET_ADOPT_DEMO=1) says so at the top of every admin screen. */}
        {isDemo() ? <DemoBanner resetMinutes={demoResetMinutes()} besideSidebar /> : null}
        <Providers userId={user.id} timeZone={settings.timeZone}>
          {setupFirst ? <TwoFactorRequired user={user} siteName={settings.siteName} /> : children}
        </Providers>
      </body>
    </html>
  );
}
