// F37: the rows at the top of the left panel: their order, icons, shortcuts and the open one.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { registry } from '@/contrib/registry'
import { setInterfaceMode } from '@/store/interface-mode'
import { SIDEBAR_NAV_PREFS_AREA } from '@/store/sidebar-nav'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { EXPEDITION_PAGE_ID, installExpeditionPage } from '../managed/expedition-page'
import { HPC_PAGE_ID, installHpcPage } from '../managed/hpc-page'
import { CHATS, preparePanel, renderPanel } from '../panel/panel-fixture'
import { INBOX_PAGE_ROUTE } from '../projects/address'
import { installProjectInbox, PROJECT_INBOX_ID } from '../projects/inbox'
import { $workSummary } from '../projects/summary'

import { installNavOrder, NavIcon, NavShortcut } from './nav'

let restore = () => {}
let offs: (() => void)[] = []

beforeEach(() => {
  restore = preparePanel(CHATS, { F28: 'on' })
  setInterfaceMode('simple')
  offs = [installHpcPage(), installExpeditionPage(), installNavOrder()]
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  restore()
  setInterfaceMode('advanced')
})

const look = (state: 'off' | 'on') => {
  restore()
  restore = applyFoldersConfig({ F28: 'on', F37: state })
}

/** The rows' words, without what is at their right. */
const rows = () =>
  [...document.querySelector('[data-slot="sidebar-menu"]')!.querySelectorAll('button')].map(
    button => button.querySelector('span')!.textContent
  )

const row = (name: string) => screen.getByText(name).closest('button')!

describe('the rows', () => {
  test('stand in the order of the wireframes, with Search second and a row they do not have at the end', () => {
    renderPanel()

    expect(rows()).toEqual(['New session', 'Search', 'Artifacts', 'Capabilities', 'HPC', 'Expedition', 'Messaging'])
  })

  test('stand as before with the look off, and follow the row without a restart', () => {
    look('off')
    renderPanel()
    expect(rows()).toEqual(['New session', 'Capabilities', 'Messaging', 'Artifacts', 'HPC', 'Expedition'])

    act(() => look('on'))
    expect(rows().slice(0, 3)).toEqual(['New session', 'Search', 'Artifacts'])
  })

  test('leave the order to a plugin that has its own', () => {
    offs.push(
      registry.register({
        area: SIDEBAR_NAV_PREFS_AREA,
        data: { order: ['new-session', 'capabilities', 'artifacts'] },
        id: 'plugin-order',
        source: 'plugin'
      })
    )
    renderPanel()

    expect(rows().slice(0, 4)).toEqual(['New session', 'Search', 'Capabilities', 'Artifacts'])
  })
})

describe('the Inbox of all projects (row F39g)', () => {
  const PROJECT_ROWS = { F19: 'on', F20: 'on', F28: 'on', F39: 'on' } as const

  const withRow = (F39g?: 'off' | 'on') => {
    restore()
    restore = preparePanel(CHATS, { ...PROJECT_ROWS, ...(F39g ? { F39g } : {}) })
  }

  /** The whole panel as it is drawn. The ids that React and the libraries make count up over a file. */
  const drawn = () => {
    const { container, unmount } = renderPanel()
    const html = container.innerHTML.replace(/«r[^»]*»|_r_\w+_|radix-[^"\s]+|Dnd\w+-\d+/g, 'id')
    unmount()

    return html
  }

  afterEach(() => $workSummary.set(null))

  test('stands after Search, with the number of the questions of all projects', () => {
    offs.push(installProjectInbox())
    withRow('on')
    $workSummary.set(
      new Map(
        [2, 1, 0].map((needs_you, at) => [
          `p_${at}`,
          { active_at: null, needs_you, project_id: `p_${at}`, queued: {}, running: {} }
        ])
      )
    )
    renderPanel({}, INBOX_PAGE_ROUTE)

    expect(rows().slice(0, 4)).toEqual(['New session', 'Search', 'Inbox', 'Artifacts'])
    expect(row('Inbox').querySelector('[aria-hidden]:not(svg)')?.textContent).toBe('3')
    expect(row('Inbox').textContent).toContain('3 need you')
  })

  test('has no number when nothing waits', () => {
    offs.push(installProjectInbox())
    withRow('on')
    $workSummary.set(new Map())
    renderPanel()

    expect(row('Inbox').textContent).toBe('Inbox')
  })

  test.each([undefined, 'off'] as const)('off (%s): the panel is exactly as without it', F39g => {
    withRow()
    const before = drawn()
    offs.push(installProjectInbox())
    withRow(F39g)

    expect(drawn()).toBe(before)
    expect(before).not.toContain('Inbox')
  })
})

test('the first row is the open one while a new chat is empty', () => {
  const { unmount } = renderPanel()
  expect(row('New session').getAttribute('aria-current')).toBe('page')
  unmount()

  renderPanel({ currentView: 'artifacts' }, '/artifacts')
  expect(row('New session').getAttribute('aria-current')).toBeNull()
  expect(row('Artifacts').getAttribute('aria-current')).toBe('page')
})

test('the icons know the pages of HPC and Expedition by their own ids', () => {
  const Own = () => <i data-testid="own" />

  for (const [id, icon] of [
    ['new-session', 'edit'],
    ['artifacts', 'files'],
    ['capabilities', 'puzzle'],
    [HPC_PAGE_ID, 'server-2'],
    [EXPEDITION_PAGE_ID, 'cloud'],
    [PROJECT_INBOX_ID, 'inbox']
  ]) {
    const { container, unmount } = render(<NavIcon item={{ icon: Own as never, id: id! }} />)

    expect(container.querySelector(`.tabler-icon-${icon}`)).not.toBeNull()
    unmount()
  }

  render(<NavIcon item={{ icon: Own as never, id: 'messaging' }} />)
  expect(screen.getByTestId('own')).toBeTruthy()
})

test('a shortcut is plain words, and key caps with the look off', () => {
  const { container, rerender } = render(<NavShortcut combo="mod+n" />)
  expect(container.textContent).toMatch(/^(⌘N|Ctrl\+N)$/)
  expect(container.querySelector('kbd, [data-slot^="kbd"]')).toBeNull()

  rerender(<NavShortcut />)
  expect(container.textContent).toBe('')

  act(() => look('off'))
  rerender(<NavShortcut combo="mod+n" />)
  expect(container.querySelector('[data-slot="kbd-group"]')).not.toBeNull()
})
