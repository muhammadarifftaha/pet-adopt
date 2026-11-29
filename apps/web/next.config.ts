import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

import { withPetAdopt } from '@pet-adopt/next/config'

const dirname = path.dirname(fileURLToPath(import.meta.url))

const nextConfig: NextConfig = {
  // Pet Adopt is built on Cache Components.
  cacheComponents: true,
  partialPrefetching: true,
  // The monorepo root (two levels up): pnpm installs packages there, and the engine's packages and
  // the plugins live outside this app, so Turbopack must be able to read them.
  turbopack: {
    root: path.resolve(dirname, '../..'),
  },
}

// withPetAdopt() adds what the engine needs: the packages loaded from node_modules at runtime, the
// packages Next compiles, the upload size, the security headers and the CSP, the /home redirect, and
// the two names (@pet-adopt/site-config/config and /blocks) that reach pet-adopt.config.ts and
// pet-adopt.blocks.ts. tsconfig.json's "paths" maps the same two names: keep them in step.
export default withPetAdopt(nextConfig, { dir: dirname })
