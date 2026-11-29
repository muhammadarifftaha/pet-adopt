import React from 'react'
import { FiInfo } from 'react-icons/fi'

import { cn } from '@pet-adopt/ui/lib/utils'

// The admin's note for a control the public demo turns off (src/lib/demo.ts), shown instead of the
// control so visitors are not led into an error. The server refuses the action anyway.
//
// Plain (no hooks, no 'use client'), so server and client components both draw it. It never reads
// the environment: whoever draws it knows it is the demo, from `isDemo()` in a server component
// (a page) or `useDemo()` (./demo-mode.tsx, filled by the admin layout).
//
// `what` and `why` make the same sentence as the server's refusal (`notInDemo`), without its
// pointer to installing Pet Adopt (the demo banner carries the link): "Uploading images is turned
// off in the demo: the library comes with the sample pictures." `children` replaces the sentence
// where it would not fit (a table cell). `as="span"` puts it among buttons in a row of phrasing
// content (the Users table's actions).

type Props = { className?: string; as?: 'p' | 'span' } & (
  | { what: string; why?: string; children?: never }
  | { what?: never; why?: never; children: React.ReactNode }
)

export function DemoNotice({ what, why, children, className, as: Tag = 'p' }: Props) {
  return (
    <Tag className={cn('flex items-start gap-2 rounded-md border bg-muted px-3 py-2 text-sm', className)}>
      <FiInfo aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{children ?? `${what} is turned off in the demo${why ? `: ${why}` : ''}.`}</span>
    </Tag>
  )
}
