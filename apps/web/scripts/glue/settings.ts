/**
 * What a site's generated route files depend on: where the app folder is, what the public route
 * group is called, and which modules and stylesheets the files import.
 *
 * This folder (scripts/glue) imports only `node:*`: nothing from the app. It is meant to move into
 * the `pet-adopt` command line tool unchanged, where `init` and `upgrade` call the same `render()`.
 */

/** The areas of the app: one folder of route modules each (later, one package entry each). */
export type Area = 'site' | 'admin' | 'editor' | 'auth' | 'setup' | 'handlers'

/** The stylesheets a root layout's route file imports. */
export type StyleKey = 'tailwind' | 'fonts' | 'site' | 'puck' | 'editor'

export type Settings = {
  /** The app folder, relative to the site's root. */
  appDir: string
  /** The route group of the public site, with its brackets. */
  publicGroup: string
  /** Where the public site is served: only the root of the address for now. */
  public: 'root'
  /** The module folder (or package entry) of each area; a template adds `/<module>`. */
  modules: Record<Area, string>
  /** What each stylesheet import names. */
  styles: Record<StyleKey, string>
}

/** The settings of this repository's own site (apps/web): the route modules are in src/routes. */
export const REPOSITORY_SETTINGS: Settings = {
  appDir: 'src/app',
  publicGroup: '(frontend)',
  public: 'root',
  modules: {
    site: '@/routes/site',
    admin: '@/routes/admin',
    editor: '@/routes/editor',
    auth: '@/routes/auth',
    setup: '@/routes/setup',
    handlers: '@/routes/handlers',
  },
  styles: {
    tailwind: '@pet-adopt/ui/globals.css',
    fonts: '@/routes/site/fonts',
    site: '@/routes/site/styles.css',
    puck: '@puckeditor/core/puck.css',
    editor: '@/routes/editor/editor.css',
  },
}
