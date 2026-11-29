import { redirect } from 'next/navigation'

// Per request, and may wait for its data: see `instant` in the root layout.
export const instant = false

// Email moved out of Site settings to its own page; old links still work.
export default function OldEmailSettingsPage() {
  redirect('/admin/email')
}
