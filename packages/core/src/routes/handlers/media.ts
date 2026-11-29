import sharp from 'sharp'

import { emailImageUrl, mediaUrl } from '#core/lib/paths'
import { emailImageFilename, SAFE_EMAIL_IMAGE, SAFE_FILENAME } from '#core/server/media-url'
import { logError } from '#core/server/result'
import { getStorage } from '#core/server/storage'

// The one handler behind /media/[...path]: uploads at /media/<name>, and their PNG copies for emails at
// /media/email/<name>.png.
// Per request with no segment config: GET awaits params before anything else, which keeps it out of
// prerendering (Cache Components).

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
}

export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params
  // /media/email/<name>.png: a WebP upload as PNG, for emails.
  if (path.length === 2 && path[0] === 'email') return emailImage(path[1])
  return upload(path.length === 1 ? path[0] : '')
}

// Serves uploaded images from whichever storage is configured. File names are random and never
// change, so browsers and CDNs may keep them for a year.
async function upload(name: string) {
  // A short cache on "not found", so a CDN does not hammer the origin for an address that does not exist.
  if (!SAFE_FILENAME.test(name)) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } })

  let file
  try {
    file = await (await getStorage()).get(name)
  } catch (error) {
    // The storage is unreachable or misconfigured: that is a server problem, not a missing image,
    // and it must not be cached.
    logError(error, `could not read ${mediaUrl(name)}`)
    return new Response('Storage unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } })
  }
  if (!file) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } })

  const ext = name.split('.').pop() as string
  // A view over the buffer, not a copy.
  return new Response(new Uint8Array(file.body.buffer, file.body.byteOffset, file.body.byteLength), {
    headers: {
      'Content-Type': TYPES[ext] ?? file.contentType ?? 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      // An image should never run anything, even if opened directly.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  })
}

// /media/email/<name>.png: a WebP upload as PNG, for emails (classic Outlook and some older clients
// cannot show WebP; src/lib/email-template.ts links WebP images here). Lossless, so nothing is lost
// from the picture; animated images keep their first frame. Made on the first request and kept in
// storage as <name>.email.png, which the upload's removal deletes too. Only WebP uploads are served.

const NOT_FOUND = { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } }

function png(body: Uint8Array) {
  return new Response(new Uint8Array(body.buffer, body.byteOffset, body.byteLength), {
    headers: {
      'Content-Type': 'image/png',
      // The upload's name never changes, so neither does this.
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  })
}

/** Conversions under way, by the name of the copy being made. */
const converting = new Map<string, Promise<Buffer>>()

async function emailImage(name: string) {
  if (!SAFE_EMAIL_IMAGE.test(name)) return new Response('Not found', NOT_FOUND)
  const original = name.replace(/\.png$/, '.webp')
  const copy = emailImageFilename(original)

  try {
    const storage = await getStorage()
    const cached = await storage.get(copy)
    if (cached) return png(cached.body)
    const file = await storage.get(original)
    if (!file) return new Response('Not found', NOT_FOUND)
    // Anyone can ask for this address, and converting a large picture is slow: requests that arrive
    // while one is being made wait for it instead of each starting their own.
    let making = converting.get(copy)
    if (!making) {
      making = (async () => {
        const converted = await sharp(file.body, { animated: false }).png({ compressionLevel: 9 }).toBuffer()
        // Kept for next time; if that fails, these requests still get their image.
        await storage.put(copy, converted, 'image/png').catch((error) => logError(error, `could not keep ${copy}`))
        return converted
      })().finally(() => converting.delete(copy))
      converting.set(copy, making)
    }
    return png(await making)
  } catch (error) {
    logError(error, `could not serve ${emailImageUrl(name)}`)
    return new Response('Image unavailable', { status: 502, headers: { 'Cache-Control': 'no-store' } })
  }
}
