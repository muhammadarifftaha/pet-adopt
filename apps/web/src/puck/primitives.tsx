import Image from 'next/image'
import React from 'react'
import type { Config, Fields, Slot } from '@puckeditor/core'

import { RichBody } from '@/components/site/RichBody'
import { SmartLink } from '@/components/site/SmartLink'
import { WhatsAppButton } from '@/components/site/WhatsAppButton'
import { safeHref, safeMapEmbed } from '@/lib/links'
import { buildWhatsAppUrl, fillMessage } from '@/lib/whatsapp'

import { BLOCK_ICON_OPTIONS, BlockIcon } from './icons'
import { MediaPicker } from './media-picker'
import { markPicker } from './picker-kind'
import { richTextField } from './rich-text-field'
import { isRichTextValueEmpty, type RichTextValue } from './rich-text-value'
import { classToken } from './sanitize'
import type { MediaValue, PuckSiteMetadata } from './types'

// The "Basics": small blocks that each do one thing (a heading, some text, an image, a button, a
// quote, a callout box, a map) and Columns, which holds other blocks side by side. The larger blocks
// in config.tsx are whole sections; these are the pieces a person builds a section of their own from.
//
// This file imports NOTHING from config.tsx or pet-page-config.tsx: both of them import it, and a
// circle would leave one side undefined while the modules load. The few helpers it shares with them
// (the media field, the button classes) are small enough to repeat here.
//
// The same rules as every block: no hooks and no browser code (they draw on the server for
// visitors and in the builder alike), every option is optional and its missing value is the usual
// look, and a stored value reaches a class name only through `classToken`.
//
// Layout: at the top level of a page a basic block sits in the site's container with a little
// space above and below (the Padding option overrides that space: its wrapper targets the block's
// outer element, which is why each block here has exactly ONE outer element that carries the
// padding). Inside a column it fills the column. The CSS is src/app/(frontend)/primitives.css.

type Align = 'left' | 'center' | 'right'

/** The first block's `headingLevel` on the live page (see assignHeadingLevels in data.ts). */
type Level = { headingLevel?: 1 | 2 }

const names = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ')

/** A choice as one class, `prefix-value`, or nothing when it is unset (so the CSS default applies). */
const choice = (prefix: string, value: unknown) => (value === undefined || value === null || value === '' ? '' : `${prefix}-${classToken(value)}`)

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')

const siteOf = (puck: { metadata?: Record<string, unknown> }) => (puck.metadata as Partial<PuckSiteMetadata> | undefined)?.site

const alignField = {
  type: 'radio',
  label: 'Alignment',
  options: [
    { label: 'Left', value: 'left' },
    { label: 'Center', value: 'center' },
    { label: 'Right', value: 'right' },
  ],
} as const

const mediaField = (label: string) =>
  markPicker(
    {
      type: 'custom',
      label,
      render: ({ value, onChange, readOnly }: { value: MediaValue; onChange: (v: MediaValue) => void; readOnly?: boolean }) => (
        <MediaPicker value={value} onChange={onChange} readOnly={readOnly} />
      ),
    } as const,
    'media',
  )

/**
 * The one outer element of a basic block: it carries the block's own space above and below, which
 * the Padding option overrides, and holds the site's container.
 */
function Basic({ kind, className, children }: { kind: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={names('basic', `basic-block-${kind}`, className)}>
      <div className="container">{children}</div>
    </div>
  )
}

/** In the builder only: what an empty block is waiting for. Visitors never see an empty block. */
function Hint({ kind, children }: { kind: string; children: React.ReactNode }) {
  return (
    <Basic kind={kind}>
      <p className="basic-hint">{children}</p>
    </Basic>
  )
}

// ---- Columns ---------------------------------------------------------------------------------------

/** The Columns block's slots, in the order they are drawn. data.ts walks the same names. */
export const COLUMN_SLOTS = ['column1', 'column2', 'column3', 'column4'] as const
type ColumnSlot = (typeof COLUMN_SLOTS)[number]

