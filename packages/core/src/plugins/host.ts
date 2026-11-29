// The app's services for plugins (`host()` in @pet-adopt/plugin-sdk): who is signed in, the action
// wrapper, the client address, rate limits, phone checks, email and safe logging. A plugin package
// cannot import the app, so it reaches these through the SDK. Loading this module registers them;
// registry.ts and instrumentation.ts load it before any plugin code runs.
import { provideHost } from '@pet-adopt/plugin-sdk'
import { headers } from 'next/headers'

import { tag, TAGS } from '#core/lib/cache'
import { isDemo } from '#core/lib/demo'
import { isEmailAddress } from '#core/lib/email-address'
import { PetStatus } from '#core/lib/options'
import { adminPath } from '#core/lib/paths'
import { safeRevalidate } from '#core/lib/revalidate'
import { SITE_URL } from '#core/lib/seo'
import { toE164, validatePhone } from '#core/lib/phone'
import { recordActivity } from '#core/server/activity'
import { listEmailTemplates, sendPurposeEmail } from '#core/server/email-templates'
import { logError, run } from '#core/server/result'
import { listPetChoices } from '#core/server/pets'
import { getSessionUser, requirePermission } from '#core/server/session'
import { clientAddress, consumeAttempt } from '#core/server/throttle'

import { getEmailSender } from '#core/server/email'
import { getPrivacyPolicy } from '#core/server/privacy'
import { getSettings } from '#core/server/settings'
import { open, seal } from '#core/server/secret-box'

import { getPluginInfo } from './registry'

/** `<plugin>.<thing>.<verb>`: lower-case words, starting with the name of a plugin in the config. */
const PLUGIN_ACTION = /^([a-z0-9-]+)(\.[a-z0-9-]+)+$/

provideHost({
  requirePermission,
  // Fail closed for plugins written before roles: "a user" means someone who can change the team's
  // plugin content, so an audit (view-only) account cannot write through an older plugin's action.
  requireUser: () => requirePermission('pluginContent:edit'),
  requireAdmin: () => requirePermission('plugins:edit'),
  run,
  clientAddress: async () => clientAddress(await headers()),
  // Namespaced, so a plugin cannot touch the sign-in counters (and so they are purged with the rest).
  consumeAttempt: (key, rule) => consumeAttempt(`plugin:${key}`, rule),
  phone: { validate: (raw) => validatePhone(raw), toE164: (raw) => toE164(raw) },
  // choices, privacyPolicy and timeZone also run inside a block loader, whose result is cached
  // (src/puck/plugin-block-data.ts): tagging what they read there expires that result with the data.
  // Outside a cache scope (a plugin's server action) tag() does nothing.
  choices: async (source) => {
    if (source === 'pets') {
      tag(TAGS.pets)
      const pets = await listPetChoices()
      return pets.map((pet) => ({ value: String(pet.id), label: pet.status === PetStatus.Pending ? `${pet.name} (adoption pending)` : pet.name }))
    }
    return []
  },
  emailSender: () => getEmailSender(),
  // Async, so a refusal is a rejection like any other sending failure.
  sendTemplatedEmail: async (message) => {
    const purpose = message?.purpose
    if (purpose !== 'team-notification' && purpose !== 'visitor-message') throw new Error(`plugins may send team notifications and visitor messages only, not "${String(purpose)}"`)
    // One mailbox only: a typed "a@x.com, b@y.com" would otherwise reach both.
    const to = typeof message.to === 'string' ? message.to.trim() : ''
    if (!isEmailAddress(to)) throw new Error('sendTemplatedEmail needs one email address in `to`')
    const values = Object.fromEntries(Object.entries(message.values ?? {}).filter(([, value]) => typeof value === 'string').map(([key, value]) => [key, value.slice(0, 500)]))
    return sendPurposeEmail({
      purpose,
      templateId: typeof message.templateId === 'number' ? message.templateId : null,
      fallback: typeof message.fallback === 'string' && /^[a-z0-9-]+:[a-z0-9-]+$/.test(message.fallback) ? message.fallback : null,
      to,
      values,
      // A message to a visitor never carries details, whatever the plugin passes.
      details: purpose === 'team-notification' ? message.details : undefined,
    })
  },
  // Plugin purposes are kept apart from the site's own ("plugin:" + the plugin's purpose).
  secrets: { seal: (plain, purpose) => seal(plain, `plugin:${purpose}`), open: (sealed, purpose) => open(sealed, `plugin:${purpose}`) },
  privacyPolicy: async () => {
    tag(TAGS.settings, TAGS.pages)
    const policy = await getPrivacyPolicy()
    return { policy: policy ? { title: policy.title, href: policy.href } : null, settingsHref: adminPath('settings?tab=navigation') }
  },
  timeZone: async () => {
    tag(TAGS.settings)
    return (await getSettings()).timeZone
  },
  siteUrl: () => SITE_URL,
  isDemo: () => isDemo(),
  // Every public page: a plugin's block can be on any of them. The tag expires every cached block
  // loader result (src/puck/plugin-block-data.ts), wherever it is read (the editor's preview too).
  revalidateSite: () => {
    try {
      safeRevalidate([['/', 'layout']], [TAGS.pluginBlocks])
    } catch {
      // Never a plugin's problem: pages then refresh when their cache lifetime runs out (a minute).
    }
  },
  emailTemplates: async (purpose) => (await listEmailTemplates(purpose)).map(({ id, name, seedKey }) => ({ id, name, seedKey })),
  logError,
  // Plugins log changes made by the signed-in person, under the area `plugins`. An action must start
  // with the name of a configured plugin, so a plugin cannot pass its entries off as the site's own.
  recordActivity: async (entry) => {
    try {
      const match = typeof entry?.action === 'string' ? PLUGIN_ACTION.exec(entry.action) : null
      if (!match || !getPluginInfo(match[1])) throw new Error(`activity action "${String(entry?.action)}" must start with a plugin's name`)
      const user = await getSessionUser()
      if (!user) return
      await recordActivity({
        actor: user,
        action: entry.action,
        area: 'plugins',
        summary: String(entry.summary ?? ''),
        subject: entry.subject ? { id: entry.subject.id, label: entry.subject.label ?? null } : null,
        fields: Array.isArray(entry.fields) ? entry.fields.filter((field): field is string => typeof field === 'string') : null,
      })
    } catch (error) {
      logError(error, 'a plugin could not record activity')
    }
  },
})
