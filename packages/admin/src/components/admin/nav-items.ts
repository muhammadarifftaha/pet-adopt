import { adminPath } from '@pet-adopt/core/lib/paths'
import type { AdminNavItem } from '@pet-adopt/core/plugins/nav'

// The shapes of a menu entry and of its icon live with the plugin registry, which builds the
// entries for plugin screens (src/plugins/nav.ts, src/plugins/icon.ts); re-exported for the admin.
export type { AdminNavItem, AdminNavSection } from '@pet-adopt/core/plugins/nav'
export type { NavIcon, NavIconNode } from '@pet-adopt/core/plugins/icon'

// The admin's screens, in the order they appear in the navigation. Keep labels meaningful on their
// own and the order the same on every page (WCAG 3.2.3). An item with a `permission` is hidden from
// roles without it (`can` in the plugin SDK); the pages and actions enforce it anyway.
export const ADMIN_NAV: AdminNavItem[] = [
  { href: adminPath(), label: 'Dashboard' },
  { href: adminPath('pets'), label: 'Pets', permission: 'pets:view', section: 'content' },
  { href: adminPath('pages'), label: 'Pages', permission: 'pages:view', section: 'content' },
  { href: adminPath('media'), label: 'Media', permission: 'media:view', section: 'content' },
  // Settings, in the order agreed with the owner: Email, Theme, Users, Authentication, Activity,
  // Site settings.
  // Email: sending (SMTP) and the email templates.
  { href: adminPath('email'), label: 'Email', permission: 'settings:view', section: 'settings' },
  { href: adminPath('theme'), label: 'Theme', permission: 'theme:view', section: 'settings' },
  { href: adminPath('users'), label: 'Users', permission: 'users:view', section: 'settings' },
  // Sign-in rules: which roles must use two-factor, and the archived accounts.
  { href: adminPath('authentication'), label: 'Authentication', permission: 'users:view', section: 'settings' },
  // Everyone sees their own entries; admins and audit see everyone's.
  { href: adminPath('activity'), label: 'Activity', permission: 'activity:own', section: 'settings' },
  // "Site settings", not "Settings": it sits under the Settings heading.
  { href: adminPath('settings'), label: 'Site settings', permission: 'settings:view', section: 'settings' },
  // Account is in the user menu in the header (UserMenu), not here.
]
