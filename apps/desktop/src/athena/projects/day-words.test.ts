// F39 slice 06: the words of a project's Overview for none, one and many, with fixed clocks.
import { describe, expect, test } from 'vitest'

import {
  aboutWords,
  decidedWords,
  fixLabel,
  queuedWords,
  quietWords,
  rerunWords,
  runningWords,
  sinceWords,
  timeName,
  undoWords,
  untilWords,
  whyWords
} from './day-words'
import { outOfMemory, PROPOSAL_TOKEN, question, twoFixes, working } from './work-fixture'

const NOW = new Date(2027, 0, 8, 9, 0)
const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).getTime()
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

describe('when', () => {
  test('the user was there last', () => {
    expect(sinceWords(at(7, 17, 10) / 1000, NOW)).toBe(`Since you left yesterday at ${clock(at(7, 17, 10))}`)
    expect(sinceWords(at(8, 8) / 1000, NOW)).toBe(`Since you left today at ${clock(at(8, 8))}`)
    expect(sinceWords(at(2, 8) / 1000, NOW)).toBe(`Since you left on Jan 2 at ${clock(at(2, 8))}`)
  })

  test('a job ends at the latest', () => {
    expect(untilWords(at(8, 22, 30), NOW)).toBe(clock(at(8, 22, 30)))
    expect(untilWords(at(9, 6, 30), NOW)).toBe(`tomorrow at ${clock(at(9, 6, 30))}`)
    expect(untilWords(at(11, 6, 30), NOW)).toBe(`Jan 11 at ${clock(at(11, 6, 30))}`)
    expect(runningWords(7200, at(8, 22, 30), NOW)).toBe(
      `Running on HPC for 2 h. It ends by ${clock(at(8, 22, 30))} at the latest.`
    )
    // What is not known is left out, and never guessed.
    expect(runningWords(7200, null, NOW)).toBe('Running on HPC for 2 h.')
    expect(runningWords(null, null, NOW)).toBe('Running on HPC.')
  })
})

test('a quiet night says what still runs', () => {
  expect(quietWords([])).toBe('Nothing changed.')
  expect(quietWords(['count.sh'])).toBe('Nothing changed. count.sh still runs.')
  expect(quietWords(['count.sh', 'plot.sh'])).toBe('Nothing changed. 2 jobs still run.')
})

test('the times to choose, and minutes that are a guess', () => {
  expect([0, 1, 2].map(place => timeName([30, 120, 480], place))).toEqual(['30 minutes', '2 hours', 'The day'])
  expect([5, 60, 72].map(aboutWords)).toEqual(['about 5 min', 'about 1 h', 'about 1 h 12 min'])
})

describe('why a row is where it is', () => {
  const waiting = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ item_id: `w_${index}`, ref: null, title: `Part ${index + 1}` }))

  test.each([
    [1, 'Part 1 waits for it.'],
    [2, 'Part 1 and Part 2 wait for it.'],
    [4, 'Part 1 and 3 more wait for it.']
  ])('%i tickets wait for it', (count, words) => {
    expect(whyWords([{ count, what: 'unblocks' }], waiting(count), NOW)).toBe(words)
  })

  test('it is due, or has waited', () => {
    expect(whyWords([{ at: at(11, 12) / 1000, what: 'due' }], [], NOW)).toBe('It is due on Jan 11.')
    expect(whyWords([{ at: at(5, 12) / 1000, what: 'due' }], [], NOW)).toBe('It was due on Jan 5.')
    expect([0, 1, 6].map(days => whyWords([{ days, what: 'waited' }], [], NOW))).toEqual([
      'It is new.',
      'It has waited a day.',
      'It has waited 6 days.'
    ])
  })

  test('the strongest first', () => {
    expect(
      whyWords(
        [
          { count: 1, what: 'unblocks' },
          { days: 2, what: 'waited' }
        ],
        waiting(1),
        NOW
      )
    ).toBe('Part 1 waits for it. It has waited 2 days.')
  })
})

describe('a rerun', () => {
  test('has what is another on its button, and the most it may take beside it', () => {
    const one = outOfMemory()
    expect(fixLabel(one, one.fixes[0]!)).toBe('Rerun with 2 GB')
    expect(rerunWords(one, one.fixes)).toBe('Worst case for the rerun: 2 GB, 4 CPUs, no GPU, for 2 hours, 8 CPU hours.')

    const two = twoFixes()
    expect(two.fixes.map(fix => fixLabel(two, fix))).toEqual(['Rerun with 128 GB', 'Rerun with 16 hours'])
    expect(rerunWords(two, two.fixes)).toContain('Rerun with 16 hours: 11 tasks, each 64 GB')
    expect(rerunWords(two, [])).toBe('')

    const same = { ...one.fixes[0]!, values: one.runs[0]!.asked_for }
    expect(fixLabel(one, same)).toBe('Run it again')
  })

  test('that waits says how much memory it asked for', () => {
    expect(queuedWords(working().runs[0]!)).toBe('Queued on HPC with 64 GB.')
    expect(queuedWords({ ...working().runs[0]!, asked_for: {} })).toBe('Queued on HPC.')
  })
})

test('what the user did', () => {
  const undo = {
    answer: null,
    ask: null,
    asked: false,
    at: 1,
    event_id: 1,
    from: 'needs_you',
    job: null,
    kind: 'answered',
    label: null,
    refused: null,
    run: null,
    to: 'done'
  }

  expect(decidedWords(question(), { ...undo, label: 'Keep a copy' })).toBe('Decided: Keep a copy')
  expect(decidedWords(question(), undo)).toBe('Marked as done')
  expect(decidedWords(question(), { ...undo, to: 'later' })).toBe('Moved to Later')

  const [again, first] = working().runs
  const item = { ...working(), runs: [{ ...again!, asked_for: { ...again!.asked_for, memory: '128G' } }, { ...first!, asked_for: again!.asked_for }] }
  expect(decidedWords(item, { ...undo, job: 'waiting', kind: 'run', run: again!.token })).toBe('Decided: rerun with 128 GB')
  // One with no job before it: Athena proposed it.
  const only = { ...item, runs: [{ ...again!, previous: PROPOSAL_TOKEN }] }
  expect(decidedWords(only, { ...undo, job: 'waiting', kind: 'run', run: again!.token })).toBe('Decided: start the job')
})

test('an undo says what it does about the job', () => {
  expect(undoWords('waiting', '4210', null)).toContain('Job 4210 waits in the queue and has not started.')
  expect(undoWords('running', '4210', 7200)).toContain('Job 4210 has run for 2 h.')
  expect(undoWords('running', null, null)).toContain('The job runs now.')
  expect(undoWords('ended', '4210', null)).toContain('nothing to cancel')
})
