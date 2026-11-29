# @pet-adopt/site-config

Private, not published yet. Two stand-in modules for a site's own files:

| Name | Stands in for |
| --- | --- |
| `@pet-adopt/site-config/config` | the site's `pet-adopt.config.ts` (its plugins) |
| `@pet-adopt/site-config/blocks` | the site's `pet-adopt.blocks.ts` (the page builder blocks its plugins add) |

The engine imports these names instead of a path into the site, so it can live in a package. Something
must point each name at the site's file: in this repository, `apps/web` does it with `tsconfig.json`
`paths` (the type checker and `tsx`) and `turbopack.resolveAlias` in `next.config.ts` (every Next.js
module graph). Later, `withPetAdopt()` sets the alias and the `pet-adopt` CLI maps the names for its
commands.

Loaded as they are, both modules throw ("withPetAdopt() is not applied in next.config"), so the engine
never runs without the site's plugin list or with an empty list of blocks. Their types are the SDK's
(`Config`, and `AnyPluginBlock[]` as `defineBlocks` returns).
