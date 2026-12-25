// @vitest-environment jsdom
// F37 slice 15: Settings and an update are at the foot of the open left panel, the short status bar and the title
// bar's gear come back with the panel closed, and nothing is drawn twice. The host puts the sidebar, the title bar and
// Simple mode's bar side by side, as the app does.
import { useStore } from '@nanostores/react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { ChatSidebar } from '@/app/chat/sidebar'
import { TitlebarControls } from '@/app/shell/titlebar-controls'
import { group, split } from '@/components/pane-shell/tree/model'
import { $collapsedTreeSides, $layoutTree, $narrowViewport } from '@/components/pane-shell/tree/store'
import { SidebarProvider } from '@/components/ui/sidebar'
import { createPluginContext } from '@/contrib/plugin'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { $statusbarAthenaOnly, setInterfaceMode, setModeContext } from '@/store/interface-mode'
import { $chatOnboardingSolo } from '@/store/onboarding-intro'
import { $statusbarVisible } from '@/store/statusbar-prefs'
import { setTitlebarAppActionsSide, titlebarAppActionsClusterCounts } from '@/store/titlebar-app-actions'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { AppUpdateState } from '../../../electron/athena/app-update-types'
import { $clientConfig } from '../managed/client-config'
import { managedSnapshot, SOL } from '../managed/managed-models-fixture'
import { installSimpleModeItems } from '../managed/simple-mode-items'
import { SimpleStatusbar } from '../managed/simple-statusbar'
import { installAppUpdateStatusItem } from '../update/update-status-item'
import { $appUpdate } from '../update/update-store'

import { $titlebarArrangement } from './titlebar-tools'

const UPDATE: AppUpdateState = {
  checkError: null,
  checkedAt: 1,
  checking: false,
  download: { phase: 'idle' },
  installed: '0.2.0-alpha.12',
  minVersion: '0.2.0-alpha.1',
  notes: '',
  platform: 'macos',
  restartError: null,
  restarting: false,
  status: 'available',
  supported: true,
  version: '0.2.0-alpha.13'
}

function look(on: boolean) {
  const snapshot = managedSnapshot([SOL])

  $clientConfig.set({ ...snapshot, config: { ...snapshot.config, features: { F27: 'on', F37: on ? 'on' : 'off' } } } as never)
}

const noop = () => {}

const Path = () => <output data-testid="path">{useLocation().pathname}</output>

function Bar() {
  const visible = useStore($statusbarVisible)
  const athenaOnly = useStore($statusbarAthenaOnly)

  return visible && athenaOnly ? <SimpleStatusbar /> : null
}

const show = () =>
  render(
    <MemoryRouter>
      <I18nProvider configClient={null} initialLocale="en">
        <SidebarProvider>
          <TitlebarControls onOpenSettings={noop} />
          <ChatSidebar
            currentView="chat"
            onArchiveSession={noop}
            onBranchSession={noop}
            onDeleteSession={noop}
            onLoadMoreSessions={noop}
            onManageCronJob={noop}
            onNavigate={noop}
            onNewSessionInWorkspace={noop}
            onNewSessionSplit={noop}
            onResumeSession={noop}
            onRetrySessions={async () => {}}
            onTriggerCronJob={async () => {}}
          />
          <Bar />
          <Path />
        </SidebarProvider>
      </I18nProvider>
    </MemoryRouter>
  )

const foot = () => window.document.querySelector<HTMLElement>('[data-slot="panel-foot"]')
const bar = () => window.document.querySelector('[data-slot="statusbar"]')
const gear = () => screen.queryByRole('button', { name: 'Open settings' })
const footRows = () => within(foot()!).queryAllByRole('button').map(button => button.textContent)
const closePanel = (closed: boolean) => act(() => $collapsedTreeSides.set(new Set(closed ? ['left' as const] : [])))

let offs: (() => void)[] = []

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  offs = [
    registry.registerMany([
      { area: 'panes', data: { placement: 'left' }, id: 'sessions', render: () => null, title: 'Sessions' },
      { area: 'panes', data: { placement: 'main' }, id: 'workspace', render: () => null, title: 'Chat' }
    ]),
    installSimpleModeItems(),
    installAppUpdateStatusItem(),
    createPluginContext('athena').register({
      area: 'statusBar.right',
      id: 'policy-badge',
      render: () => <span>Athena: full capture</span>
    })
  ]
  setInterfaceMode('simple')
  $layoutTree.set(split('row', [group(['sessions']), group(['workspace'])]))
  $collapsedTreeSides.set(new Set())
  $appUpdate.set(null)
  look(true)
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  $narrowViewport.set(false)
  $chatOnboardingSolo.set(false)
  $appUpdate.set(null)
  $clientConfig.set(null)
  setTitlebarAppActionsSide('right')
  setInterfaceMode('advanced')
})

