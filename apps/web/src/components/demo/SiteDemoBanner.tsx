import React from 'react'

import { DEMO_DOCS_URL, demoNotice } from './wording'

/**
 * The demo notice on the public site and in the page and email builders (PET_ADOPT_DEMO=1): a slim
 * band at the very top, in the page flow. Plain CSS on the theme's variables (`.demo-bar` rules in
 * src/app/(frontend)/styles.css, which the editor layout loads too), because neither layout loads
 * Tailwind. A server component with no state: the layout decides whether to draw it.
 *
 * `editor`: the builders' variant, full width and left-aligned like Puck's header. The editor layout
 * also draws the previews shown in frames inside the admin; those leave it out (see styles.css).
 */
export function SiteDemoBanner({ resetMinutes, editor = false }: { resetMinutes: number; editor?: boolean }) {
  return (
    <section aria-label="About this demo" className={editor ? 'demo-bar demo-bar-editor' : 'demo-bar'}>
      <p className={editor ? 'demo-bar-inner' : 'container demo-bar-inner'}>
        {demoNotice(resetMinutes)} <a href={DEMO_DOCS_URL}>Read the docs</a>
      </p>
    </section>
  )
}
