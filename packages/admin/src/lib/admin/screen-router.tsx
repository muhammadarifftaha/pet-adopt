import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import React from 'react'

import { adminPath } from '@pet-adopt/core/lib/paths'

import { isRedirectRoute, matchRoute, type RouteDef, type RouteParams } from './route-table'

// The one page behind a catch-all route (`/admin/[[...path]]`, `/edit/[[...path]]`): it matches the
// address against a route table (./route-table.ts), loads that screen's module and draws it. Next
// cannot add routes while it runs and a site should not carry a generated file per screen, so the
// screens are modules and this picks one.
//
// What stays exactly as when every screen was a route file of its own:
//  - a screen is handed `params` and `searchParams` as promises, like a Next page, and does its own
//    checks in its own order (session, permission, `notFound()`, `redirect()`); this router checks
//    nothing but the address;
//  - an address no pattern matches is `notFound()`, before anything is read;
//  - the tab's title comes from the table, or from the screen's `screenMetadata` when the table has
//    none.
//
// Server only in practice (it awaits `params`); it imports nothing from the data layer.

export type SearchParams = Record<string, string | string[] | undefined>

/** What Next hands a `[[...path]]` page. */
export type RouterProps = { params: Promise<{ path?: string[] }>; searchParams: Promise<SearchParams> }

/** What a screen is handed: the pattern's own parts (`{ id }`, `{ plugin, path }`) and the query string. */
export type ScreenProps<Params extends RouteParams = RouteParams> = { params: Promise<Params>; searchParams: Promise<SearchParams> }

/** A screen's module: the screen as its default export, and its title when the table does not fix one. */
export type ScreenModule = {
  // `never`: any props type is accepted here; the router passes ScreenProps.
  default: React.ComponentType<never>
  screenMetadata?: (params: RouteParams) => Metadata | Promise<Metadata>
}

/** One loader per screen key, so a screen's code is only loaded when its address is asked for. */
export type ScreenMap<Screen extends string> = Record<Screen, () => Promise<ScreenModule>>

/**
 * The page's metadata: the matched route's title, else what the screen's module says, else nothing
 * (the layout's default title). `always` is added to every answer (the builders' `noindex`). An
 * address no pattern matches is titled "Not found", like a plugin address no plugin serves.
 */
export async function routerMetadata<Screen extends string>(
  routes: readonly RouteDef<Screen>[],
  screens: ScreenMap<Screen>,
  { params }: Pick<RouterProps, 'params'>,
  always: Metadata = {},
): Promise<Metadata> {
  const { path } = await params
  const match = matchRoute(routes, path)
  if (!match) return { ...always, title: 'Not found' }
  if (isRedirectRoute(match.route)) return always
  if (match.route.title !== undefined) return { ...always, title: match.route.title }
  const { screenMetadata } = await screens[match.route.screen]()
  return { ...always, ...(screenMetadata ? await screenMetadata(match.params) : {}) }
}

/** The page itself: the screen for this address, a redirect for an older address, or `notFound()`. */
export async function ScreenRouter<Screen extends string>({
  routes,
  screens,
  params,
  searchParams,
}: RouterProps & { routes: readonly RouteDef<Screen>[]; screens: ScreenMap<Screen> }) {
  const { path } = await params
  const match = matchRoute(routes, path)
  if (!match) notFound()
  if (isRedirectRoute(match.route)) redirect(adminPath(match.route.redirect))
  const { default: Screen } = await screens[match.route.screen]()
  // The same promise Next gave this page: a screen that never reads the query string never waits for it.
  return React.createElement(Screen as React.ComponentType<ScreenProps>, { params: Promise.resolve(match.params), searchParams })
}
