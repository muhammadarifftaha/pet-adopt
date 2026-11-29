import React from 'react'

import { cn } from '@pet-adopt/ui/lib/utils'

import { DEMO_DOCS_URL, demoNotice } from './wording'

/**
 * The demo notice in the admin and on the sign-in screens (PET_ADOPT_DEMO=1): a slim band at the top
 * of the page, in the page flow, in the theme's caution colours (--warn-bg / --warn-ink, readable in
 * light and dark). A server component with no state: the layout decides whether to draw it.
 *
 * `besideSidebar` (the admin): the desktop sidebar is fixed to the window's left edge from the top,
 * so it covers the band's left part. While an expanded desktop sidebar is on the page, the text
 * starts after it (16rem, shadcn's sidebar width, plus the usual gutter); with the sidebar collapsed,
 * on phones (a sheet) and on screens without it, at the edge. Scrolling, the band moves away and the
 * admin's sticky header sticks at the top as before.
 */
export function DemoBanner({ resetMinutes, besideSidebar = false }: { resetMinutes: number; besideSidebar?: boolean }) {
  return (
    <section
      aria-label="About this demo"
      className={cn(
        'w-full border-b border-border bg-(--warn-bg) px-4 py-1.5 text-sm text-(--warn-ink)',
        besideSidebar && 'md:in-[body:has([data-slot=sidebar][data-state=expanded])]:pl-[17rem]',
      )}
    >
      <p>
        {demoNotice(resetMinutes)}{' '}
        <a
          href={DEMO_DOCS_URL}
          className="rounded-sm font-semibold text-inherit underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        >
          Read the docs
        </a>
      </p>
    </section>
  )
}
