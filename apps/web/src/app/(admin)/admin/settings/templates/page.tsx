import { redirect } from 'next/navigation'

// Per request, and may wait for its data: see `instant` in the root layout.
export const instant = false

// Email templates moved to the Email page; old links still work.
export default function OldEmailTemplatesPage() {
  redirect('/admin/email/templates')
}
