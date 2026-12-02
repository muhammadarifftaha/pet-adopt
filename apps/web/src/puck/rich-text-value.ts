import { richTextToPlain, validateRichText, type RichTextDoc, type RichTextParagraph } from '@/lib/rich-text'

// What a block's rich-text option holds. Two shapes, both valid for good:
//   - a string: the plain text these options used to be (a body with blank lines between paragraphs,
//     or one line of intro). It is drawn exactly as it always was and is never rewritten just because
//     a page was opened in the builder;
//   - a document (src/lib/rich-text.ts): what the builder's rich-text field writes once a person
//     really edits the text.
// Pure (no React, no editor library), so the server, the blocks, the builder's field and the checks
// all read a value the same way.

/** Visible characters a block's rich-text option may hold, unless its field says otherwise. */
export const BLOCK_RICH_TEXT_MAX_CHARS = 10000

// A plain string has no length limit of its own: it is old text, kept as it was, and the 1 MB cap on
// a whole layout (isPuckData in data.ts) already bounds it. Only documents, which the builder writes
// now, are held to a number of characters.

export type RichTextValue = string | RichTextDoc | null | undefined

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

/**
 * The legacy text of a value, or null when it is not plain text. Before these options were rich
 * text they were text fields that also kept a number (an AI assistant could save `intro: 2024`), and
 * the blocks drew it as its digits; it still reads as that text.
 */
export function legacyText(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

/** The paragraphs of a plain string: split on blank lines, as the blocks have always drawn it. */
export function richTextStringParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
}

/**
 * A document as it may be drawn: rebuilt from the allowed parts, or null when it is not one. The
 * length is not judged here (that is for saving); a document that is merely long still shows.
 */
function readDoc(value: unknown): RichTextDoc | null {
  if (typeof value !== 'object' || value === null) return null
  const result = validateRichText(value, { maxChars: Number.MAX_SAFE_INTEGER })
  return result.ok ? result.doc : null
}

/**
 * The value as a document, for the editing field. A string becomes one paragraph per chunk between
 * blank lines (a single line break inside a chunk becomes a space, which is how a browser showed
 * it); a document is returned rebuilt from its allowed parts. Null when there is nothing to show,
 * or the value is neither.
 */
export function richTextValueToDoc(value: unknown): RichTextDoc | null {
  const plain = legacyText(value)
  if (plain !== null) {
    // Line by line rather than one /\s*\n\s*/ replace: that pattern backtracks over a long run of
    // spaces with no line break in it (quadratic: 100,000 spaces froze the builder for seconds).
    // Same result, as each paragraph is already trimmed and trim() strips what \s matches.
    const content: RichTextParagraph[] = richTextStringParagraphs(plain.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, ''))
      .map((paragraph) =>
        paragraph
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .join(' '),
      )
      .map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }))
    return content.length > 0 ? { type: 'doc', content } : null
  }
  const doc = readDoc(value)
  return doc && richTextToPlain(doc).trim() !== '' ? doc : null
}

/** True when there is nothing visible: a blank string, an empty document, nothing, or the wrong kind. */
export function isRichTextValueEmpty(value: unknown): boolean {
  const plain = legacyText(value)
  if (plain !== null) return plain.trim() === ''
  const doc = readDoc(value)
  return !doc || richTextToPlain(doc).trim() === ''
}

/**
 * The plain text of either shape, for places that need words and not markup (structured data,
 * summaries in the builder, AI tools). A document gives one line per paragraph or list item.
 */
export function richTextValueToPlain(value: unknown): string {
  const plain = legacyText(value)
  if (plain !== null) return plain.trim()
  const doc = readDoc(value)
  return doc ? richTextToPlain(doc).trim() : ''
}
