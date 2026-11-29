// What the demo banners say (PET_ADOPT_DEMO=1, see src/lib/demo.ts). Pure: no server imports, so the
// public site, the builder, the admin and the sign-in page share it.

/** Where the banners send visitors who want Pet Adopt for themselves. */
export const DEMO_DOCS_URL = 'https://pet-adopt.dev'

/**
 * How often the demo is filled with the sample content again, as words: 60 minutes is "every hour",
 * 1 is "every minute", 120 is "every 2 hours", 90 is "every 90 minutes".
 */
export function resetPhrase(minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 1) return 'regularly'
  if (minutes === 1) return 'every minute'
  if (minutes === 60) return 'every hour'
  if (minutes % 60 === 0) return `every ${minutes / 60} hours`
  return `every ${minutes} minutes`
}

/** The banner's sentence, before its link. */
export const demoNotice = (resetMinutes: number) =>
  `This is the Pet Adopt demo. Changes are shared with other visitors and reset ${resetPhrase(resetMinutes)}.`
