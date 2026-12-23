// F36 slice 13: Simple mode keeps a short status bar with the capture badge and the HPC, Expedition and update items.
// An item opts in with a mark on its registration (Athena's own) or is known by it (the plugin's capture badge), never
// by its label. Upstream's readouts and other plugins' items stay out. The bar is laid out only while an item draws.
// The host below picks the bar as `controller.tsx` does; the full bar stands in for upstream's.
import { useStore } from '@nanostores/react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { useStatusbarContributions } from '@/app/contrib/panes'
import { StatusbarControls } from '@/app/shell/statusbar-controls'
import { createPluginContext } from '@/contrib/plugin'
import { registry } from '@/contrib/registry'
import { $statusbarAthenaOnly, setInterfaceMode } from '@/store/interface-mode'
import { setOnboardingSurfaceActive } from '@/store/onboarding-presence'
import { $statusbarHiddenIds, $statusbarVisible, toggleStatusbarVisible } from '@/store/statusbar-prefs'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { APP_UPDATE_STATUS_ITEM_ID } from '../../../electron/athena/app-update-types'
import { EXPEDITION_STATUS_ITEM_ID } from '../../../electron/athena/expedition-types'
import { HPC_STATUS_ITEM_ID } from '../../../electron/athena/hpc-view-types'
import { installAppUpdateStatusItem } from '../update/update-status-item'

import { installExpeditionStatusItem } from './expedition-status-item'
import { setFeatureFilter } from './features'
import { installHpcStatusItem } from './hpc-status-item'
import { installSimpleModeItems, showsInSimpleMode, SIMPLE_MODE_ITEM } from './simple-mode-items'
import { SimpleStatusbar } from './simple-statusbar'

function FullBar() {
  return (
    <StatusbarControls
      items={[...useStatusbarContributions('right'), { id: 'approval-mode', label: 'Upstream readout' }]}
      leftItems={useStatusbarContributions('left')}
    />
  )
}

function Host() {
  const visible = useStore($statusbarVisible)
  const athenaOnly = useStore($statusbarAthenaOnly)

  return visible && (athenaOnly ? <SimpleStatusbar /> : <FullBar />)
}

const show = () =>
  render(
    <MemoryRouter>
      <Host />
    </MemoryRouter>
  )

const bar = () => window.document.querySelector('[data-slot="statusbar"]')
/** What `not-has-[>div>*]:hidden` asks. */
const barIsEmpty = () => bar()!.querySelector(':scope > div > *') === null

let offs: (() => void)[] = []

const badge = () =>
  createPluginContext('athena').register({
    area: 'statusBar.right',
    id: 'policy-badge',
    render: () => <span>Athena: full capture</span>
  })

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  offs = [installSimpleModeItems()]
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  setFeatureFilter(null)
  setInterfaceMode('advanced')
  setOnboardingSurfaceActive('onboarding', false)
  $statusbarVisible.set(true)
})

describe('which items stay', () => {
  test('the HPC, Expedition and update items carry the mark', () => {
    offs.push(installHpcStatusItem(), installExpeditionStatusItem(), installAppUpdateStatusItem())

    expect(
      registry
        .getArea('statusBar.right')
        .filter(showsInSimpleMode)
        .map(item => item.id)
    ).toEqual([HPC_STATUS_ITEM_ID, EXPEDITION_STATUS_ITEM_ID, APP_UPDATE_STATUS_ITEM_ID])
  })

  test('the capture badge is known by its registration, not by its label', () => {
    const area = 'statusBar.right'

    expect(showsInSimpleMode({ area, id: 'athena:policy-badge', source: 'plugin:athena' })).toBe(true)
    expect(showsInSimpleMode({ area, id: 'athena:other', source: 'plugin:athena' })).toBe(false)
    expect(showsInSimpleMode({ area, id: 'x:policy-badge', source: 'plugin:x', title: 'Athena' })).toBe(false)
  })

  test("another source's item stays out, marked or not", () => {
    const area = 'statusBar.right'

    expect(showsInSimpleMode({ area, data: SIMPLE_MODE_ITEM, id: 'x:item', source: 'plugin:x' })).toBe(false)
    expect(showsInSimpleMode({ area, data: SIMPLE_MODE_ITEM, id: 'item', source: 'core' })).toBe(false)
    expect(showsInSimpleMode({ area, id: 'item', source: 'athena' })).toBe(false)
  })
})

describe('the bar in Simple mode', () => {
  test('shows the capture badge, and none of the other items', () => {
    offs.push(
      badge(),
      registry.register({ area: 'statusBar.right', id: 'kanban:chip', render: () => <span>Kanban</span> }),
      registry.register({ area: 'statusBar.left', data: { id: 'page', label: 'Page item' }, id: 'page-0' })
    )
    setInterfaceMode('simple')
    show()

    expect(screen.getByText('Athena: full capture')).toBeTruthy()
    expect(bar()!.textContent).toBe('Athena: full capture')
    expect(barIsEmpty()).toBe(false)
  })

  test('appears when the plugin registers after the mode was applied, and goes with it', () => {
    setInterfaceMode('simple')
    show()
    expect(bar()).toBeNull()

    let remove = () => {}
    act(() => void (remove = badge()))
    expect(screen.getByText('Athena: full capture')).toBeTruthy()

    act(() => remove())
    expect(bar()).toBeNull()
  })

  test('takes no space while its items draw nothing', () => {
    offs.push(installHpcStatusItem(), installExpeditionStatusItem(), installAppUpdateStatusItem())
    setInterfaceMode('simple')
    show()

    expect(barIsEmpty()).toBe(true)
    expect(bar()!.classList.contains('not-has-[>div>*]:hidden')).toBe(true)
  })

  test('leaves out an item its feature row refuses', () => {
    offs.push(badge())
    setFeatureFilter(entry => entry !== 'statusbar:athena:policy-badge')
    setInterfaceMode('simple')
    show()

    expect(barIsEmpty()).toBe(true)
  })

  test("is upstream's whole bar while onboarding needs it", () => {
    offs.push(badge())
    setInterfaceMode('simple')
    setOnboardingSurfaceActive('onboarding', true)
    show()

    expect(screen.getByText('Upstream readout')).toBeTruthy()
    expect(screen.getByText('Athena: full capture')).toBeTruthy()
  })

  test('hides and comes back for the session, never as the whole bar', () => {
    offs.push(badge())
    setInterfaceMode('simple')
    show()

    act(() => toggleStatusbarVisible())
    expect(bar()).toBeNull()

    act(() => toggleStatusbarVisible())
    expect(bar()!.textContent).toBe('Athena: full capture')
  })
})

describe('Advanced', () => {
  test('is unchanged: the whole bar, shown or hidden as the user chose', () => {
    offs.push(badge())
    show()
    expect(screen.getByText('Upstream readout')).toBeTruthy()

    act(() => $statusbarVisible.set(false))
    expect(bar()).toBeNull()
  })

  test("switching modes keeps the user's own show and hide choices", () => {
    offs.push(badge())
    $statusbarVisible.set(false)
    const hiddenItems = $statusbarHiddenIds.get()

    setInterfaceMode('simple')
    show()
    expect(screen.getByText('Athena: full capture')).toBeTruthy()
    act(() => toggleStatusbarVisible())

    act(() => setInterfaceMode('advanced'))
    expect(bar()).toBeNull()
    expect($statusbarHiddenIds.get()).toEqual(hiddenItems)
  })
})
