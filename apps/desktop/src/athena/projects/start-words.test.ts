import { describe, expect, test } from 'vitest'

import { draftOf } from './start-fixture'
import { briefState, briefWords, readWords, ticketWords } from './start-words'

const all = { chats: 12, files: 63, more_files: false }

describe('what was read', () => {
  test.each([
    [{ chats: 4, files: 2 }, { chats: 4, files: 2, more_files: false }, '4 chats, 2 files'],
    [{ chats: 5, files: 9 }, all, '5 of its 12 chats, 9 of its 63 files'],
    [{ chats: 0, files: 0 }, all, 'none of its 12 chats, none of its 63 files'],
    [{ chats: 1, files: 0 }, { chats: 1, files: 0, more_files: false }, '1 chat'],
    [{ chats: 0, files: 1 }, { chats: 0, files: 1, more_files: false }, '1 file'],
    [{ chats: 0, files: 60 }, { chats: 0, files: 5000, more_files: true }, '60 of its more than 5,000 files']
  ])('%o of %o', ({ chats, files }, there, words) => {
    const draft = { chats, files: Array.from({ length: files }, (_, at) => `${at}.md`) }

    expect(readWords(draft, there)).toBe(`Athena read this project (${words})`)
  })
})

describe('how the brief came to be', () => {
  test.each([
    [draftOf(), 3, 'filled'],
    [draftOf(), 0, 'nothing'],
    [draftOf({ state: 'reading' }), 3, 'reading'],
    [draftOf({ model: 'off', state: 'none' }), 0, 'no_model'],
    [draftOf({ model: 'paused', state: 'none' }), 0, 'paused'],
    [draftOf({ model: 'waiting', state: 'none' }), 0, 'waiting'],
    [draftOf({ state: 'failed', why: 'model' }), 0, 'failed'],
    [draftOf({ model: 'off', state: 'failed', why: 'model' }), 0, 'no_model'],
    [null, 0, null]
  ] as const)('%#', (draft, lines, state) => expect(briefState(draft, lines)).toBe(state))

  test('a failed draft says what failed, also when a newer gateway has another reason', () => {
    const say = (why: string, lines = 0) => briefWords(draftOf({ state: 'failed', why }), lines, all)

    expect(say('places')).toContain('could not tell which files came from the HPC or Expedition')
    expect(say('refused', 2)).toBe(
      'The model refused what the project’s files say. Try again, or go on: click any line to correct it.'
    )
    expect(say('something new')).toContain('Athena could not read this project.')
  })
})

test('what the import makes of the files', () => {
  const rows = (...groups: string[]) => groups.map(group => ({ group })) as never

  expect(ticketWords(rows('ready', 'blocked', 'later', 'decided_against', 'decided_against', 'done'), 0)).toBe(
    '3 go to the backlog. 2 are kept as decided against, so nobody suggests them again. 1 is done.'
  )
  expect(ticketWords(rows('ready', 'decided_against'), 1)).toBe(
    '1 goes to the backlog. 1 is kept as decided against, so nobody suggests it again. 1 stays a file only.'
  )
  expect(ticketWords(rows(), 3)).toBe('3 stay files only.')
})
