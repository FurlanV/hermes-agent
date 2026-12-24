/**
 * Which line of a part each line of the editor was (F37 slice 28). The editor is plain text, a point on each line, and
 * a line that is still the same one keeps its owner and its sources.
 *
 * First the same text, wherever it is in the part. Then, for a changed line, its place: between the same two lines, or
 * after or before the same one. What is left of the editor's lines is new, and what is left of the part was deleted.
 */

import type { OverviewText } from '@hermes/shared'

export interface SeenLine {
  id: number
  text: string
}

type Found = readonly (null | number)[]

/** The nearest line that was found, looking up (-1) or down (1) from `at`; null at the end of the part. */
function neighbour(found: Found, at: number, step: -1 | 1): null | number {
  for (let i = at + step; i >= 0 && i < found.length; i += step) {
    if (found[i] !== null) {
      return found[i]!
    }
  }

  return null
}

/** The part's lines as `text` has them, each with the id of the line of `seen` it was, null for a new one. Pure. */
export function matchLines(seen: readonly SeenLine[], text: string): OverviewText[] {
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)

  const ids: (null | number)[] = lines.map(() => null)
  const left = new Set(seen)

  const take = (at: number, line: SeenLine | undefined) => {
    if (line) {
      ids[at] = line.id
      left.delete(line)
    }
  }

  lines.forEach((line, at) =>
    take(
      at,
      seen.find(old => left.has(old) && old.text.trim() === line)
    )
  )

  // The lines a changed one is placed by: those that did not change.
  const before = seen.map(old => (left.has(old) ? null : old.id))
  const after = [...ids]

  for (const step of [-1, 1] as const) {
    lines.forEach((_, at) => {
      if (ids[at] === null) {
        const place = neighbour(after, at, step)

        take(
          at,
          seen.find((old, i) => left.has(old) && neighbour(before, i, step) === place)
        )
      }
    })
  }

  return lines.map((line, at) => ({ id: ids[at], text: line }))
}
