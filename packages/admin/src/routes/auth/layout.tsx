import type { Metadata } from "next";
import React from "react";

import { DemoBanner } from "@pet-adopt/site/components/demo/DemoBanner";
import { ThemeStyle } from "@pet-adopt/site/components/site/ThemeStyle";
import { demoResetMinutes, isDemo } from "@pet-adopt/core/lib/demo";
import { getSettings, siteIcons } from "@pet-adopt/core/lib/queries";

// Same styling setup as the (admin) layout: Tailwind and the shadcn tokens bridged to the site
// theme, plus the self-hosted fonts, imported by the route file `src/app/(auth)/layout.tsx`. Do NOT
// import the public site's styles.css there (see the note in the (admin) root layout).
import { RemountOnNavigate } from "#admin/components/admin/RemountOnNavigate";
import { AuthNav } from "#admin/components/auth/AuthNav";

// Cache Components: the sign-in screens are drawn per request (they read the session, a token in
// the address, the database) and may wait for it. Without this the build refuses them. It covers
// every page below; the pages repeat it only to keep `next dev`'s per-page check quiet.
// The route file `src/app/(auth)/layout.tsx` sets `instant = false`.

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: { default: "Sign in", template: "%s | Admin" },
    robots: { index: false, follow: false },
    icons: siteIcons(await getSettings()),
  };
}

// Layout for the signed-out screens (sign in, and later anything like it). This is a separate root
// layout from (admin), so it renders its own <html> and <body>; going from here to /admin is a full
// page load, which is fine for a sign-in.
export default async function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Signed-in people may be here: confirming a new email (/admin/confirm-email) is usually done
  // while signed in. The sign-in page itself sends them to the admin.
  // Only cached reads in this layout: it never reads the request itself (each page does).
  const settings = await getSettings();
  return (
    // suppressHydrationWarning: the saved light/dark mode may be set on <html> before hydration.
    <html lang="en" suppressHydrationWarning>
      {/* A root layout draws <head> itself; the lint rule only knows that for files under src/app. */}
      {/* eslint-disable-next-line @next/next/no-head-element */}
      <head>
        <ThemeStyle settings={settings} />
      </head>
      <body className="min-h-screen bg-background font-sans text-foreground antialiased w-full flex flex-col items-center justify-center">
        {/* First focusable element: lets keyboard users skip the header (WCAG 2.4.1). Each screen's
            card title is the page's one <h1>. */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
        >
          Skip to main content
        </a>
        {/* The public demo (PET_ADOPT_DEMO=1) says so above the header, after the skip link. */}
        {isDemo() ? <DemoBanner resetMinutes={demoResetMinutes()} /> : null}
        <header className="w-full flex items-start justify-between py-2 px-4 border-b border-border text-muted-foreground">
          <p className="text-sm">{settings.siteName} </p>
          <AuthNav demo={isDemo()} />
        </header>
        <main id="main-content" tabIndex={-1} className="flex flex-auto items-center justify-center px-4 py-12 w-full">
          {/* A fresh screen on every navigation, as before Cache Components: "Check your email"
              would otherwise still be there on the next visit to Reset password. */}
          <RemountOnNavigate>{children}</RemountOnNavigate>
        </main>
      </body>
    </html>
  );
}
