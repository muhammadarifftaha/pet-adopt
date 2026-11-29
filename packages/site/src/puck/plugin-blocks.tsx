// Page builder blocks that plugins add (`definePluginBlock` in @pet-adopt/plugin-sdk, listed in
// apps/web/pet-adopt.blocks.ts). Each one is turned into a Puck block here: its options become
// fields, what its loader returns arrives in one render-only prop (`pluginData`, never saved), and
// its `render` is called with checked options.
//
// Shared by the editor (browser) and the public site (server), like every block: no hooks, no
// server-only imports. The loader itself is reached through Puck's metadata
// (`fetchPluginBlock`: src/puck/plugin-block-data.ts on the site, a server action in the editor).
import React from 'react'
import type { ComponentConfig, Config } from '@puckeditor/core'
import type { AnyPluginBlock, PluginBlockField } from '@pet-adopt/plugin-sdk'

import { isObject, PLUGIN_DATA_PROP, pluginBlockOptions, pluginBlockProblems, type Json } from '@pet-adopt/core/puck/plugin-block-options'
import { PluginChoiceField } from './plugin-choice-field'
import type { PuckSiteMetadata } from './types'

// The option checks are pure and live in ./plugin-block-options, which the server's loader call
// (src/puck/plugin-block-data.ts) uses too. Re-exported here for the callers that know this file.
export { MAX_CHOICE_LENGTH, PLUGIN_BLOCK_NAME, PLUGIN_DATA_PROP, isChoiceValue, pluginBlockOptions, pluginBlockProblems } from '@pet-adopt/core/puck/plugin-block-options'

function toPuckField(block: AnyPluginBlock, key: string, field: PluginBlockField) {
  switch (field.type) {
    case 'choice': {
      const { label, load, empty } = field
      return {
        type: 'custom',
        label,
        // Read by sanitizeLayout: the saved value is an id (text or a number), never an object.
        plainValue: true,
        render: ({ id, value, onChange, readOnly }: { id: string; value: unknown; onChange: (value: string | number | null) => void; readOnly?: boolean }) => (
          <PluginChoiceField id={id} label={label} cacheKey={`plugin-choice:${block.name}:${key}`} load={load} empty={empty} value={value} onChange={onChange} readOnly={readOnly} />
        ),
      }
    }
    case 'text':
    case 'textarea':
      return { type: field.type, label: field.label }
    case 'number':
      return { type: 'number', label: field.label, ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}), ...(field.step !== undefined ? { step: field.step } : {}) }
    case 'select':
    case 'radio':
      return { type: field.type, label: field.label, options: field.options.map((option) => ({ label: option.label, value: option.value })) }
  }
}

type RenderProps = Json & { puck?: { isEditing?: boolean } }

/** Loaded data is an object or a list; anything else (a value saved into a page by hand) counts as none. */
const isLoaded = (value: unknown) => typeof value === 'object' && value !== null

/** One plugin block as a Puck block. */
export function toPuckComponent(block: AnyPluginBlock): ComponentConfig {
  const fields = Object.fromEntries(
    Object.entries(block.fields as Record<string, PluginBlockField | undefined>).flatMap(([key, field]) => (field ? [[key, toPuckField(block, key, field)]] : [])),
  )
  const component = {
    label: block.label,
    defaultProps: { ...(block.defaultProps as Json) },
    fields,
    // What the block shows comes from its plugin's loader, on the site and in the editor alike. A
    // loader that fails, or a site with no way to ask, gives null: the block decides what that looks like.
    //
    // In the editor Puck calls this after every change to the block, a keystroke in a text option
    // included. A block that names the options its loader reads (`dataOptions`) keeps what was
    // loaded while those stay the same (`lastData` is the block as it was resolved last; the
    // loaded data is still in `props`, where the last run put it). A forced run always loads, and
    // so does a block with nothing loaded yet, so a failed load is tried again on the next change.
    resolveData: async ({ props }: { props: Json }, { metadata, lastData, trigger }: { metadata?: unknown; lastData?: { props?: Json } | null; trigger?: string } = {}) => {
      const load = (metadata as Partial<PuckSiteMetadata> | undefined)?.fetchPluginBlock
      const options = pluginBlockOptions(block, props)
      const reads = block.dataOptions as readonly string[] | undefined
      if (load && Array.isArray(reads) && trigger !== 'force' && isObject(lastData?.props) && props[PLUGIN_DATA_PROP] != null) {
        const before = pluginBlockOptions(block, lastData.props)
        if (reads.every((key) => Object.is(before[key], options[key]))) return { props }
      }
      let data: unknown = null
      if (load) {
        try {
          data = (await load(block.name, options)) ?? null
        } catch {
          data = null
        }
      }
      return { props: { ...props, [PLUGIN_DATA_PROP]: data } }
    },
    render: (props: RenderProps) => {
      const editing = Boolean(props.puck?.isEditing)
      const headingLevel = props.headingLevel === 1 || props.headingLevel === 2 ? props.headingLevel : undefined
      let drawn: React.ReactElement | null
      try {
        drawn = block.render({ ...pluginBlockOptions(block, props), data: isLoaded(props[PLUGIN_DATA_PROP]) ? props[PLUGIN_DATA_PROP] : null, editing, headingLevel })
      } catch (error) {
        // One block must not take the page down with it. (This catches the block's own function;
        // a component it returns is drawn later by React and is not covered.)
        console.error(`Plugin block "${block.name}" could not be drawn: ${error instanceof Error ? error.message : String(error)}`)
        drawn = editing ? (
          <div className="container">
            <p className="muted">The {block.label} block could not be drawn, so it is hidden on the site.</p>
          </div>
        ) : null
      }
      // Nothing drawn, nothing to style: a block that is hidden on the site adds no CSS to the page.
      if (drawn === null || drawn === undefined) return <></>
      return (
        <>
          {block.css ? <style>{block.css}</style> : null}
          {drawn}
        </>
      )
    },
  }
  return component as unknown as ComponentConfig
}

/**
 * `config` with the site's plugin blocks added, under a "Plugins" category that only exists when
 * there is at least one. The Pet page template passes only the blocks that set `petPage`. Throws when the list is wrong (a bad name, a clash with a built-in block),
 * so a mistake shows when the site starts, not when a page is drawn.
 */
export function withPluginBlocks<C extends Config>(config: C, blocks: readonly AnyPluginBlock[]): C {
  const problems = pluginBlockProblems(blocks, Object.keys(config.components))
  if (problems.length) throw new Error(`pet-adopt.blocks.ts: ${problems.join(' ')}`)
  if (blocks.length === 0) return config
  return {
    ...config,
    categories: { ...(config.categories ?? {}), plugins: { title: 'Plugins', components: blocks.map((block) => block.name) } },
    components: { ...config.components, ...Object.fromEntries(blocks.map((block) => [block.name, toPuckComponent(block)])) },
  } as C
}
