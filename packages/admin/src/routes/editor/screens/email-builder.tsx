import { can } from '@pet-adopt/plugin-sdk'
import type { Data } from '@puckeditor/core'
import { notFound, redirect } from 'next/navigation'
import React from 'react'

import { EmailEditor } from '#admin/components/admin/editor/EmailEditor'
import { isSystemPurpose, PURPOSE_INFO } from '@pet-adopt/core/lib/email-template'
import { adminPath, editorPath, loginPath } from '@pet-adopt/core/lib/paths'
import { emailContext, getEmailTemplate, getSystemEmail } from '@pet-adopt/core/server/email-templates'
import { getSessionUser } from '@pet-adopt/core/server/session'

// The email builder (Email > Templates). Admins and developers edit; audit looks through it
// read-only.
// `id` is a library template's number, or the name of one of the site's own emails
// (/edit/email/password-reset, /edit/email/test), which are edited in place.
// Its title is in the route table (src/lib/admin/route-table.ts); never indexed (../main.tsx).
// Per request, and may wait for its data: the route file `src/app/(editor)/edit/[[...path]]/page.tsx`
// sets `instant = false` (see `instant` in the root layout).
export default async function EditEmailTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const system = isSystemPurpose(id) ? id : null
  const templateId = system ? null : Number(id)
  if (!system && (!Number.isSafeInteger(templateId) || (templateId as number) < 1)) notFound()

  const user = await getSessionUser()
  if (!user) redirect(loginPath(editorPath(`email/${id}`)))
  if (!can(user.role, 'settings:view')) redirect(adminPath())
  const readOnly = !can(user.role, 'settings:edit')

  if (system) {
    const email = await getSystemEmail(system)
    return (
      <EmailEditor
        target={{ kind: 'system', purpose: system }}
        name={`${PURPOSE_INFO[system].label} email`}
        purpose={system}
        purposeLabel={email.customised ? 'System email · Edited' : 'System email · Unedited'}
        initialData={email.data as unknown as Data}
        ctx={await emailContext({})}
        defaultTo={user.email}
        readOnly={readOnly}
      />
    )
  }

  const template = await getEmailTemplate(templateId as number)
  if (!template || isSystemPurpose(template.purpose)) notFound()

  return (
    <EmailEditor
      target={{ kind: 'template', id: template.id }}
      name={template.name}
      purpose={template.purpose}
      purposeLabel={PURPOSE_INFO[template.purpose].label}
      initialData={template.data as unknown as Data}
      ctx={await emailContext({})}
      defaultTo={user.email}
      readOnly={readOnly}
    />
  )
}
