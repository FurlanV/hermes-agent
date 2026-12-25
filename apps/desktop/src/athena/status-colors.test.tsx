// F37 slice 05: one set of status colours on Athena's pages.
// - No file in src/athena names a Tailwind colour.
// - Each status can be read on its own fill and on the page, light and dark, with the look on and off.
// - The two names Hermes uses and never defines exist only with the look on.
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

import { JOB_LOOK_STATUS, type JobLook, JobStateMark } from './managed/job-state-mark'
import { declared, type PaintedTheme, paintedTheme, withoutComments } from './painted-theme-fixture'

const here = import.meta.dirname
const css = withoutComments(readFileSync(path.join(here, 'status-colors.css'), 'utf8'))
const STATUSES = ['success', 'warning', 'danger', 'info', 'neutral']

const TAILWIND_COLOR =
  /-(?:amber|black|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|white|yellow|zinc)(?:-\d{2,3})\b/g

afterEach(cleanup)

test('no file in src/athena names a Tailwind colour', () => {
  const files = globSync('**/*.{css,ts,tsx}', { cwd: here }).filter(file => !/\.test\.tsx?$|-fixture\.tsx?$/.test(file))

  expect(files.length).toBeGreaterThan(50)

  expect(
    files.flatMap(file => [...readFileSync(path.join(here, file), 'utf8').matchAll(TAILWIND_COLOR)].map(m => [file, m[0]]))
  ).toEqual([])
})

describe.each(['light', 'dark'] as const)('the status colours in %s mode', mode => {
  let painted: PaintedTheme

  beforeAll(async () => {
    painted = await paintedTheme('athena', mode)
  })

  test.each([true, false])('can be read on their fill and on the page (look on: %s)', look => {
    const selectors = [':root', ...(mode === 'dark' ? [':root.dark'] : [])]

    const shown = painted.with(
      Object.assign(
        {},
        ...[...selectors, ...(look ? selectors.map(selector => `${selector}[data-athena-look]`) : [])].map(selector =>
          declared(css, selector)
        )
      )
    )

    for (const status of STATUSES) {
      for (const surface of ['--dt-background', '--dt-card', '--dt-popover', '--dt-sidebar-bg']) {
        for (const surfaces of [[`var(${surface})`], [`var(${surface})`, `var(--status-${status}-soft)`]]) {
          const layers = surface === '--dt-popover' ? ['var(--dt-background)', ...surfaces] : surfaces

          expect(shown.contrast(`var(--status-${status})`, layers), `${status} on ${layers.join(' + ')}`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })
})

test("Hermes's two undefined names are defined only with the look on", () => {
  expect(Object.keys(declared(css, ':root'))).not.toContain('--ui-danger')
  expect(declared(css, ':root[data-athena-look]')).toMatchObject({
    '--ui-danger': 'var(--status-danger)',
    '--ui-warning': 'var(--status-warning)'
  })
})

test('a job state uses the shared colours, and says its word beside an icon', () => {
  for (const [look, status] of Object.entries(JOB_LOOK_STATUS)) {
    const mark = render(<JobStateMark look={look as JobLook} text="WORD" />).container.querySelector<HTMLElement>('[data-job-look]')!

    expect(declared(css, ':root')).toHaveProperty([`--status-${status}`])
    expect(mark.style.getPropertyValue('--job-look')).toBe(`var(--status-${status})`)
    expect(mark.textContent).toBe('WORD')
    expect(mark.querySelector('svg')).not.toBeNull()
    cleanup()
  }
})