describe('Settings', () => {
  test.each(['simple', 'advanced'] as const)('%s: in the foot with the panel open, in the title bar with it closed', mode => {
    setInterfaceMode(mode)
    $collapsedTreeSides.set(new Set())
    $layoutTree.set(split('row', [group(['sessions']), group(['workspace'])]))
    show()

    expect(footRows()).toEqual([expect.stringMatching(/^Settings/)])
    expect(gear()).toBeNull()

    closePanel(true)
    expect(foot()).toBeNull()
    expect(gear()).not.toBeNull()

    closePanel(false)
    expect(foot()).not.toBeNull()
    expect(gear()).toBeNull()
  })

  test('is a part of the navigation of the left panel, outside its lists, and opens Settings with one click', () => {
    show()

    const row = within(screen.getByRole('navigation')).getByRole('button', { name: /^Settings/ })

    expect(foot()!.parentElement!.dataset.slot).toBe('sidebar-content')
    expect(foot()!.parentElement!.className).toContain('overflow-hidden')

    expect(row.getAttribute('aria-current')).toBeNull()

    fireEvent.click(row)
    expect(screen.getByTestId('path').textContent).toBe('/settings')
    expect(row.getAttribute('aria-current')).toBe('page')
  })

  test('stays in the title bar in a narrow window, in the first run, and with the row off', () => {
    show()

    act(() => $narrowViewport.set(true))
    expect([foot(), gear() !== null]).toEqual([null, true])

    act(() => $narrowViewport.set(false))
    act(() => $chatOnboardingSolo.set(true))
    expect([foot(), gear() !== null]).toEqual([null, true])

    act(() => $chatOnboardingSolo.set(false))
    act(() => look(false))
    expect([foot(), gear() !== null]).toEqual([null, true])
  })

  test.each(['left', 'right'] as const)('leaves no space behind in the title bar, App Actions %s', side => {
    setTitlebarAppActionsSide(side)
    show()

    for (const closed of [false, true]) {
      closePanel(closed)

      const buttons = (at: string) =>
        window.document.querySelectorAll(`[data-titlebar-cluster="${at}"] button`).length

      expect(titlebarAppActionsClusterCounts(side, 0, 0, 'simple', $titlebarArrangement.get())).toEqual({
        left: buttons('left'),
        right: buttons('right')
      })
    }
  })
})

describe('an update', () => {
  test.each(['simple', 'advanced'] as const)('%s: is a line above Settings, and is said in one place', mode => {
    setInterfaceMode(mode)
    $collapsedTreeSides.set(new Set())
    $layoutTree.set(split('row', [group(['sessions']), group(['workspace'])]))
    $appUpdate.set(UPDATE)
    show()

    expect(footRows()).toEqual([expect.stringMatching(/update/i), expect.stringMatching(/^Settings/)])
    expect(screen.getAllByTestId('athena-update-status')).toHaveLength(1)

    fireEvent.click(screen.getByTestId('athena-update-status'))
    expect(screen.getByTestId('athena-update-popover')).toBeTruthy()
  })
})

describe('the status bar of Simple mode', () => {
  test('is not there with the panel open, and comes back with the panel closed', () => {
    $appUpdate.set(UPDATE)
    show()
    expect(bar()).toBeNull()

    closePanel(true)
    expect(within(bar() as HTMLElement).getByTestId('athena-update-status')).toBeTruthy()
    expect(screen.getAllByTestId('athena-update-status')).toHaveLength(1)
  })

  test('with the row off it is there as before', () => {
    look(false)
    show()

    expect(bar()!.textContent).toBe('Athena: full capture')
  })

  test('the badge that chats are recorded always shows once: in the foot without the bar, else in the bar', () => {
    show()
    expect(within(foot()!).getByText('Athena: full capture')).toBeTruthy()
    expect(screen.getAllByText('Athena: full capture')).toHaveLength(1)

    closePanel(true)
    expect(within(bar() as HTMLElement).getByText('Athena: full capture')).toBeTruthy()
    expect(screen.getAllByText('Athena: full capture')).toHaveLength(1)
  })
})

describe('the profiles under it', () => {
  const profiles = () => screen.queryByRole('group', { name: 'Profiles' })

  test('one profile has nothing to choose, so nothing shows; a second one or a second gateway brings them', () => {
    setInterfaceMode('advanced')
    show()
    expect(profiles()).toBeNull()

    act(() => setModeContext({ profileCount: 2 }))
    expect(profiles()).not.toBeNull()

    act(() => setModeContext({ connectionCount: 2, profileCount: 1 }))
    expect(profiles()).not.toBeNull()
    act(() => setModeContext({ connectionCount: 1 }))
  })

  test('without the look they show as before', () => {
    setInterfaceMode('advanced')
    look(false)
    show()
    expect(profiles()).not.toBeNull()
  })
})
