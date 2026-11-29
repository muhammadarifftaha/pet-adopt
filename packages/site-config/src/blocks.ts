// Stands in for the site's `pet-adopt.blocks.ts` (the page builder blocks its plugins add, loaded by
// the browser as well as the server). The engine imports this name, never a path into the site, and
// `withPetAdopt()` points it at the site's own file in every module graph. Loaded as it is, it
// throws: an empty list here would quietly stop every plugin block from showing.
import type { AnyPluginBlock } from '@pet-adopt/plugin-sdk'

import { notApplied } from './not-applied'

const blocks: AnyPluginBlock[] = notApplied('blocks', 'pet-adopt.blocks.ts')

export default blocks
