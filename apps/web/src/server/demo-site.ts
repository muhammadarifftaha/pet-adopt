// What every fresh copy of the demo holds (PET_ADOPT_DEMO=1, src/lib/demo.ts): the shared demo
// account, the sample site (the settings, pets, About page and system pages `pnpm seed` adds), the
// guided setup marked done, and a few pet timeline updates.
//
// Only src/db/client.ts calls these: fillDemoSite() on a new, migrated, empty copy (getDatabase()
// hands the data layer that copy while it runs), and the begin / finish / abandon / drop hooks
// around it for what lives beside the database (the pictures in memory, Better Auth, the plugin
// status cache).
//
// The fill never calls getAuth(): Better Auth is built on getDatabase(), which waits for this fill,
// so a fill that waited for Better Auth would wait for itself. The demo account is written directly,
// with the same password hashing Better Auth checks.
import { createHash, randomBytes, randomUUID } from 'node:crypto'

import { hashPassword } from 'better-auth/crypto'
import { eq, inArray } from 'drizzle-orm'

import { getDatabase } from '@/db/client'
import { subtractDays, todayISO } from '@/lib/age'
import { DEMO_ACCOUNT } from '@/lib/demo'
import { forgetPluginStorageStatus } from '@/plugins/storage'

import { forgetAuth } from './auth'
import { ensurePluginTemplates } from './email-templates'
import { thumbnailFilename } from './media-url'
import { ensureSystemPages } from './pages'
import { addTimelineEntry } from './pet-timeline'
import { logError } from './result'
import { addSampleAboutPage, addSamplePets, sampleSiteSettings } from './sample-content'
import { updateSettings } from './settings'
import { finishSetup } from './setup'
import { cancelDemoStorageCopy, emptyDemoStorage, finishDemoStorageCopy, getStorage, startDemoStorageCopy } from './storage'

/** A new copy is about to be made: its pictures go into an empty generation of the memory storage. */
export function beginDemoCopy(): void {
  startDemoStorageCopy()
}

/**
 * The new copy is in use. Better Auth was built on the previous copy's database, so it is built
 * again on first use; the plugin status cache is checked again against the new file.
 */
export function finishDemoCopy(): void {
  finishDemoStorageCopy()
  forgetAuth()
  forgetPluginStorageStatus()
}

/** The new copy failed: the copy still in use keeps its pictures. */
export function abandonDemoCopy(): void {
  cancelDemoStorageCopy()
}

/** The copy was closed (closeDatabase): its pictures go, and nothing built on it is kept. */
export function dropDemoCopy(): void {
  emptyDemoStorage()
  forgetAuth()
  forgetPluginStorageStatus()
}

let failFillForChecks = false

/** check:demo only: makes the next fills fail after the pets and pictures are written. */
export function failDemoFillForChecks(on: boolean): void {
  failFillForChecks = on
}

/** Fills a new, empty copy. Throws when a required part fails (the copy is then thrown away). */
export async function fillDemoSite(): Promise<void> {
  const userId = await addDemoAccount()
  await updateSettings(sampleSiteSettings())
  await finishSetup()
  await ensureSystemPages()
  const pets = await addSamplePets()
  if (pets === 0) throw new Error('The demo copy got no sample pets.')
  await nameSamplePicturesByContent()
  if (failFillForChecks) throw new Error('The demo fill was made to fail (check:demo).')
  if (!(await addSampleAboutPage())) throw new Error('The demo copy got no About page.')
  // Nice to have: the copy works without them.
  try {
    await addSampleTimeline(userId)
  } catch (error) {
    logError(error, 'Could not add the demo pet timeline updates')
  }
  await ensurePluginTemplates()
}

/**
 * The shared account every visitor opens the admin as: an admin with a confirmed email and a random
 * password nobody knows (password sign-in is refused in the demo; visitors come in with one click).
 */
