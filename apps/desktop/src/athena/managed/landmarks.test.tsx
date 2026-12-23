// F36 slice 20: what a screen reader can jump to and read. Each page has one `main`: the zone that holds the
// workspace, or the full-screen overlay that covers it. A status bar item with no text is named by its title, in every
// variant. (The left panel's `nav` is tested with the panel: src/app/chat/sidebar/chat-sidebar.integration.test.tsx.)
import { cleanup, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

import { DetailColumn } from '@/app/master-detail'
import { OverlayMain, OverlaySplitLayout } from '@/app/overlays/overlay-split-layout'
import { OverlayView } from '@/app/overlays/overlay-view'
import { Panel } from '@/app/overlays/panel'
import { StatusbarControls, type StatusbarItem } from '@/app/shell/statusbar-controls'
import { group } from '@/components/pane-shell/tree/model'
import { TreeGroup } from '@/components/pane-shell/tree/renderer/tree-group'
import { registry } from '@/contrib/registry'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

const noop = () => {}

let removePane = noop

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  removePane()
  removePane = noop
})

/** The window at a path: the terminal's zone, the workspace's zone with a page in it, and an overlay if one is open. */
function showPage(path: string, page: ReactNode, overlay?: ReactNode) {
  removePane = registry.registerMany([
    { area: 'panes', data: { placement: 'main' }, id: 'workspace', render: () => page },
    { area: 'panes', id: 'terminal', render: () => <p>Terminal</p> }
  ])

  render(
    <MemoryRouter initialEntries={[path]}>
      <TreeGroup node={group(['terminal'], { id: 'side' })} />
      <TreeGroup node={group(['workspace'], { id: 'center' })} />
      {overlay}
    </MemoryRouter>
  )
}

describe('the page has one main region', () => {
  test.each([
    ['a chat', '/'],
    ['an open chat', '/20261223_101500_ab12cd'],
    ['HPC', '/hpc'],
    ['Artifacts', '/artifacts']
  ])('%s', (_name, path) => {
    showPage(path, <p>The page</p>)

    expect(within(screen.getByRole('main')).getByText('The page')).toBeTruthy()
  })

  test('Capabilities, whose list and details used to bring their own', () => {
    showPage('/capabilities', <DetailColumn footer="Footer">Details</DetailColumn>)

    expect(within(screen.getByRole('main')).getByText('Details')).toBeTruthy()
  })

  test('Settings, over the workspace', () => {
    showPage(
      '/settings',
      <p>Under it</p>,
      <OverlayView onClose={noop}>
        <OverlaySplitLayout>
          <OverlayMain>Settings page</OverlayMain>
        </OverlaySplitLayout>
      </OverlayView>
    )

    expect(within(screen.getByRole('main')).getByText('Settings page')).toBeTruthy()
  })

  test('Scheduled jobs, a panel over the workspace', () => {
    showPage('/cron', <p>Under it</p>, <Panel onClose={noop}>The jobs</Panel>)

    expect(within(screen.getByRole('main')).getByText('The jobs')).toBeTruthy()
  })

  test("a plugin's page that draws a panel itself", () => {
    showPage('/reports', <Panel onClose={noop}>A report</Panel>)

    expect(within(screen.getByRole('main')).getByText('A report')).toBeTruthy()
  })
})

describe('a status bar item with only an icon has a name', () => {
  const icon = <svg aria-hidden />

  function show(item: Partial<StatusbarItem>) {
    render(
      <MemoryRouter>
        <StatusbarControls items={[{ icon, id: 'item', ...item }]} />
      </MemoryRouter>
    )
  }

  test.each([
    ['button', 'button', { variant: 'action' }],
    ['link', 'link', { href: 'https://example.org', variant: 'link' }],
    ['menu', 'button', { menuItems: [{ id: 'one', label: 'One' }], variant: 'menu' }],
    ['text', 'img', { variant: 'text' }]
  ] as const)('%s', (_name, role, item) => {
    show({ ...item, title: 'Open command center', toggleLabel: 'Command center' })
    expect(screen.getByRole(role, { name: 'Open command center' })).toBeTruthy()

    cleanup()
    show({ ...item, toggleLabel: 'Command center' })
    expect(screen.getByRole(role, { name: 'Command center' })).toBeTruthy()
  })

  test('an item with text keeps its text as its name', () => {
    show({ label: 'Gateway ready', title: 'Why it is ready', variant: 'action' })
    expect(screen.getByRole('button', { name: 'Gateway ready' })).toBeTruthy()

    cleanup()
    show({ label: 'Tokens', title: 'Tokens per second', variant: 'text' })
    expect(screen.getByText('Tokens').closest('[role="img"]')).toBeNull()
  })
})
