'use client'

import React from 'react'

// Whether the builders run as the public demo (src/lib/demo.ts), for the parts of the page and
// email builders that offer something the demo turns off (the image picker's upload, Send test).
// The editor layout, a server component, reads `isDemo()` and passes it here as a prop: client code
// never reads the environment itself. Outside that layout (or with the switch off) it is false.
//
// The admin has its own (src/components/admin/demo-mode.tsx); the builders' fields belong to the
// site's layer, which cannot import the admin's.

const EditorDemoContext = React.createContext(false)

export function EditorDemoMode({ value, children }: { value: boolean; children: React.ReactNode }) {
  return <EditorDemoContext.Provider value={value}>{children}</EditorDemoContext.Provider>
}

/** True in the public demo: say what is turned off instead of drawing its control. */
export const useEditorDemo = () => React.useContext(EditorDemoContext)
