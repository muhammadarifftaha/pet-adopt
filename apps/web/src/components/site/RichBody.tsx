import React from 'react'

import { validateRichText } from '@/lib/rich-text'
import { legacyText, richTextStringParagraphs } from '@/puck/rich-text-value'

import { RichText } from './RichText'

// Draws a block's rich-text option (src/puck/rich-text-value.ts), which is either the plain string
// it used to be or a rich-text document.
//
// A string draws EXACTLY the markup the blocks drew before the option became rich text, so a page
// nobody has edited since looks the same to the pixel:
//   - `as: 'paragraphs'` (a body): one bare <p> per chunk between blank lines, with no wrapper;
//   - `as: 'line'` (an intro or a short text): one <p> carrying `className`.
// A document is drawn by RichText (React elements, never HTML) in a <div> that carries `rich-text`,
// whose CSS in styles.css makes it sit where the string's paragraphs sat.
//
// Nothing is drawn when there is nothing to show. A document is rebuilt from its allowed parts
// before it is drawn, so a value that never went through the layout check (the builder's canvas
// while someone edits) cannot break the page: one that is not a valid document draws nothing.
// No hooks and no browser code: it runs on the server for visitors.

const classes = (...names: Array<string | undefined>) => names.filter(Boolean).join(' ')

export function RichBody({ value, as = 'paragraphs', className }: { value: unknown; as?: 'paragraphs' | 'line'; className?: string }) {
  // The old plain text: a string, or a number these options once kept and drew as its digits. The
  // layout check turns such a number into a string before a page is drawn; the builder's canvas
  // draws the stored value unchecked, so it is read the same way here.
  const plain = legacyText(value)
  if (plain !== null) {
    if (plain.trim() === '') return null
    if (as === 'line') return <p className={className}>{plain}</p>
    return (
      <>
        {richTextStringParagraphs(plain).map((paragraph, i) => (
          <p key={i}>{paragraph}</p>
        ))}
      </>
    )
  }
  if (typeof value !== 'object' || value === null) return null
  // The length is a rule for saving; a document that is only long still draws.
  const checked = validateRichText(value, { maxChars: Number.MAX_SAFE_INTEGER })
  if (!checked.ok || checked.text.trim() === '') return null
  return as === 'line' ? (
    // `rich-text-line`: the box must measure like the single <p> it replaces (see styles.css).
    <RichText doc={checked.doc} className={classes(className, 'rich-text', 'rich-text-line')} />
  ) : (
    <RichText doc={checked.doc} className={classes('rich-text', className)} />
  )
}
