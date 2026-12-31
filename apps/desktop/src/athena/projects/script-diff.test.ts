// F39 slice 11: the lines that differ between the script that ran and the one Athena wrote in its place.
import { expect, test } from 'vitest'

import { scriptDiff } from './script-diff'

const numbered = (count: number, over: Record<number, string> = {}) =>
  `${Array.from({ length: count }, (_, at) => over[at + 1] ?? `line ${at + 1}`).join('\n')}\n`

const said = (before: string, after: string) => scriptDiff(before, after).map(({ kind, text }) => `${kind} ${text}`)

test('a changed line is one that went and one that came, with three lines around it', () => {
  expect(said(numbered(12), numbered(12, { 6: '#SBATCH --mem=2G' }))).toEqual([
    'skipped 2',
    'same line 3',
    'same line 4',
    'same line 5',
    'removed line 6',
    'added #SBATCH --mem=2G',
    'same line 7',
    'same line 8',
    'same line 9',
    'skipped 3'
  ])
})

test('lines that were only added, only taken away, or at both ends', () => {
  expect(said('a\nb\n', 'a\nx\nb\n')).toEqual(['same a', 'added x', 'same b'])
  expect(said('a\nx\nb\n', 'a\nb\n')).toEqual(['same a', 'removed x', 'same b'])
  expect(said('a\nb\nc\n', 'x\nb\nz\n')).toEqual(['removed a', 'added x', 'same b', 'removed c', 'added z'])
  expect(said('', 'a\n')).toEqual(['removed ', 'added a'])
})

test('nothing changed, also when only the ends of the lines or the last one differ', () => {
  expect(said(numbered(5), numbered(5))).toEqual([])
  expect(said('a\r\nb\r\n', 'a\nb')).toEqual([])
})

test('two scripts too long to compare line by line are told as one change', () => {
  const before = numbered(3_000)
  const after = numbered(3_000).replace(/line/g, 'step')

  expect(scriptDiff(before, after).filter(({ kind }) => kind === 'removed')).toHaveLength(3_000)
  expect(scriptDiff(before, after).filter(({ kind }) => kind === 'added')).toHaveLength(3_000)
})
