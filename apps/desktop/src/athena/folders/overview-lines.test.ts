// F37 slice 28: which line is which after the overview was edited as plain text.
import { expect, test } from 'vitest'

import { matchLines } from './overview-lines'

const part = (...texts: string[]) => texts.map((text, at) => ({ id: at + 1, text }))

const ids = (seen: ReturnType<typeof part>, ...lines: string[]) =>
  matchLines(seen, lines.join('\n')).map(({ id }) => id)

const ABC = part('Rates match', 'Same reference', 'Low depth?')

test('nothing changed: every line is itself, with its text', () => {
  expect(matchLines(ABC, 'Rates match\nSame reference\nLow depth?')).toEqual(ABC)
})

test('empty lines are no lines, and spaces around a text change nothing', () => {
  expect(matchLines(ABC, '\n Rates match \n\nSame reference\nLow depth?\n')).toEqual(ABC)
  expect(matchLines(ABC, ' \n')).toEqual([])
  expect(matchLines([], 'First')).toEqual([{ id: null, text: 'First' }])
})

test.each([
  ['another order', ['Low depth?', 'Rates match', 'Same reference'], [3, 1, 2]],
  ['the middle one of three edited', ['Rates match', 'Another reference', 'Low depth?'], [1, 2, 3]],
  ['the first and the last edited', ['Rates differ', 'Same reference', 'High depth?'], [1, 2, 3]],
  ['all three edited', ['One', 'Two', 'Three'], [1, 2, 3]],
  ['one deleted', ['Rates match', 'Low depth?'], [1, 3]],
  ['one split in two', ['Rates match', 'Same', 'reference', 'Low depth?'], [1, 2, null, 3]],
  ['one more at the top', ['New', 'Rates match', 'Same reference', 'Low depth?'], [null, 1, 2, 3]],
  ['one more at the top, and the middle one edited', ['New', 'Rates match', 'Other', 'Low depth?'], [null, 1, 2, 3]],
  ['one more at the end, and the first deleted', ['Same reference', 'Low depth?', 'New'], [2, 3, null]],
  ['one more at the top, and the last deleted', ['New', 'Rates match', 'Same reference'], [null, 1, 2]],
  ['moved to the top and another edited', ['Low depth?', 'Rates match', 'Other'], [3, 1, 2]],
  ['two joined', ['Rates match, same reference', 'Low depth?'], [1, 3]]
])('%s', (_, lines, expected) => {
  expect(ids(ABC, ...lines)).toEqual(expected)
})

test('two equal texts are two lines, and no id is given twice', () => {
  const twice = part('Check', 'Rates match', 'Check')

  expect(ids(twice, 'Check', 'Rates match', 'Check')).toEqual([1, 2, 3])
  expect(ids(twice, 'Check', 'Check', 'Rates match')).toEqual([1, 3, 2])
  expect(ids(twice, 'Check', 'Rates match', 'Check', 'Check')).toEqual([1, 2, 3, null])
  expect(ids(twice, 'Check', 'Rates match')).toEqual([1, 2])
})
