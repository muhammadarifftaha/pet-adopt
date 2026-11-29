import type { Permission } from '@pet-adopt/plugin-sdk'

import type { NavIcon } from './icon'

// The shape of one entry in the admin's navigation. Types only: the admin's own list (ADMIN_NAV in
// src/components/admin/nav-items.ts, which re-exports these) and the plugin registry's entries for
// plugin screens (`getPluginNav` in ./registry.ts) both use it, so it lives on the registry's side.

/**
 * The sidebar's sections, in this order: Content, then the plugins' screens (their own group, drawn
 * by AdminNav), then Settings. An item without a section (Dashboard) sits above them.
 */
export type AdminNavSection = 'content' | 'settings'

export type AdminNavItem = {
  href: string
  label: string
  /** Which section it is listed in; none: above the sections. Plugin screens are always in Plugins. */
  section?: AdminNavSection
  /** Shown only to roles that have it. */
  permission?: Permission
  /** Drawn instead of the built-in icon for this href. Only plugin screens set it. */
  icon?: NavIcon
}
