'use client'

import { createUsePuck, FieldLabel } from '@puckeditor/core'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { IconType } from 'react-icons'
import { FiBold, FiItalic, FiLink, FiList, FiUnderline } from 'react-icons/fi'

import { richTextExtensions } from '@/components/admin/pets/form/rich-text-extensions'
import { HREF_HELP, isAllowedHref, isRichTextEmpty, richTextLength, validateRichText, type RichTextDoc } from '@/lib/rich-text'

import { richTextValueToDoc, type RichTextValue } from './rich-text-value'

// The rich-text option of a block, in the page builder's sidebar: bold, italic, underline, bulleted
// and numbered lists, and links to a page on this site or another website. The same extensions as
// the pet form's editor (so it can only make what src/lib/rich-text.ts accepts), but plain HTML
// styled in editor.css, because the builders load neither Tailwind nor the admin's components.
//
// What the option holds (src/puck/rich-text-value.ts): the plain string it used to be, or a document.
// A string is shown as paragraphs and is NOT rewritten by opening the block: `onChange` is called
// only when a person really changes the text, and then with a document (or null for no text). The
// builder autosaves whenever the layout differs from the last save, so an editor that reported its
// own start-up as a change would turn every opened page into an edited one.
//
// The value can also change from outside (the builder's undo and redo, another block being
// selected into the same field): the text follows it, without reporting that back as a change.
// What must NOT be followed is this field's own text coming back late: the builder puts a change
// into the layout only after the block's data has been worked out again, which for some blocks is
// a request to the server, and then hands the field that older text while the person has typed on
// (see "Late echoes" in the component).
//
// Accessibility (WCAG 2.2 AA), as in the pet form's editor:
//  - the editing area is a named, multi-line textbox, described by its hint, its character count and
//    any problem, and marked invalid when there is one (1.3.1, 3.3.1, 4.1.2);
//  - the toolbar follows the ARIA toolbar pattern: one tab stop, arrow keys, Home and End move
//    between buttons; toggles use aria-pressed, so the state is not only a colour (1.4.1, 2.1.1);
//  - the shortcuts (Ctrl or Cmd + B, I, U, Z, K, Shift + 8 and 7) work, so the toolbar is not the only way in (2.1.1);
//  - the character count is text, and text that is too long says so in words (1.4.1, 3.3.1);
//  - a link is typed in a small panel under the toolbar: focus moves into it, Enter applies, Escape
//    closes, and focus goes back to the text (2.1.1, 2.4.3).

type Props = {
  /** Where the option sits in the block's options, as Puck names it: `intro`, or `items[0].text` for a row of a list. */
  name: string
  label: string
  hint?: string
  maxChars: number
  value: RichTextValue
  onChange: (value: RichTextValue) => void
  /** Puck passes it to custom fields when editing is off (view-only roles): the text shows, nothing changes. */
  readOnly?: boolean
}

type Marks = { bold: boolean; italic: boolean; underline: boolean; bulletList: boolean; orderedList: boolean; link: boolean }

/** What the text in the editor is worth: a clean document (null when nothing is visible), or not one the site accepts. */
type Reading = { ok: true; doc: RichTextDoc | null; length: number } | { ok: false }

/**
 * The editor's text as the option would store it. Rebuilt by the site's own validator, so what goes
 * into the layout is exactly what the server keeps on save (Tiptap adds attributes of its own, such
 * as a numbered list's start; a stored copy that differed from the builder's would look like
 * unpublished changes for ever). The length is judged by the caller.
 */
function read(editor: Editor): Reading {
  const result = validateRichText(editor.getJSON(), { maxChars: Number.MAX_SAFE_INTEGER })
  if (!result.ok) return { ok: false }
  return { ok: true, doc: isRichTextEmpty(result.doc) ? null : result.doc, length: richTextLength(result.doc) }
}

/** Two values with the same key hold the same text and formatting. */
const keyOf = (doc: RichTextDoc | null) => JSON.stringify(doc)

const usePuck = createUsePuck()

/** The value at a Puck field name (`intro`, `items[0].text`) inside a block's options. */
function valueAt(props: unknown, name: string): unknown {
  let at: unknown = props
  for (const part of name.split(/[.[\]]+/)) {
    if (part === '') continue
    if (at === null || typeof at !== 'object') return undefined
    at = (at as Record<string, unknown>)[part]
  }
  return at
}

/** Keys that are only modifiers: pressing one alone is never a shortcut. */
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt', 'AltGraph', 'OS'])

