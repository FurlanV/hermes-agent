// F37 slice 04: the left panel's headings under the look, read from the stylesheet as the browser would match it.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { SidebarDateDivider, SidebarGroupRow } from '@/app/chat/sidebar/chrome'
import { SidebarCronJobsSection } from '@/app/chat/sidebar/cron-jobs-section'
import { SidebarSessionsSection } from '@/app/chat/sidebar/sessions-section'
import { SidebarPanelLabel } from '@/app/shell/sidebar-label'
import { LayoutPicker } from '@/components/pane-shell/tree/renderer/layout-picker'
import { SidebarMenuButton, SidebarProvider } from '@/components/ui/sidebar'
import type { SessionInfo } from '@/hermes'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

const root = document.documentElement
const css = readFileSync(path.join(import.meta.dirname, 'panel.css'), 'utf8')

const day = 86_400
const now = Date.now() / 1000

const session = (id: string, age: number) =>
  ({ id, last_active: now - age * day, message_count: 1, started_at: now - age * day, title: id }) as SessionInfo

const noop = () => {}

const leftPanel = (onToggle: () => void = noop): ReactNode => (
  <>
    <SidebarSessionsSection
      activeSessionId="now"
      emptyState={null}
      grouping="date"
      label="Sessions"
      onArchiveSession={noop}
      onDeleteSession={noop}
      onResumeSession={noop}
      onToggle={onToggle}
      onTogglePin={noop}
      onToggleUnread={noop}
      open
      pinned={false}
      sessions={[session('now', 0), session('old', 1)]}
    />
    <SidebarCronJobsSection
      jobs={[]}
      label="Cron jobs"
      onManageJob={noop}
      onOpenRun={noop}
      onToggle={onToggle}
      onTriggerJob={async () => {}}
      open={false}
    />
  </>
)

/** The style of the element that carries the heading's words, or of the nearest one above that sets it. */
const heading = (words: string) => {
  const text = screen.getByText(words)
  const label = text.closest('[data-slot="sidebar-panel-label"]') ?? text
  const { color, fontSize, fontWeight, textTransform } = getComputedStyle(label)

  return { color, fontSize, fontWeight, textTransform }
}

const QUIET = { color: 'var(--ui-text-tertiary)', fontSize: '0.75rem', fontWeight: '500', textTransform: 'none' }

const caret = (button: HTMLElement) => getComputedStyle(button.querySelector('.codicon')!).opacity

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
  // jsdom has no root font size to turn `rem` into pixels with, so it is read back as written.
  const style = document.createElement('style')
  // Hermes hides an arrow with this class until the pointer is there.
  style.textContent = `.opacity-0 { opacity: 0 }\n${css}`
  document.head.append(style)
})

beforeEach(() => root.setAttribute('data-athena-look', ''))
afterEach(cleanup)

describe('the headings of the left panel', () => {
  test.each(['Sessions', 'Yesterday', 'Cron jobs'])('"%s" is small grey words', words => {
    render(leftPanel())
    expect(heading(words)).toEqual(QUIET)
  })

  test('so are those of the layout picker', () => {
    render(<LayoutPicker />)
    expect(heading('Interface mode')).toEqual(QUIET)
    expect(heading('Templates')).toEqual(QUIET)
  })

  test('there is no square, and a date has no line', () => {
    render(
      <>
        <SidebarPanelLabel>Files</SidebarPanelLabel>
        <SidebarDateDivider label="Last week" />
      </>
    )

    expect(getComputedStyle(screen.getByText('Files').previousElementSibling!).display).toBe('none')
    expect(getComputedStyle(screen.getByText('Last week').nextElementSibling!).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  })

  test('one that opens and closes is a button, and shows its arrow at rest only while it is closed', () => {
    const onToggle = vi.fn()
    render(
      <>
        {leftPanel(onToggle)}
        <SidebarGroupRow
          label="Project"
          lead={null}
          toggle={{ ariaLabel: 'Open the project', onToggle, open: false }}
        />
      </>
    )

    const buttons = [
      screen.getByRole('button', { name: 'Sessions' }),
      screen.getByText('Yesterday').closest('button')!,
      screen.getByRole('button', { name: 'Cron jobs' }),
      screen.getByRole('button', { name: 'Open the project' })
    ]

    expect(buttons.map(caret)).toEqual(['0', '0', '1', '0'])
    fireEvent.click(buttons[1])
    expect(caret(buttons[1])).toBe('1')

    for (const button of buttons) {
      button.focus()
      expect(document.activeElement).toBe(button)
    }

    fireEvent.click(buttons[0])
    expect(onToggle).toHaveBeenCalledOnce()
  })
})

test('a row of the menu has no outline', () => {
  render(
    <SidebarProvider>
      <SidebarMenuButton className="border" tooltip="HPC">
        HPC
      </SidebarMenuButton>
    </SidebarProvider>
  )
  expect(getComputedStyle(screen.getByRole('button', { name: 'HPC' })).borderTopWidth).toBe('0px')
})

test('with the row off nothing here applies', () => {
  root.removeAttribute('data-athena-look')
  render(leftPanel())

  expect(heading('Sessions')).not.toMatchObject({ fontSize: '0.75rem' })
  expect(getComputedStyle(screen.getByText('Sessions').previousElementSibling!).display).not.toBe('none')
  expect(screen.getByText('Sessions').parentElement!.className).toContain('uppercase')
})
