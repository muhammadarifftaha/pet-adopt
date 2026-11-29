// Stands in for the site's `pet-adopt.config.ts` (its plugins). The engine imports this name, never a
// path into the site, and `withPetAdopt()` points it at the site's own file in every module graph.
// Loaded as it is, it throws: the engine must never run without the site's plugin list.
import type { Config } from '@pet-adopt/plugin-sdk'

import { notApplied } from './not-applied'

const config: Config = notApplied('config', 'pet-adopt.config.ts')

export default config