function OrderedListIcon() {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="10" y1="6" x2="21" y2="6" />
      <line x1="10" y1="12" x2="21" y2="12" />
      <line x1="10" y1="18" x2="21" y2="18" />
      <path d="M4 6h1v4" />
      <path d="M4 10h2" />
      <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
    </svg>
  )
}

export function RichTextEditor({ name, label, hint, maxChars, value, onChange, readOnly = false }: Props) {
  // Several of these can be on screen at once (the rows of a list option), so every id is this one's own.
  const id = useId()
  const textboxId = `${id}-text`
  const hintId = `${id}-hint`
  const helpId = `${id}-help`
  const countId = `${id}-count`
  const problemId = `${id}-problem`
  const linkId = `${id}-link`

  // The text the editor starts with: worked out once, from the value as it was when the field opened.
  const [initial] = useState(() => richTextValueToDoc(value))
  // The value the editor's text last agreed with: what it was given, or what it last sent up. A value
  // with another key came from outside and the text must follow it; the same key needs nothing.
  const syncedKey = useRef(keyOf(initial))

  // Late echoes. Puck (0.24) does not put a change into the layout at once: it first works the
  // block's data out again (`resolveData`), and for a block that asks the server (the Pet catalogue)
  // that takes a round trip per keystroke. When the change does land, Puck hands it back to this
  // field as `value`; its own text fields ignore that while they have the focus, but it only counts
  // an <input> or <textarea> as focused, never this editing area. So after typing "a" then "b", the
  // older "a" arrives as the value while the text already says "ab". Following it would take the "b"
  // out and move the cursor.
  //
  // What this field sent and has not yet seen reach the layout, oldest first.
  const unlanded = useRef<string[]>([])
  // The last value to reach the layout, when it was one this field sent: Puck hands it back as
  // `value` a moment later, and that is an echo. Null when the layout was last changed from outside.
  const ownLanded = useRef<string | null>(null)
  // This option as the layout has it now (not Puck's copy for the fields, which is `value`). It
  // changes exactly when a change lands, so it tells a late echo of this field's own text apart
  // from the builder's undo going back to that same text: the undo comes after everything landed.
  const landed = usePuck((puck) => valueAt(puck.selectedItem ? puck.selectedItem.props : puck.appState.data.root.props, name))
  const seenLanded = useRef(landed)
  // The `value` last judged below. Puck hands a change back as `value` one render AFTER the layout
  // has it (it copies it over in an effect), so the effect also runs with a new `landed` and the
  // value from before. That older value was judged when it came; judged again against the newer
  // bookkeeping, an echo already let through would look like a change from outside and be written
  // over the newer text. Each value is judged once.
  const seenValue = useRef(value)
  // Worked out once here; after that only when the layout's value changes.
  const [firstLandedKey] = useState(() => keyOf(richTextValueToDoc(landed)))
  const landedKey = useRef(firstLandedKey)
  // Read through refs inside the editor's callbacks, which are set up once.
  const onChangeRef = useRef(onChange)
  const maxCharsRef = useRef(maxChars)
  useEffect(() => {
    onChangeRef.current = onChange
    maxCharsRef.current = maxChars
  })

  const [linkOpen, setLinkOpen] = useState(false)
  const [focusIndex, setFocusIndex] = useState(0)
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  const linkButton = useRef<HTMLButtonElement | null>(null)

  const describedBy = [hint ? hintId : null, readOnly ? null : helpId, countId, problemId].filter(Boolean).join(' ')
  // The same object until something in it changes: Tiptap compares options by identity on each render.
  const editorProps = useMemo(
    () => ({
      attributes: {
        id: textboxId,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label,
        'aria-describedby': describedBy,
        'aria-readonly': readOnly ? 'true' : 'false',
        class: 'rte-content',
      },
      // Ctrl or Cmd + K opens the link panel, as in most editors. The link extension has no shortcut
      // of its own. Handled here so the browser's own use of the key (the address bar) is put aside.
      handleKeyDown: (_view: unknown, event: KeyboardEvent) => {
        if (readOnly || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return false
        if (event.key.toLowerCase() !== 'k') return false
        event.preventDefault()
        setLinkOpen(true)
        return true
      },
    }),
    [textboxId, label, describedBy, readOnly],
  )

  const editor = useEditor({
    extensions: richTextExtensions,
    editable: !readOnly,
    content: initial ?? undefined,
    // The editor draws in the browser only, so the first server render has no editor to mismatch.
    immediatelyRender: false,
    editorProps,
    onUpdate: ({ editor: current, transaction }) => {
      // Only a change to the text counts: Tiptap also reports here when nothing in the document moved.
      if (!transaction.docChanged) return
      const now = read(current)
      // Too long, or not a document the site accepts: nothing is sent, so the layout keeps the last
      // text that was fine. The count and the note under the field say why.
      if (!now.ok || now.length > maxCharsRef.current) return
      const key = keyOf(now.doc)
      // The same text as the layout already has (typed and deleted again, or Tiptap tidying up).
      if (key === syncedKey.current) return
      syncedKey.current = key
      unlanded.current.push(key)
      onChangeRef.current(now.doc)
    },
  })

  // View-only can be switched while the field is open. `false`: this is not an edit to report.
  useEffect(() => {
    editor?.setEditable(!readOnly, false)
  }, [editor, readOnly])

  // The value changed from outside (the builder's undo or redo, or its first value arriving after the
  // editor was made): show it. Not reported back, and not done at all when it is what the editor
  // already holds or last sent, so typing never moves the cursor and text that is too long to send
  // stays where the person can shorten it. Nor when it is a late echo of this field's own text.
  useEffect(() => {
    // First, what reached the layout since the last look.
    if (!Object.is(landed, seenLanded.current)) {
      seenLanded.current = landed
      const arrived = keyOf(richTextValueToDoc(landed))
      const index = unlanded.current.indexOf(arrived)
      if (index >= 0) {
        // Something this field sent. Changes land in the order they were sent, so anything sent
        // before it has landed too, or never will.
        unlanded.current.splice(0, index + 1)
        ownLanded.current = arrived
      } else if (arrived !== landedKey.current) {
        // Other text, and not from here: undo, redo, or another block taking this field's place.
        unlanded.current = []
        ownLanded.current = null
      }
      // Otherwise the same text as before (another option of the block changed): nothing to note.
      landedKey.current = arrived
    }

    if (!editor) return
    // Noted only once there is an editor, so a value that came before it was made is still shown.
    if (Object.is(value, seenValue.current)) return
    seenValue.current = value
    const target = richTextValueToDoc(value)
    const key = keyOf(target)
    if (key === syncedKey.current) return
    // A late echo: text this field sent, on its way to the layout or just arrived there, and the
    // person has typed more since. The newer text is on its way too; the editor keeps it.
    if (key === ownLanded.current || unlanded.current.includes(key)) return
    syncedKey.current = key
    unlanded.current = []
    ownLanded.current = null
    const now = read(editor)
    if (now.ok && keyOf(now.doc) === key) return
    editor.commands.setContent(target ?? '', { emitUpdate: false })
  }, [editor, value, landed])

  // The builder has shortcuts of its own on the whole page: Ctrl or Cmd + Z, Shift + Z and Y step
  // through ITS history, and Ctrl or Cmd + I switches its preview mode. Inside the text those keys
  // belong to the text (undo typing, italic), so they stop here, after the editor has handled them.
  // A native listener on purpose: React's own stopPropagation acts at the document, which is where
  // the builder listens too. Plain keys pass (the builder ignores them inside a textbox already).
  const area = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = area.current
    if (!element) return
    const keep = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !MODIFIER_KEYS.has(event.key)) event.stopPropagation()
    }
    element.addEventListener('keydown', keep)
    return () => element.removeEventListener('keydown', keep)
  }, [])

  const state = useEditorState({
    editor,
    selector: ({ editor: current }): Marks & { length: number; valid: boolean } => {
      const now: Reading = current ? read(current) : { ok: true, doc: null, length: 0 }
      return {
        bold: current?.isActive('bold') ?? false,
        italic: current?.isActive('italic') ?? false,
        underline: current?.isActive('underline') ?? false,
        bulletList: current?.isActive('bulletList') ?? false,
        orderedList: current?.isActive('orderedList') ?? false,
        link: current?.isActive('link') ?? false,
        length: now.ok ? now.length : 0,
        valid: now.ok,
      }
    },
  })

  // The reading above is taken again only when the text changes, so the one made before the editor
  // existed (nothing, no formatting) would stay until the first keystroke. An empty change, which
  // edits nothing and sends nothing up, makes it read the text the field opened with.
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr)
  }, [editor])

  const length = state?.length ?? 0
  const tooLong = length > maxChars
  const tooComplex = state ? !state.valid : false
  const problem = tooLong
    ? `That is ${length - maxChars} too many. Your latest changes are not kept until the text is shorter.`
    : tooComplex
      ? 'This text has too many paragraphs, or lists inside lists that go too deep. Your latest changes are not kept until it is simpler.'
      : null

  // The textbox is invalid while what it shows is not what is kept.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.view.dom.setAttribute('aria-invalid', problem ? 'true' : 'false')
  }, [editor, problem, editorProps])

  type Item = {
    key: string
    label: string
    shortcut?: string
    icon: IconType | (() => React.ReactElement)
    pressed?: boolean
    run: () => void
  }
  // The modifier as this keyboard names it. Read only once the editor exists, which is in the browser.
  const mod = editor && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
  const shift = mod === '⌘' ? '⇧' : 'Shift+'
  const items: Item[] =
    editor && !readOnly
      ? [
          { key: 'bold', label: 'Bold', shortcut: `${mod}B`, icon: FiBold, pressed: state?.bold ?? false, run: () => editor.chain().focus().toggleBold().run() },
          { key: 'italic', label: 'Italic', shortcut: `${mod}I`, icon: FiItalic, pressed: state?.italic ?? false, run: () => editor.chain().focus().toggleItalic().run() },
          { key: 'underline', label: 'Underline', shortcut: `${mod}U`, icon: FiUnderline, pressed: state?.underline ?? false, run: () => editor.chain().focus().toggleUnderline().run() },
          { key: 'bullets', label: 'Bulleted list', shortcut: `${mod}${shift}8`, icon: FiList, pressed: state?.bulletList ?? false, run: () => editor.chain().focus().toggleBulletList().run() },
          { key: 'numbers', label: 'Numbered list', shortcut: `${mod}${shift}7`, icon: OrderedListIcon, pressed: state?.orderedList ?? false, run: () => editor.chain().focus().toggleOrderedList().run() },
          { key: 'link', label: state?.link ? 'Edit link' : 'Add link', shortcut: `${mod}K`, icon: FiLink, run: () => setLinkOpen((open) => !open) },
        ]
      : []

  function onToolbarKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const last = items.length - 1
    let next = -1
    if (event.key === 'ArrowRight') next = focusIndex === last ? 0 : focusIndex + 1
    else if (event.key === 'ArrowLeft') next = focusIndex === 0 ? last : focusIndex - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    if (next < 0) return
    event.preventDefault()
    setFocusIndex(next)
    buttons.current[next]?.focus()
  }

  return (
    <div className="rte">
      {/* Puck draws no label for a custom field. A <label> cannot name an editable area, so the name is
          drawn by FieldLabel as text and given to the textbox itself as its accessible name. */}
      <FieldLabel label={label} el="div" readOnly={readOnly}>
        {hint ? (
          <p id={hintId} className="rte-hint">
            {hint}
          </p>
        ) : null}
        {readOnly ? null : (
          <p id={helpId} className="sr-only">
            Formatting: bold, italic, underline, bulleted and numbered lists, and links. Use the toolbar above the text, or Control or Command with B, I or U, with Shift and 8 or 7 for a list, and with K for a link.
          </p>
        )}

        <div className="rte-box" data-readonly={readOnly ? '' : undefined} data-invalid={problem ? '' : undefined}>
          {items.length ? (
            <div role="toolbar" aria-label={`${label} formatting`} aria-controls={textboxId} onKeyDown={onToolbarKeyDown} className="rte-toolbar">
              {items.map((item, index) => {
                const Icon = item.icon
                const isLink = item.key === 'link'
                return (
                  <button
                    key={item.key}
                    type="button"
                    ref={(element) => {
                      buttons.current[index] = element
                      if (isLink) linkButton.current = element
                    }}
                    tabIndex={index === focusIndex ? 0 : -1}
                    aria-label={item.label}
                    title={item.shortcut ? `${item.label} (${item.shortcut})` : item.label}
                    aria-pressed={isLink ? undefined : item.pressed}
                    aria-expanded={isLink ? linkOpen : undefined}
                    aria-controls={isLink ? linkId : undefined}
                    onFocus={() => setFocusIndex(index)}
                    onClick={item.run}
                  >
                    <Icon aria-hidden="true" />
                  </button>
                )
              })}
            </div>
          ) : null}

          {/* Mounted only while open, so it starts from what is selected each time. */}
          {editor && linkOpen && !readOnly ? <LinkPanel id={linkId} editor={editor} onClose={() => setLinkOpen(false)} /> : null}

          <div ref={area}>{editor ? <EditorContent editor={editor} /> : <div aria-hidden="true" className="rte-content" />}</div>
        </div>

        <p id={countId} className="rte-count">
          {length} of {maxChars} characters
        </p>
        {/* Always in the page, so the note is read out when it appears. */}
        <p id={problemId} role="status" className="rte-problem">
          {problem}
        </p>
      </FieldLabel>
    </div>
  )
}

