/**
 * Thrown when a stand-in module is loaded in place of the site's own file. That only happens when
 * nothing points the name at the site: `withPetAdopt()` (@pet-adopt/next/config) does it in next.config
 * with `turbopack.resolveAlias`, and the pet-adopt CLI will do it for its commands. In the Pet Adopt
 * repository, apps/web's tsconfig.json "paths" maps both names for the type checker and for tsx (the
 * commands and checks).
 */
export function notApplied(name: 'config' | 'blocks', file: string): never {
  throw new Error(
    `@pet-adopt/site-config/${name} was loaded instead of the site's ${file}: withPetAdopt() is not applied in next.config ` +
      `(or, for a script, nothing maps the name to the site's file). Wrap the site's next.config in withPetAdopt(), ` +
      `or run the command through the pet-adopt CLI.`,
  )
}