/** How many columns are drawn: 2, 3 or 4; anything else reads as 2 (the same rule as data.ts). */
const columnCount = (count: unknown): 2 | 3 | 4 => (count === 3 || count === 4 ? count : 2)

// ---- Props -----------------------------------------------------------------------------------------

type RichTextBlockProps = { body: RichTextValue; align?: 'left' | 'center'; width?: 'normal' | 'narrow' | 'wide' }

type HeadingProps = Level & {
  heading: string
  size?: 'sm' | 'md' | 'lg' | 'display'
  rank?: 'section' | 'sub'
  align?: Align
}

type SingleImageProps = {
  image: MediaValue
  alt?: string
  caption?: string
  width?: 'full' | 'wide' | 'medium' | 'small'
  align?: Align
  shape?: 'rounded' | 'sharp'
  link?: string
}

type ColumnsProps = {
  count?: 2 | 3 | 4
  ratio?: 'equal' | 'wide-left' | 'wide-right'
  gap?: 'sm' | 'md' | 'lg'
  valign?: 'top' | 'center'
  stack?: 'mobile' | 'never'
} & Record<ColumnSlot, Slot>

type ButtonBlockProps = {
  label: string
  action?: 'link' | 'whatsapp'
  href?: string
  style?: 'primary' | 'outline' | 'dark'
  width?: 'auto' | 'full'
  align?: Align
}

type QuoteProps = { quote: string; name?: string; detail?: string; align?: 'left' | 'center' }

type CalloutProps = { title?: string; body: RichTextValue; tone?: 'tint' | 'outline' | 'dark'; icon?: string }

type MapEmbedProps = { address: string; title?: string; height?: 'sm' | 'md' | 'lg' }

export type PrimitiveComponents = {
  RichText: RichTextBlockProps
  Heading: HeadingProps
  SingleImage: SingleImageProps
  Columns: ColumnsProps
  ButtonBlock: ButtonBlockProps
  Quote: QuoteProps
  Callout: CalloutProps
  MapEmbed: MapEmbedProps
}

/**
 * What a person pasted for a map, as the address to frame. Google's "Embed a map" gives a whole
 * `<iframe src="…">` snippet and people paste all of it, so the link is taken out of one; either
 * way only a Google Maps embed link is ever framed (safeMapEmbed; the CSP allows nothing else).
 */
function mapAddress(value: unknown): string | null {
  const typed = text(value)
  const inSnippet = /\ssrc\s*=\s*["']([^"']+)["']/i.exec(typed)
  return safeMapEmbed(inSnippet ? inSnippet[1] : typed)
}

/** How wide the image is drawn at most, for the browser to pick a file size (primitives.css has the same widths). */
const IMAGE_SIZES: Record<string, string> = {
  full: '(max-width: 1120px) 100vw, 1120px',
  wide: '(max-width: 880px) 100vw, 880px',
  medium: '(max-width: 560px) 100vw, 560px',
  small: '(max-width: 320px) 100vw, 320px',
}

