import { accessPermission, can, formatWhen, host, type PluginUser } from '@pet-adopt/plugin-sdk'
import { Badge } from '@pet-adopt/ui/components/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@pet-adopt/ui/components/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@pet-adopt/ui/components/table'
import Link from 'next/link'

import { listForms } from '../server'
import { NewFormButton } from './NewFormButton'
import { PrivacyWarning } from './PrivacyWarning'
import { editHref, responsesHref, spamProtectionHref } from './paths'

// The form builder's home: every form with its responses, and "New form".
export async function FormsList({ user }: { user: PluginUser }) {
  const [forms, privacy, timeZone] = await Promise.all([listForms(), host().privacyPolicy(), host().timeZone()])
  const warning = privacy.policy ? null : <PrivacyWarning settingsHref={privacy.settingsHref} canChoose={can(user.role, 'settings:edit')} />
  const canEdit = can(user.role, accessPermission('all', 'edit'))
  const canSeeResponses = can(user.role, accessPermission('personalData', 'view'))
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Forms appear on the site through the page builder&apos;s Form block. Responses are kept here.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {can(user.role, accessPermission('admin', 'view')) ? (
            <Link href={spamProtectionHref} className="text-sm underline-offset-4 hover:underline">
              Spam protection
            </Link>
          ) : null}
          {canEdit ? <NewFormButton warning={warning} /> : null}
        </div>
      </div>
      {warning}

      {forms.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No forms yet</CardTitle>
            <CardDescription>Make one for adoption applications, volunteer sign-ups or questions, then add it to a page.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Form</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">Fields</TableHead>
                  <TableHead scope="col">Responses</TableHead>
                  <TableHead scope="col">Last response</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {forms.map((form) => (
                  <TableRow key={form.id}>
                    <TableCell className="font-medium">
                      <Link href={editHref(form.id)} className="underline-offset-4 hover:underline">
                        {form.name}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <Badge variant={form.isOpen ? 'default' : 'secondary'}>{form.isOpen ? 'Open' : 'Closed'}</Badge>
                      {form.draft ? (
                        <Badge variant="outline" className="ml-2">
                          Draft: hidden from visitors
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>{form.fieldCount}</TableCell>
                    <TableCell>
                      {canSeeResponses ? (
                        <Link href={responsesHref(form.id)} className="underline-offset-4 hover:underline">
                          {form.responses} {form.responses === 1 ? 'response' : 'responses'}
                        </Link>
                      ) : (
                        <span>
                          {form.responses} {form.responses === 1 ? 'response' : 'responses'}
                        </span>
                      )}
                      {form.unread > 0 && (
                        <Badge variant="outline" className="ml-2">
                          {form.unread} new
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{form.lastResponseAt ? formatWhen(form.lastResponseAt, timeZone) : 'None yet'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
