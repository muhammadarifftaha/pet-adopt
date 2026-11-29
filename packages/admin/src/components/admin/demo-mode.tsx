'use client'

import React from 'react'

// Whether the admin runs as the public demo (src/lib/demo.ts), for client components deep in a
// screen (the media picker inside the pet form, say). The admin layout, a server component, reads
// `isDemo()` and passes it here as a prop: client code never reads the environment itself. Outside
// that layout (or with the switch off) it is false, the normal admin.

const DemoContext = React.createContext(false)

export function DemoMode({ value, children }: { value: boolean; children: React.ReactNode }) {
  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>
}

/** True in the public demo: draw a `DemoNotice` instead of a control the demo turns off. */
export const useDemo = () => React.useContext(DemoContext)
