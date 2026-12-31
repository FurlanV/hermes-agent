/** The lines that differ between two scripts (F39 slice 11), with a few lines around them. Pure. */

export type LineKind = 'added' | 'removed' | 'same' | 'skipped'

export interface ScriptLine {
  kind: LineKind
  text: string
}

/** How many unchanged lines stand around a change. */
const AROUND = 3

/** The most pairs of lines that are compared. Beyond it, what is between the first and the last change is one change. */
const MOST_PAIRS = 4_000_000

const linesOf = (text: string): string[] => text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')

const as = (kind: LineKind, lines: readonly string[]): ScriptLine[] => lines.map(text => ({ kind, text }))

/** Between the parts both have at the start and at the end: the longest common subsequence of the lines. */
function middle(before: readonly string[], after: readonly string[]): ScriptLine[] {
  const width = after.length + 1

  if (before.length * after.length > MOST_PAIRS) {
    return [...as('removed', before), ...as('added', after)]
  }

  /** How many lines are the same from each pair of places on. */
  const same = new Uint32Array((before.length + 1) * width)

  for (let old = before.length - 1; old >= 0; old--) {
    for (let now = after.length - 1; now >= 0; now--) {
      same[old * width + now] =
        before[old] === after[now]
          ? same[(old + 1) * width + now + 1]! + 1
          : Math.max(same[(old + 1) * width + now]!, same[old * width + now + 1]!)
    }
  }

  const found: ScriptLine[] = []
  let old = 0
  let now = 0

  while (old < before.length && now < after.length) {
    if (before[old] === after[now]) {
      found.push({ kind: 'same', text: after[now]! })
      old++
      now++
    } else if (same[(old + 1) * width + now]! >= same[old * width + now + 1]!) {
      found.push({ kind: 'removed', text: before[old++]! })
    } else {
      found.push({ kind: 'added', text: after[now++]! })
    }
  }

  return [...found, ...as('removed', before.slice(old)), ...as('added', after.slice(now))]
}

/** Every line, or `null` when the two are the same. */
function allLines(before: string, after: string): null | ScriptLine[] {
  const [old, now] = [linesOf(before), linesOf(after)]
  const least = Math.min(old.length, now.length)
  let start = 0
  let end = 0

  while (start < least && old[start] === now[start]) {
    start++
  }

  if (start === old.length && start === now.length) {
    return null
  }

  while (end < least - start && old[old.length - 1 - end] === now[now.length - 1 - end]) {
    end++
  }

  return [
    ...as('same', now.slice(0, start)),
    ...middle(old.slice(start, old.length - end), now.slice(start, now.length - end)),
    ...as('same', now.slice(now.length - end))
  ]
}

/** What changed; empty when nothing did. A gap is one line `skipped`, whose text is how many lines it stands for. */
export function scriptDiff(before: string, after: string): ScriptLine[] {
  const lines = allLines(before, after) ?? []
  const near = new Set(lines.flatMap(({ kind }, at) => (kind === 'same' ? [] : Array.from({ length: 2 * AROUND + 1 }, (_, by) => at + by - AROUND))))
  const shown: ScriptLine[] = []
  let gap = 0

  const close = () => {
    if (gap > 0) {
      shown.push({ kind: 'skipped', text: String(gap) })
      gap = 0
    }
  }

  lines.forEach((line, at) => {
    if (near.has(at)) {
      close()
      shown.push(line)
    } else {
      gap++
    }
  })

  if (shown.length > 0) {
    close()
  }

  return shown
}
