'use client'

import { usePathname } from 'next/navigation'
import React from 'react'

import { adminPath } from '@pet-adopt/core/lib/paths'

// With Cache Components on, Next keeps up to three visited routes per level mounted but hidden
// (React <Activity>) instead of unmounting them. A screen then comes back as it was left: an unsaved
// edit, an open dialog, a "Saved." line, a new-pet form still holding the pet just created, a form
// seeded with values someone else has since changed. Keying the page area by the path remounts it
// on every navigation to another path, by link and by Back alike, and drops the hidden routes with
// it, so screens behave as before the switch (measured: .claude/cache-components/notes/exp-admin.md
// 2.5 to 2.8). The remount draws from the router's cache: no extra request.
//
// The key is the path only, never the query string: the pets and media lists rewrite the query on
// every keystroke of a filter (nuqs, shallow), and a key with it would remount the list and lose the
// focus. A change of query alone kept the same screen before the switch too.

/** Sections with a layout of their own (a side menu): see RemountInSection. */
const SECTIONS = [adminPath('email'), adminPath('authentication')]

const sectionKey = (path: string) => SECTIONS.find((section) => path === section || path.startsWith(`${section}/`)) ?? path

/**
 * Around the page area of a root layout (AdminShell's <main>, the sign-in and editor layouts): a
 * fresh screen for every path. Inside a section listed above the key is the section, so its layout
 * and menu stay while you move within it (RemountInSection then remounts the screen below them).
 */
export function RemountOnNavigate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  return <React.Fragment key={sectionKey(pathname)}>{children}</React.Fragment>
}

/** Around the screens in a section's own layout: a fresh screen for every path in the section. */
export function RemountInSection({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  return <React.Fragment key={pathname}>{children}</React.Fragment>
}
