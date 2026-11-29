// Hands the page builder's block configs to the data layer (src/server/block-configs.ts), which
// checks every saved block against them and refuses to save until they are here. Loading this
// module is the registration: import it, for its side effect, wherever pages can be saved outside a
// server that has run src/instrumentation.ts (scripts such as the seed and check:backend). The
// server itself imports it in `register()`, which Next awaits before it answers any request, so
// its server actions find the configs in place.
//
// Site side: the data layer never imports this file or the configs.
import { provideBlockConfigs } from '@pet-adopt/core/server/block-configs'

import { config } from './config'
import { petPageConfig } from './pet-page-config'

provideBlockConfigs(() => ({ page: config, petPage: petPageConfig }))
