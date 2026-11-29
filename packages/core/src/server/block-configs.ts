// The page builder's block configs, handed to the data layer by the site instead of imported by it.
//
// Saving a page checks every block's options against the fields its config declares
// (`cleanLayout` in ./pages.ts, `sanitizeLayout` in src/puck/sanitize.ts). The configs themselves
// are the site's (src/puck/config.tsx and pet-page-config.tsx: React components, pickers, plugin
// blocks), and the data layer must not import them: src/puck/register-block-configs.ts calls
// `provideBlockConfigs` when it loads, and `register()` in src/instrumentation.ts, the seed and
// `check:backend` import it before anything saves a page. Until then `getBlockConfigs()` is null
// and every save is refused (fail closed: a save is never let through unchecked).
//
// On globalThis, like the plugin storage provider and `host()` in @pet-adopt/plugin-sdk:
// instrumentation, routes and server actions are separate bundles in one process, each with its own
// copy of this module, and all of them must see what instrumentation provided.
import type { Config } from '@puckeditor/core'

/** The two block sets the page builder offers: ordinary pages, and the Pet page template's own. */
export type BlockConfigs = { page: Config; petPage: Config }

/** Returns the configs as they are now (called on every save, so it must be cheap). */
export type BlockConfigsProvider = () => BlockConfigs

const SLOT = Symbol.for('pet-adopt.block-configs')
const slot = globalThis as unknown as Record<symbol, BlockConfigsProvider | undefined>

/**
 * For the site only (src/puck/register-block-configs.ts): how the data layer reaches the block
 * configs. A later call replaces the earlier one. `null` takes them away again, which only the
 * checks do (to prove that a save is then refused).
 */
export function provideBlockConfigs(provider: BlockConfigsProvider | null): void {
  slot[SLOT] = provider ?? undefined
}

// At least one block: an empty set would let every block through unchecked (sanitizeLayout leaves
// blocks it has no config for as they are).
const hasComponents = (config: unknown): boolean => {
  const components = (config as { components?: unknown } | null | undefined)?.components
  return Boolean(components) && typeof components === 'object' && !Array.isArray(components) && Object.keys(components as object).length > 0
}

/**
 * The block configs the site provided, or null when nothing has provided them yet. Throws when the
 * provider hands back something that is not two configs: better no save than a save checked
 * against nothing.
 */
export function getBlockConfigs(): BlockConfigs | null {
  const provider = slot[SLOT]
  if (!provider) return null
  const configs = provider()
  if (!configs || !hasComponents(configs.page) || !hasComponents(configs.petPage)) {
    throw new Error('provideBlockConfigs was given something other than the page and Pet page block configs.')
  }
  return configs
}
