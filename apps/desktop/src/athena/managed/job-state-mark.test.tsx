// F36 slice 17: the mark of a job's or a run's state.
// - A failed job can be told from a completed one without the colour: another icon, and the word.
// - Every Slurm end state has a look; a word no look is known for is plain text.
// The colours are checked in status-colors.test.tsx.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { JOB_LOOK_STATUS, type JobLook, JobStateMark, JobStateTag, slurmJobLook, slurmJobWord } from './job-state-mark'

afterEach(cleanup)

describe('the look of a Slurm state', () => {
  test.each<[string, JobLook | null]>([
    ['FAILED', 'failed'],
    ['TIMEOUT', 'failed'],
    ['OUT_OF_MEMORY', 'failed'],
    ['NODE_FAIL', 'failed'],
    ['BOOT_FAIL', 'failed'],
    ['DEADLINE', 'failed'],
    ['PREEMPTED', 'failed'],
    ['COMPLETED', 'completed'],
    ['CANCELLED', 'cancelled'],
    ['REVOKED', 'cancelled'],
    ['RUNNING', 'running'],
    ['COMPLETING', 'running'],
    ['PENDING', 'waiting'],
    // An array whose tasks differ.
    ['3 COMPLETED, 2 FAILED', 'failed'],
    ['9 COMPLETED, 1 TIMEOUT', 'failed'],
    ['1 PENDING, 1 RUNNING', 'running'],
    ['3 COMPLETED, 1 CANCELLED', 'cancelled'],
    // Words Athena does not know.
    ['WARP', null],
    ['', null],
    ['constructor', null],
    ['3 COMPLETED, 1 WARP', null],
    ['1 WARP, 3 FAILED', 'failed']
  ])('%s: %s', (state, look) => {
    expect(slurmJobLook(state)).toBe(look)
  })
})

describe('the mark', () => {
  const mark = (look: JobLook | null, text: string) => render(<JobStateMark look={look} text={text} />).container

  test('each look has its own icon beside the word', () => {
    const icons = (Object.keys(JOB_LOOK_STATUS) as JobLook[]).map(look => {
      const shown = mark(look, 'WORD')
      const icon = shown.querySelector('svg')!

      expect(shown.textContent).toBe('WORD')
      expect(icon.getAttribute('aria-hidden')).toBe('true')

      return icon.innerHTML
    })

    expect(new Set(icons).size).toBe(icons.length)
  })

  test('an unknown state is plain text', () => {
    const shown = mark(null, 'WARP')

    expect(shown.textContent).toBe('WARP')
    expect(shown.querySelector('svg')).toBeNull()
    expect(shown.querySelector('[data-job-look]')).toBeNull()
  })
})

// F37 slice 09.
test.each([
  ['RUNNING', 'Running'],
  ['PENDING', 'Waiting'],
  ['COMPLETED', 'Finished'],
  ['FAILED', 'Failed'],
  ['OUT_OF_MEMORY', 'Out of memory'],
  ['TIMEOUT', 'Timed out'],
  ['3 COMPLETED, 2 FAILED', '3 finished, 2 failed'],
  // Words Athena does not know, as they come.
  ['WARP', 'WARP'],
  ['3 COMPLETED, 1 WARP', '3 finished, 1 WARP'],
  ['', '']
])('Slurm`s %s is written "%s"', (state, word) => {
  expect(slurmJobWord(state)).toBe(word)
})

test('the tag says the state by an icon and its word, and keeps the cluster`s own', () => {
  const tag = (look: JobLook | null, text: string, title?: string) =>
    render(<JobStateTag look={look} text={text} title={title} />).container.querySelector<HTMLElement>('[data-slot=athena-job-tag]')!

  const failed = tag('failed', 'Failed', 'Slurm: FAILED')

  expect(failed.textContent).toBe('Failed')
  expect(failed.title).toBe('Slurm: FAILED')
  expect(failed.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(failed.style.getPropertyValue('--job-look-soft')).toBe('var(--status-danger-soft)')

  const unknown = tag(null, 'WARP')

  expect(unknown.textContent).toBe('WARP')
  expect(unknown.querySelector('svg')).toBeNull()
})