export const primitiveBlocks: Config<PrimitiveComponents>['components'] = {
  Heading: {
    label: 'Heading',
    defaultProps: { heading: 'A new heading', size: 'md', rank: 'section', align: 'left' },
    fields: {
      heading: { type: 'text', label: 'Heading' },
      size: {
        type: 'select',
        label: 'Size (how it looks, not what it means)',
        options: [
          { label: 'Small', value: 'sm' },
          { label: 'Medium', value: 'md' },
          { label: 'Large', value: 'lg' },
          { label: 'Display (very large)', value: 'display' },
        ],
      },
      rank: {
        type: 'radio',
        label: 'Kind (a sub-heading belongs to the section heading above it)',
        options: [
          { label: 'Section heading', value: 'section' },
          { label: 'Sub-heading', value: 'sub' },
        ],
      },
      align: alignField,
    } as Fields<HeadingProps>,
    render: ({ headingLevel, heading, size, rank, align, puck }) => {
      const shown = text(heading)
      if (!shown) return puck?.isEditing ? <Hint kind="heading">Heading: type its text in the sidebar.</Hint> : <></>
      // The tag says where the heading sits in the page's outline and is never the person's choice:
      // a section heading is the page's <h1> when it is the first heading on the page, otherwise an
      // <h2>; a sub-heading is one level below the main heading above it, which assignHeadingLevels
      // works out: its `headingLevel` is 2 under the page's <h1> and 3 under an <h2>. In the builder
      // no level is set, so it is an <h3> there. The size is a class, so the look never depends on the tag.
      const Tag = rank === 'sub' ? (headingLevel === 2 ? 'h2' : 'h3') : headingLevel === 1 ? 'h1' : 'h2'
      return (
        <Basic kind="heading" className={choice('basic-align', align)}>
          <Tag className={names('basic-heading-text', size === 'display' ? 'heading-display' : `basic-heading-${classToken(size, 'md')}`)}>{shown}</Tag>
        </Basic>
      )
    },
  },
  RichText: {
    label: 'Rich text',
    defaultProps: { body: 'Write something here. Select words to make them bold or italic, add a list, or link to a page.', align: 'left', width: 'normal' },
    fields: {
      body: richTextField('Text'),
      align: {
        type: 'radio',
        label: 'Alignment',
        options: [
          { label: 'Left', value: 'left' },
          { label: 'Center', value: 'center' },
        ],
      },
      width: {
        type: 'radio',
        label: 'Width',
        options: [
          { label: 'Normal', value: 'normal' },
          { label: 'Narrow', value: 'narrow' },
          { label: 'Wide', value: 'wide' },
        ],
      },
    } as Fields<RichTextBlockProps>,
    render: ({ body, align, width, puck }) => {
      if (isRichTextValueEmpty(body)) return puck?.isEditing ? <Hint kind="text">Rich text: write it in the sidebar.</Hint> : <></>
      return (
        <Basic kind="text" className={choice('basic-align', align)}>
          <div className={names('basic-text', choice('basic-text', width))}>
            <RichBody value={body} />
          </div>
        </Basic>
      )
    },
  },
  SingleImage: {
    label: 'Image',
    defaultProps: { image: null, alt: '', caption: '', width: 'full', align: 'center', shape: 'rounded', link: '' },
    fields: {
      image: mediaField('Image'),
      alt: { type: 'text', label: 'Alt text (blank uses the image’s own)' },
      caption: { type: 'text', label: 'Caption (optional)' },
      width: {
        type: 'select',
        label: 'Width',
        options: [
          { label: 'Full', value: 'full' },
          { label: 'Wide', value: 'wide' },
          { label: 'Medium', value: 'medium' },
          { label: 'Small', value: 'small' },
        ],
      },
      align: alignField,
      shape: {
        type: 'radio',
        label: 'Corners',
        options: [
          { label: 'Rounded', value: 'rounded' },
          { label: 'Sharp', value: 'sharp' },
        ],
      },
      link: { type: 'text', label: 'Link when clicked (optional, e.g. /pets)' },
    } as Fields<SingleImageProps>,
    render: ({ image, alt, caption, width, align, shape, link, puck }) => {
      const src = image && typeof image.url === 'string' ? image.url : ''
      if (!src) {
        return puck?.isEditing ? (
          <Basic kind="image" className={choice('basic-align', align)}>
            <div className={names('basic-image', choice('basic-image', width), 'basic-image-empty')}>
              <p className="basic-hint">Image: choose one in the sidebar.</p>
            </div>
          </Basic>
        ) : (
          <></>
        )
      }
      const shownCaption = text(caption)
      const href = text(link)
      const linked = href !== '' && safeHref(href) !== '#'
      // A linked image is the link's only content, so it needs words: its alt text, else the caption.
      const altText = text(alt) || text(image?.alt) || (linked ? shownCaption || 'Open link' : '')
      // With the file's own size (kept by the picker) the browser holds the picture's place while it
      // loads. A value saved without one draws with width and height 0, which leaves both to the CSS
      // (width 100% of the figure, height from the picture's own shape) at the cost of a small shift.
      // Either way the figure is never wider than its column, so nothing overflows.
      const size = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 20000 ? Math.round(value) : 0)
      const [w, h] = [size(image?.width), size(image?.height)]
      const picture = <Image src={src} alt={altText} width={w && h ? w : 0} height={w && h ? h : 0} sizes={IMAGE_SIZES[classToken(width, 'full')] ?? IMAGE_SIZES.full} />
      return (
        <Basic kind="image" className={choice('basic-align', align)}>
          <figure className={names('basic-image', choice('basic-image', width), choice('basic-image', shape))}>
            {linked ? (
              <SmartLink href={href} className="basic-image-link">
                {picture}
              </SmartLink>
            ) : (
              picture
            )}
            {shownCaption && <figcaption>{shownCaption}</figcaption>}
          </figure>
        </Basic>
      )
    },
  },
  ButtonBlock: {
    label: 'Button',
    defaultProps: { label: 'Meet the pets', action: 'link', href: '/pets', style: 'primary', width: 'auto', align: 'left' },
    fields: {
      label: { type: 'text', label: 'Button text' },
      action: {
        type: 'radio',
        label: 'Button opens',
        options: [
          { label: 'A link', value: 'link' },
          { label: 'WhatsApp', value: 'whatsapp' },
        ],
      },
      href: { type: 'text', label: 'Link (only for "A link"; e.g. /pets)' },
      style: {
        type: 'radio',
        label: 'Button style',
        options: [
          { label: 'Solid', value: 'primary' },
          { label: 'Outline', value: 'outline' },
          { label: 'Dark', value: 'dark' },
        ],
      },
      width: {
        type: 'radio',
        label: 'Button width',
        options: [
          { label: 'Fit the text', value: 'auto' },
          { label: 'Full width', value: 'full' },
        ],
      },
      align: alignField,
    } as Fields<ButtonBlockProps>,
    render: ({ label, action, href, style, width, align, puck }) => {
      const shown = text(label)
      const full = width === 'full'
      if (action === 'whatsapp') {
        const site = siteOf(puck)
        // Without a WhatsApp number in Site settings there is nowhere for the button to go.
        if (!buildWhatsAppUrl(site?.whatsappNumber)) {
          return puck?.isEditing ? <Hint kind="button">Button: add a WhatsApp number in Site settings to show it.</Hint> : <></>
        }
        return (
          <Basic kind="button" className={choice('basic-align', align)}>
            <WhatsAppButton
              phone={site?.whatsappNumber}
              message={fillMessage(site?.whatsappMessage, null)}
              label={shown || 'Chat on WhatsApp'}
              variant={style === 'outline' ? 'outline' : 'primary'}
              // `btn-dark` comes later in the stylesheet than `btn-primary`, so it decides.
              className={names(style === 'dark' && 'btn-dark', full && 'btn-block') || undefined}
            />
          </Basic>
        )
      }
      if (!shown) return puck?.isEditing ? <Hint kind="button">Button: type its text in the sidebar.</Hint> : <></>
      return (
        <Basic kind="button" className={choice('basic-align', align)}>
          <SmartLink href={href} className={names('btn', style === 'outline' ? 'btn-outline' : style === 'dark' ? 'btn-dark' : 'btn-primary', full && 'btn-block')}>
            {shown}
          </SmartLink>
        </Basic>
      )
    },
  },
  Quote: {
    label: 'Quote',
    defaultProps: { quote: 'Adopting Mochi was the best decision we ever made.', name: 'The Tan family', detail: '', align: 'left' },
    fields: {
      quote: { type: 'textarea', label: 'Quote' },
      name: { type: 'text', label: 'Who said it (optional)' },
      detail: { type: 'text', label: 'A detail after the name (optional, e.g. Adopted Mochi)' },
      align: {
        type: 'radio',
        label: 'Alignment',
        options: [
          { label: 'Left', value: 'left' },
          { label: 'Center', value: 'center' },
        ],
      },
    } as Fields<QuoteProps>,
    render: ({ quote, name, detail, align, puck }) => {
      const lines = text(quote)
        .split(/\n{2,}/)
        .map((line) => line.trim())
        .filter(Boolean)
      if (!lines.length) return puck?.isEditing ? <Hint kind="quote">Quote: type it in the sidebar.</Hint> : <></>
      const who = text(name)
      const more = text(detail)
      return (
        <Basic kind="quote" className={choice('basic-align', align)}>
          <figure className="basic-quote">
            <blockquote>
              {lines.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </blockquote>
            {(who || more) && (
              <figcaption>
                {who && <strong>{who}</strong>}
                {who && more && <span> · </span>}
                {more && <span>{more}</span>}
              </figcaption>
            )}
          </figure>
        </Basic>
      )
    },
  },
  Callout: {
    label: 'Callout box',
    defaultProps: { title: 'Good to know', body: 'A short note that should stand out from the text around it.', tone: 'tint', icon: '' },
    fields: {
      title: { type: 'text', label: 'Bold first line (optional)' },
      body: richTextField('Text', { maxChars: 2000 }),
      tone: {
        type: 'radio',
        label: 'Look',
        options: [
          { label: 'Tinted', value: 'tint' },
          { label: 'Outlined', value: 'outline' },
          { label: 'Dark', value: 'dark' },
        ],
      },
      icon: { type: 'select', label: 'Icon', options: BLOCK_ICON_OPTIONS },
    } as Fields<CalloutProps>,
    render: ({ title, body, tone, icon, puck }) => {
      const shownTitle = text(title)
      const hasBody = !isRichTextValueEmpty(body)
      if (!shownTitle && !hasBody) return puck?.isEditing ? <Hint kind="callout">Callout box: write its text in the sidebar.</Hint> : <></>
      return (
        <Basic kind="callout">
          {/* A note beside the page's main text. The first line is bold, not a heading: a box like
              this is an aside, and a heading tag would put it into the page's outline. */}
          <div className={names('basic-callout', `basic-callout-${classToken(tone, 'tint')}`)} role="note">
            {icon && <BlockIcon name={icon} className="basic-callout-icon" />}
            <div className="basic-callout-body">
              {shownTitle && (
                <p className="basic-callout-title">
                  <strong>{shownTitle}</strong>
                </p>
              )}
              {hasBody && <RichBody value={body} />}
            </div>
          </div>
        </Basic>
      )
    },
  },
  MapEmbed: {
    label: 'Map',
    defaultProps: { address: '', title: '', height: 'md' },
    fields: {
      address: { type: 'textarea', label: 'Google Maps embed link (in Google Maps: Share > Embed a map > Copy HTML, then paste it here)' },
      title: { type: 'text', label: 'What the map shows, for screen readers (e.g. Map of our shelter)' },
      height: {
        type: 'radio',
        label: 'Height',
        options: [
          { label: 'Short', value: 'sm' },
          { label: 'Medium', value: 'md' },
          { label: 'Tall', value: 'lg' },
        ],
      },
    } as Fields<MapEmbedProps>,
    render: ({ address, title, height, puck }) => {
      const map = mapAddress(address)
      if (!map) {
        if (!puck?.isEditing) return <></>
        return (
          <Hint kind="map">
            {text(address)
              ? 'Map: this is not a Google Maps embed link. In Google Maps choose Share > Embed a map > Copy HTML and paste that.'
              : 'Map: paste a Google Maps embed link in the sidebar.'}
          </Hint>
        )
      }
      return (
        <Basic kind="map">
          <iframe
            className={names('basic-map', `basic-map-${classToken(height, 'md')}`)}
            src={map}
            title={text(title) || 'Map'}
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />
        </Basic>
      )
    },
  },
  Columns: {
    label: 'Columns',
    defaultProps: { count: 2, ratio: 'equal', gap: 'md', valign: 'top', stack: 'mobile', column1: [], column2: [], column3: [], column4: [] },
    fields: {
      count: {
        type: 'select',
        label: 'Columns (with fewer, the blocks of a removed column move into the last one)',
        options: [
          { label: '2', value: 2 },
          { label: '3', value: 3 },
          { label: '4', value: 4 },
        ],
      },
      ratio: {
        type: 'radio',
        label: 'Widths (two columns only)',
        options: [
          { label: 'Equal', value: 'equal' },
          { label: 'Wide left', value: 'wide-left' },
          { label: 'Wide right', value: 'wide-right' },
        ],
      },
      gap: {
        type: 'radio',
        label: 'Gap between columns',
        options: [
          { label: 'Small', value: 'sm' },
          { label: 'Medium', value: 'md' },
          { label: 'Large', value: 'lg' },
        ],
      },
      valign: {
        type: 'radio',
        label: 'Line up',
        options: [
          { label: 'At the top', value: 'top' },
          { label: 'In the middle', value: 'center' },
        ],
      },
      stack: {
        type: 'radio',
        label: 'On small screens',
        options: [
          { label: 'One under another', value: 'mobile' },
          // Three or four columns show two across on a phone (primitives.css): narrower would not fit.
          { label: 'Stay side by side (at most 2 across on phones)', value: 'never' },
        ],
      },
      // A column holds any block except more columns: nested grids get too narrow to read.
      column1: { type: 'slot', label: 'Column 1', disallow: ['Columns'] },
      column2: { type: 'slot', label: 'Column 2', disallow: ['Columns'] },
      column3: { type: 'slot', label: 'Column 3', disallow: ['Columns'] },
      column4: { type: 'slot', label: 'Column 4', disallow: ['Columns'] },
    } as Fields<ColumnsProps>,
    // Only the first `count` columns are drawn. When the count goes down, the blocks of the columns
    // that are no longer drawn must not disappear from view while staying in the page: they move to
    // the end of the last column that is still drawn. Puck writes what this returns back into the
    // layout in the builder, and resolves the blocks inside the slots AFTER this ran, so on the
    // site a layout saved another way (an AI assistant) is drawn the same.
    resolveData: ({ props }) => {
      const count = columnCount(props.count)
      const slots = props as Partial<Record<ColumnSlot, unknown>>
      const list = (key: ColumnSlot) => (Array.isArray(slots[key]) ? (slots[key] as Slot) : [])
      const dropped = COLUMN_SLOTS.slice(count)
      const moved = dropped.flatMap(list)
      if (moved.length === 0) return { props: {} }
      const last = COLUMN_SLOTS[count - 1]
      const emptied = Object.fromEntries(dropped.map((key) => [key, []])) as unknown as Partial<ColumnsProps>
      return { props: { ...emptied, [last]: [...list(last), ...moved] } }
    },
    render: ({ count, ratio, gap, valign, stack, column1, column2, column3, column4 }) => {
      const shown = columnCount(count)
      const columns = [column1, column2, column3, column4].slice(0, shown)
      return (
        <Basic kind="columns">
          <div
            className={names(
              'columns',
              `columns-${shown}`,
              shown === 2 && choice('columns-ratio', ratio),
              choice('columns-gap', gap),
              choice('columns-valign', valign),
              choice('columns-stack', stack),
            )}
          >
            {/* Each slot draws its own element, which is the column: in the builder it is Puck's drop
                area (an empty one keeps some height to drop into), on the site a plain <div>. */}
            {columns.map((Column, i) => (
              <Column key={COLUMN_SLOTS[i]} className="columns-col" minEmptyHeight={96} />
            ))}
          </div>
        </Basic>
      )
    },
  },
}

/** The builder's group for these blocks, in the order they are offered. */
export const PRIMITIVE_CATEGORY: { title: string; components: Array<keyof PrimitiveComponents> } = {
  title: 'Basics',
  components: ['Heading', 'RichText', 'SingleImage', 'ButtonBlock', 'Quote', 'Callout', 'MapEmbed', 'Columns'],
}
