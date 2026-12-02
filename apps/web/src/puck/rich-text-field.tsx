import type { CustomField } from '@puckeditor/core'

import { RichTextEditor } from './RichTextEditor'
import { BLOCK_RICH_TEXT_MAX_CHARS, type RichTextValue } from './rich-text-value'

// A block option that holds rich text: bold, italic, underline, lists and links (the document of
// src/lib/rich-text.ts), edited in the builder's sidebar. The value is the plain string the option
// used to be, or a document once someone has edited it (src/puck/rich-text-value.ts).
//
// The editing component is a client module of its own (RichTextEditor.tsx), as the media picker is,
// so the block configs that call this stay importable on the server.

export type RichTextFieldOptions = {
  /** Visible characters allowed. Default BLOCK_RICH_TEXT_MAX_CHARS. */
  maxChars?: number
  /** A line of help under the label. */
  hint?: string
}

/**
 * What `richTextField` returns: a Puck custom field that also says it holds rich text and how much.
 * `richText` and `maxChars` are read by the layout's sanitiser (src/puck/sanitize.ts) and by the
 * block catalogue for AI assistants; Puck itself ignores them.
 */
export type RichTextField = CustomField<RichTextValue> & { richText: true; maxChars: number; hint?: string }

export function richTextField(label: string, opts: RichTextFieldOptions = {}): RichTextField {
  const maxChars = typeof opts.maxChars === 'number' && opts.maxChars > 0 ? Math.floor(opts.maxChars) : BLOCK_RICH_TEXT_MAX_CHARS
  return {
    type: 'custom',
    label,
    richText: true,
    maxChars,
    hint: opts.hint,
    // Everything is read from the `field` Puck hands back, not from this call's own variables: Puck
    // keeps the first render function it meets for a field slot, so a closure could belong to
    // another field's label and limit.
    render: ({ field, name, value, onChange, readOnly }) => {
      const own = field as Partial<RichTextField>
      return (
        <RichTextEditor
          name={name}
          label={own.label || 'Text'}
          hint={own.hint}
          maxChars={typeof own.maxChars === 'number' ? own.maxChars : BLOCK_RICH_TEXT_MAX_CHARS}
          value={value}
          onChange={onChange}
          readOnly={readOnly}
        />
      )
    },
  }
}
