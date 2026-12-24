// F36 slice 17: the mark of a job's or a run's state.
// - A failed job can be told from a completed one without the colour: another icon, and the word.
// - Every Slurm end state has a look; a word no look is known for is plain text.
// - The colours reach 4.5:1 on Athena's surfaces, light and dark.
import { contrastRatio } from '@hermes/shared/color'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { athenaTheme } from '@/athena/theme'

import { JOB_LOOK_COLORS, type JobLook, JobStateMark, slurmJobLook } from './job-state-mark'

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
    const icons = (Object.keys(JOB_LOOK_COLORS) as JobLook[]).map(look => {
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

test.each([
  ['light', athenaTheme.colors],
  ['dark', athenaTheme.darkColors!]
] as const)('every colour reads on the %s surfaces', (mode, colors) => {
  for (const [look, color] of Object.entries(JOB_LOOK_COLORS)) {
    for (const surface of [colors.background, colors.card, colors.popover, colors.sidebarBackground!]) {
      expect(contrastRatio(color[mode], surface), `${look} on ${surface}`).toBeGreaterThanOrEqual(4.5)
    }
  }
})