async function addDemoAccount(): Promise<string> {
  const { t, withTransaction } = await getDatabase()
  const id = randomUUID()
  const password = await hashPassword(randomBytes(32).toString('base64url'))
  const now = new Date()
  await withTransaction(async (tx) => {
    await tx.insert(t.users).values({ id, email: DEMO_ACCOUNT.email, name: DEMO_ACCOUNT.name, emailVerified: true, role: 'admin', createdAt: now, updatedAt: now })
    await tx.insert(t.accounts).values({ id: randomUUID(), accountId: id, providerId: 'credential', userId: id, password, createdAt: now, updatedAt: now })
  })
  return id
}

/**
 * Gives the sample pictures names made from their content, the same on every server instance. A
 * page drawn by one instance links /media/<name>, and the browser's request for the picture may
 * reach another instance, with its own copy: uploads get random names, so it would not have that
 * one. The pictures themselves are the same bytes everywhere (drawn from the same silhouette in the
 * same theme), so naming them by their content (and id, for uniqueness) lets any instance serve
 * them. Only the files and `media.filename` change: pets, pages and timeline updates point at
 * pictures by id.
 */
async function nameSamplePicturesByContent(): Promise<void> {
  const { db, t } = await getDatabase()
  const storage = await getStorage()
  for (const row of await db.select({ id: t.media.id, filename: t.media.filename }).from(t.media)) {
    const [file, preview] = await Promise.all([storage.get(row.filename), storage.get(thumbnailFilename(row.filename))])
    if (!file || !preview) throw new Error(`The sample picture ${row.id} is missing from the demo's storage.`)
    const ext = row.filename.slice(row.filename.lastIndexOf('.') + 1)
    const filename = `demo-${row.id}-${createHash('sha256').update(file.body).digest('hex').slice(0, 24)}.${ext}`
    await storage.put(filename, file.body, file.contentType ?? 'application/octet-stream')
    await storage.put(thumbnailFilename(filename), preview.body, preview.contentType ?? 'image/webp')
    await db.update(t.media).set({ filename }).where(eq(t.media.id, row.id))
    await storage.delete(row.filename)
    await storage.delete(thumbnailFilename(row.filename))
  }
}

type SampleUpdate = { daysAgo: number; time?: string; title: string; body: string; photo?: boolean }

/** A few dated updates on two sample pets, so the Pet timeline block has something to show. */
const SAMPLE_TIMELINE: Record<string, SampleUpdate[]> = {
  mochi: [
    { daysAgo: 42, title: 'Arrived at the rescue', body: 'Found in a car park with her two brothers, hungry but healthy.', photo: true },
    { daysAgo: 21, time: '10:30', title: 'First vaccinations', body: 'The vet says she is in great shape. Second round in four weeks.' },
    { daysAgo: 3, time: '16:15', title: 'Ready for her new home', body: 'Mochi is litter-trained and loves her feather wand. Message us to meet her.' },
  ],
  biscuit: [
    { daysAgo: 30, title: 'Moved to a foster home', body: 'Biscuit is staying with a foster family who has two children and a garden.', photo: true },
    { daysAgo: 7, time: '09:00', title: 'Finished obedience class', body: 'He now sits, stays and walks nicely on the lead.' },
  ],
}

async function addSampleTimeline(userId: string): Promise<void> {
  const { db, t } = await getDatabase()
  const slugs = Object.keys(SAMPLE_TIMELINE)
  const pets = await db.select({ id: t.pets.id, slug: t.pets.slug }).from(t.pets).where(inArray(t.pets.slug, slugs))
  const photos = await db
    .select({ petId: t.petPhotos.petId, mediaId: t.petPhotos.mediaId })
    .from(t.petPhotos)
    .where(inArray(t.petPhotos.petId, pets.map((pet) => pet.id)))
  const today = todayISO()
  for (const pet of pets) {
    const photo = photos.find((row) => row.petId === pet.id)?.mediaId
    for (const update of SAMPLE_TIMELINE[pet.slug] ?? []) {
      await addTimelineEntry(
        pet.id,
        {
          date: subtractDays(today, update.daysAgo),
          time: update.time,
          title: update.title,
          body: update.body,
          photoIds: update.photo && photo ? [photo] : [],
        },
        userId,
      )
    }
  }
}
