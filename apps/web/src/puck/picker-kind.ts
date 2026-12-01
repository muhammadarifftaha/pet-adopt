// Marks a custom page builder field as a picker, so the catalogue for AI assistants can explain it
// ("an image: { id, url, alt }") without running it. The mark is a symbol-keyed property: Puck never
// reads it, an object spread keeps it, and the field's type stays as it was.
const PICKER = Symbol.for('pet-adopt.picker-kind')

export type PickerKind = 'media' | 'pet'

/** Returns the same field, marked. */
export function markPicker<T extends object>(field: T, kind: PickerKind): T {
  return Object.assign(field, { [PICKER]: kind })
}

export function pickerKindOf(field: unknown): PickerKind | null {
  const kind = field && typeof field === 'object' ? (field as { [PICKER]?: unknown })[PICKER] : undefined
  return kind === 'media' || kind === 'pet' ? kind : null
}
