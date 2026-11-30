'use client'

import { FieldLabel } from '@puckeditor/core'
import React from 'react'
import useSWR from 'swr'
import type { ActionResult, PluginBlockChoice } from '@pet-adopt/plugin-sdk'

import { callAction } from '@/lib/admin/call-action'

// A plugin block's `choice` option in the page builder's sidebar: a plain <select> filled by the
// plugin's own server action (the editor has no Tailwind, so a native control keeps it simple and
// accessible). Stores the picked entry's value as it was given (a number stays a number), or null.

type Props = {
  id?: string
  label: string
  /** The SWR key: one list per block and option, shared by every instance of that block. */
  cacheKey: string
  load: () => Promise<ActionResult<PluginBlockChoice[]>>
  empty?: string
  value: unknown
  onChange: (value: string | number | null) => void
  readOnly?: boolean
}

const GENERIC = 'Could not load the choices'
/** Longer than any reason worth reading in a sidebar; a plugin's text is cut here. */
const REASON_MAX = 300

async function fetchChoices(load: Props['load']): Promise<PluginBlockChoice[]> {
  // A call that never got an answer (offline, a new deploy) becomes the usual "could not reach the
  // server" text, not the browser's or Next's own message.
  const result = await callAction(load())
  if (!result || result.ok !== true) {
    // The plugin's own words, when it gave any: the action is the plugin's, so its answer is checked.
    const said: unknown = result && result.ok === false ? result.error : null
    throw new Error(typeof said === 'string' && said.trim() ? said.trim().slice(0, REASON_MAX) : GENERIC)
  }
  return Array.isArray(result.data) ? result.data.filter((entry) => entry && typeof entry.label === 'string' && (typeof entry.value === 'string' || typeof entry.value === 'number')) : []
}

export function PluginChoiceField({ id, label, cacheKey, load, empty, value, onChange, readOnly = false }: Props) {
  const { data, error } = useSWR(cacheKey, () => fetchChoices(load))
  const current = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  // Why the list did not load, in the plugin's own words ("Forms is not set up yet..."), under the
  // select: an option's text is cut short in a narrow sidebar and is not read out as a reason.
  // Nothing is added when there is no more to say than the option already does.
  const reasonId = React.useId()
  const reason = error instanceof Error && error.message && error.message !== GENERIC ? error.message : null
  // A saved value the list no longer has (a deleted record) stays selected, so opening the block
  // never changes it by itself.
  const missing = current !== '' && data !== undefined && !data.some((entry) => String(entry.value) === current)
  return (
    <>
      {/* Puck draws no label for a custom field: FieldLabel adds a real <label> around the select. */}
      <FieldLabel label={label} el="label" className="pet-picker">
        <select
          id={id}
          value={current}
          // Puck passes readOnly to custom fields when editing is off (view-only roles).
          disabled={readOnly}
          aria-busy={!data && !error}
          aria-describedby={reason ? reasonId : undefined}
          onChange={(event) => {
            const picked = data?.find((entry) => String(entry.value) === event.target.value)
            onChange(picked ? picked.value : null)
          }}
        >
          <option value="">{error ? GENERIC : !data ? 'Loading…' : data.length ? (empty ?? 'Choose one') : 'Nothing to choose yet'}</option>
          {missing ? <option value={current}>Not found (deleted?)</option> : null}
          {data?.map((entry) => (
            <option key={String(entry.value)} value={String(entry.value)}>
              {entry.label}
              {entry.note ? ` (${entry.note})` : ''}
            </option>
          ))}
        </select>
      </FieldLabel>
      {/* After the label, not in it: inside, the reason would become part of the select's name. */}
      {reason ? (
        <p id={reasonId} className="pet-picker-note">
          {reason}
        </p>
      ) : null}
    </>
  )
}