// Add or edit a link. A link goes to a page on this site (/pets/mochi) or another website
// (https://...). With no text selected, the person also types the text the link shows. Not a <form>:
// the sidebar may be one already, and a form inside a form is not valid HTML. Enter applies.
function LinkPanel({ id, editor, onClose }: { id: string; editor: Editor; onClose: () => void }) {
  // Read once, when the panel opens: the editor keeps its selection while the focus is in here.
  const [existing] = useState(() => (editor.getAttributes('link').href as string | undefined) ?? '')
  // With nothing selected and the cursor not in a link, there is no text to turn into a link yet.
  const [needsText] = useState(() => editor.state.selection.empty && existing === '')

  const [href, setHref] = useState(existing)
  const [text, setText] = useState('')
  const [hrefError, setHrefError] = useState<string | null>(null)
  const [textError, setTextError] = useState<string | null>(null)
  const textRef = useRef<HTMLInputElement>(null)
  const hrefRef = useRef<HTMLInputElement>(null)

  // Into the panel when it opens: the first thing to fill in.
  useEffect(() => {
    ;(needsText ? textRef.current : hrefRef.current)?.focus()
  }, [needsText])

  /** Back to the text, at the selection it had, not to the toolbar button. */
  function close() {
    onClose()
    editor.commands.focus()
  }

  function apply() {
    const address = href.trim()
    const shown = text.trim()
    const hrefProblem = isAllowedHref(address) ? null : `${HREF_HELP}.`
    const textProblem = needsText && shown === '' ? 'Enter the text the link should show.' : null
    setHrefError(hrefProblem)
    setTextError(textProblem)
    if (hrefProblem || textProblem) {
      // Focus goes to the first field that needs fixing. Its error is an alert as well: after Enter
      // in that same field focus does not move, and nothing else would read the error out.
      ;(textProblem ? textRef.current : hrefRef.current)?.focus()
      return
    }
    if (needsText) {
      editor
        .chain()
        .focus()
        .insertContent({ type: 'text', text: shown, marks: [{ type: 'link', attrs: { href: address } }] })
        .run()
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: address }).run()
    }
    onClose()
  }

  function remove() {
    editor.chain().focus().extendMarkRange('link').unsetLink().run()
    onClose()
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      // Also keeps Enter from submitting a form the sidebar may be inside.
      event.preventDefault()
      apply()
    }
  }

  const textId = `${id}-shown`
  const hrefId = `${id}-href`
  return (
    <div id={id} role="group" aria-label="Link" className="rte-link" onKeyDown={onKeyDown}>
      {needsText ? (
        <>
          <label htmlFor={textId}>Link text (required)</label>
          <input
            ref={textRef}
            id={textId}
            type="text"
            value={text}
            autoComplete="off"
            aria-required="true"
            aria-invalid={textError ? true : undefined}
            aria-describedby={textError ? `${textId}-error` : undefined}
            onChange={(event) => {
              setText(event.target.value)
              if (textError) setTextError(null)
            }}
          />
          {textError ? (
            <span id={`${textId}-error`} role="alert" className="rte-error">
              {textError}
            </span>
          ) : null}
        </>
      ) : null}

      <label htmlFor={hrefId}>Link address (required)</label>
      <input
        ref={hrefRef}
        id={hrefId}
        type="text"
        inputMode="url"
        value={href}
        autoComplete="off"
        aria-required="true"
        aria-invalid={hrefError ? true : undefined}
        aria-describedby={`${hrefId}-hint${hrefError ? ` ${hrefId}-error` : ''}`}
        onChange={(event) => {
          setHref(event.target.value)
          if (hrefError) setHrefError(null)
        }}
      />
      <span id={`${hrefId}-hint`} className="rte-hint">
        For example /pets/mochi or https://example.com/vet
      </span>
      {hrefError ? (
        <span id={`${hrefId}-error`} role="alert" className="rte-error">
          {hrefError}
        </span>
      ) : null}

      <div className="rte-link-actions">
        <button type="button" onClick={apply}>
          Apply
        </button>
        {existing ? (
          <button type="button" onClick={remove}>
            Remove link
          </button>
        ) : null}
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </div>
  )
}
