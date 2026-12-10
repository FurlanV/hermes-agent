// F20 slice 11: the "Trash" section of the HPC page.
// - Each item the agent deleted is a row, newest first as main lists them: where it was, when it was deleted (in
//   words, the exact time in the tooltip) and its size, with "Restore". The size of the trash together is said.
// - "Restore" sends back the item main named and nothing else; restored, the row is gone. A refusal is said on
//   the row, and the item stays.
// - "Empty trash" asks once, as in Settings, and then the list is empty.
// - The list is read when the page opens connected and on Refresh, not on a timer. Paused, it still works.
// - Nothing in the trash: "The trash is empty." Not connected: one line, and no second Connect.
// - With a row off, or in a stock build, the page has no such section and main is asked nothing.
// Main is a stand-in (`window.athenaDesktop.hpcCluster` and `.hpcView`, hpc-view-fixture.ts).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { registry } from '@/contrib/registry'
import { clearNotifications } from '@/store/notifications'
import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import type { HpcTrashRestoreFailure } from '../../../electron/athena/hpc-cluster-types'

import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'
import { $hpcCluster, $hpcClusterTest } from './hpc-cluster'
import { HPC_PAGE_SECTIONS_AREA, HpcPage, installHpcPage } from './hpc-page'
import { HPC_STATUS, installHpcStatusItem } from './hpc-status-item'
import { HPC_TRASH } from './hpc-trash'
import {
  HPC_TRASH_ID,
  HPC_TRASH_NO_ANSWER,
  HPC_TRASH_RESTORE_FAILURES,
  HPC_TRASH_SECTION,
  installHpcTrashSection
} from './hpc-trash-section'
import {
  fakeHpcCluster,
  fakeHpcSessionsView,
  type HpcFixtureRows,
  hpcFixtureSnapshot,
  hpcFixtureTrashItem
} from './hpc-view-fixture'
import { resetLocalModels } from './local-models'
import { installModelPolicy } from './model-policy'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const FOLDER = '/hpf/largeprojects/tcagstor/users/researcher1'
const LONG = `${FOLDER}/results/${'deep/'.repeat(60)}counts.tsv`

/** Newest first, as main lists them. */
const items = () => [
  hpcFixtureTrashItem('summary.txt', 5),
  hpcFixtureTrashItem('run1', 180, { kilobytes: 12_800, kind: 'folder' }),
  hpcFixtureTrashItem('counts.tsv', 3 * 24 * 60, { kilobytes: 2048, originalPath: LONG })
]

interface Setup extends HpcFixtureRows {
  cluster?: Parameters<typeof fakeHpcCluster>[0]
}

let offs: (() => void)[] = []
let cluster: ReturnType<typeof fakeHpcCluster>

const flush = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))

/** The window as boot.ts wires it, connected to the HPC unless told otherwise, with the HPC page open. */
async function boot(setup: Setup = {}) {
  cluster = fakeHpcCluster({ trash: items(), ...setup.cluster })
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = {
    hpcCluster: cluster.api,
    hpcView: fakeHpcSessionsView([]).api,
    policy: { record: vi.fn() }
  }
  offs = [
    installFeaturePolicy(),
    installModelPolicy(),
    installHpcStatusItem(),
    installHpcPage(),
    installHpcTrashSection()
  ]
  setClientConfigSnapshot(hpcFixtureSnapshot(setup))
  await flush()
  render(
    <MemoryRouter>
      <HpcPage />
    </MemoryRouter>
  )
  await flush()
}

const rows = () => screen.queryAllByTestId('athena-hpc-trash-item')
const paths = () => rows().map(row => within(row).getByTestId('athena-hpc-trash-item-path').textContent)

const restore = (index: number) =>
  act(async () => void fireEvent.click(within(rows()[index]!).getByTestId('athena-hpc-trash-restore')))

const total = () => screen.getByTestId('athena-hpc-trash-total').textContent
const press = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)))

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  offs.forEach(off => off())
  offs = []
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $hpcClusterTest.set({ running: false })
  $routeRequest.set(null)
  resetLocalModels()
  clearNotifications()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the "Trash" section of the HPC page', () => {
  test('the items are listed newest first with where each was, when it was deleted and its size', async () => {
    await boot()

    expect(screen.getByRole('heading', { level: 2, name: HPC_TRASH_SECTION.title })).not.toBeNull()
    expect(paths()).toEqual([`${FOLDER}/summary.txt`, `${FOLDER}/run1`, LONG])
    expect(rows().map(row => within(row).getByTestId('athena-hpc-trash-item-details').textContent)).toEqual([
      'Deleted 5 min. ago · 4 KB',
      'Deleted 3 hr. ago · 13 MB · Folder',
      'Deleted 3 days ago · 2 MB'
    ])

    // The exact time is in the tooltip, and so is all of a long path, which is in monospace on one line.
    const first = cluster.main.trash[0]!
    const when = within(rows()[0]!).getByTestId('athena-hpc-trash-item-deleted')

    expect(when.getAttribute('title')).toBe(new Date(first.deletedAt!).toLocaleString())

    const long = within(rows()[2]!).getByTestId('athena-hpc-trash-item-path')

    expect(long.getAttribute('title')).toBe(LONG)
    expect(long.className).toContain('font-mono')
    expect(long.className).toContain('truncate')

    expect(total()).toBe('The trash holds 15 MB.')
    // Read once, when the page opened; the settings row's size is not asked from here.
    expect(cluster.api.trashList).toHaveBeenCalledTimes(1)
    expect(cluster.api.trash).not.toHaveBeenCalled()
    // What names the item to main is shown nowhere.
    expect(screen.getByTestId('athena-hpc-trash').textContent).not.toContain('.athena/trash/2026')
  })

  test('the list is not read on a timer; Refresh reads it again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      await boot()
      await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)))
      expect(cluster.api.trashList).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }

    cluster.main.trash = [hpcFixtureTrashItem('new.txt', 0), ...cluster.main.trash]
    await press('athena-hpc-trash-refresh')
    await flush()
    expect(cluster.api.trashList).toHaveBeenCalledTimes(2)
    expect(paths()[0]).toBe(`${FOLDER}/new.txt`)
    expect(rows()).toHaveLength(4)
  })

  test('"Restore" sends the item main named; restored, the row is gone and the size follows', async () => {
    await boot()

    const second = cluster.main.trash[1]!

    await restore(1)
    await flush()

    expect(cluster.api.trashRestore.mock.calls).toEqual([[second.item]])
    expect(paths()).toEqual([`${FOLDER}/summary.txt`, LONG])
    expect(screen.queryByTestId('athena-hpc-trash-item-failure')).toBeNull()
    expect(total()).toBe('The trash holds 2 MB.')
  })

  test('with something at that path now, the row says nothing was overwritten and the item stays', async () => {
    await boot()
    cluster.main.refuseRestore = 'exists'

    await restore(0)

    const failure = within(rows()[0]!).getByTestId('athena-hpc-trash-item-failure')

    expect(failure.textContent).toBe('Something is at that path now. Nothing was overwritten.')
    expect(failure.getAttribute('role')).toBe('alert')
    expect(rows()).toHaveLength(3)
    expect(cluster.main.trash).toHaveLength(3)
    // The other rows say nothing.
    expect(screen.getAllByTestId('athena-hpc-trash-item-failure')).toHaveLength(1)
  })

  test.each<HpcTrashRestoreFailure>([
    'denied_path',
    'outside_write_folders',
    'athena_folder',
    'not_in_trash',
    'failed'
  ])('a restore main refuses (%s) is said in words, and the item stays', async failure => {
    await boot()
    cluster.main.refuseRestore = failure

    await restore(0)

    expect(within(rows()[0]!).getByTestId('athena-hpc-trash-item-failure').textContent).toBe(
      HPC_TRASH_RESTORE_FAILURES[failure]
    )
    expect(rows()).toHaveLength(3)
  })

  test('when main does not answer a restore the row says so', async () => {
    await boot()
    cluster.api.trashRestore.mockRejectedValueOnce(new Error('refused'))

    await restore(0)

    expect(within(rows()[0]!).getByTestId('athena-hpc-trash-item-failure').textContent).toBe(HPC_TRASH_NO_ANSWER)
    expect(rows()).toHaveLength(3)
  })

  test('an item the trash gives no place for cannot be restored', async () => {
    await boot({ cluster: { trash: [hpcFixtureTrashItem('lost.txt', 1, { deletedAt: null, originalPath: null })] } })

    expect(paths()).toEqual([HPC_TRASH_SECTION.unknownPlace])
    expect(within(rows()[0]!).getByTestId('athena-hpc-trash-item-details').textContent).toBe(
      `${HPC_TRASH_SECTION.unknownTime} · 4 KB`
    )
    expect(within(rows()[0]!).getByTestId<HTMLButtonElement>('athena-hpc-trash-restore').disabled).toBe(true)
  })

  test('"Empty trash" asks once, as in Settings, and then the trash is empty', async () => {
    await boot()

    // The first press only asks; Keep changes nothing.
    await press('athena-hpc-trash-empty')
    expect(screen.getByTestId('athena-hpc-trash-confirm').textContent).toBe(HPC_TRASH.emptyTrashConfirm)
    expect(cluster.api.trash).not.toHaveBeenCalled()
    await act(async () => void fireEvent.click(screen.getByText(HPC_TRASH.emptyTrashCancel)))
    expect(screen.queryByTestId('athena-hpc-trash-confirm')).toBeNull()
    expect(cluster.main.trash).toHaveLength(3)

    await press('athena-hpc-trash-empty')
    await press('athena-hpc-trash-confirm')
    await flush()

    expect(cluster.api.trash.mock.calls).toEqual([['empty']])
    expect(cluster.main.trash).toEqual([])
    expect(rows()).toEqual([])
    expect(screen.getByTestId('athena-hpc-trash-empty-state').textContent).toBe('The trash is empty.')
    // Nothing is left to empty.
    expect(screen.getByTestId<HTMLButtonElement>('athena-hpc-trash-empty').disabled).toBe(true)
  })

  test('with nothing in the trash it says so', async () => {
    await boot({ cluster: { trash: [] } })

    expect(screen.getByTestId('athena-hpc-trash-empty-state').textContent).toBe('The trash is empty.')
    expect(rows()).toEqual([])
    expect(total()).toBe('')
    expect(screen.getByTestId<HTMLButtonElement>('athena-hpc-trash-empty').disabled).toBe(true)
  })

  // F23 slice 11: what is in the trash takes space of the user's quota, said once, with items and with none.
  test('the section says once that the trash counts against the quota until it is emptied, also when empty', async () => {
    const quota = 'They count against your quota until you empty the trash.'

    expect(HPC_TRASH_SECTION.hint).toContain(quota)

    await boot()
    expect(rows()).toHaveLength(3)
    expect(screen.getAllByText(HPC_TRASH_SECTION.hint)).toHaveLength(1)
    cleanup()
    offs.forEach(off => off())

    await boot({ cluster: { trash: [] } })
    expect(screen.getByTestId('athena-hpc-trash-empty-state')).toBeTruthy()
    expect(screen.getAllByText(HPC_TRASH_SECTION.hint)).toHaveLength(1)
    expect(screen.getByTestId('athena-hpc-trash').textContent).toContain(quota)
  })

  test('more items than main lists: the section says so', async () => {
    await boot()
    expect(screen.queryByTestId('athena-hpc-trash-more')).toBeNull()

    cluster.main.trashMore = true
    await press('athena-hpc-trash-refresh')
    await flush()
    expect(screen.getByTestId('athena-hpc-trash-more').textContent).toBe(HPC_TRASH_SECTION.more)
  })

  test('when main cannot look at the trash the section says so', async () => {
    await boot()
    cluster.api.trashList.mockResolvedValueOnce({ failure: 'failed', ok: false })
    await press('athena-hpc-trash-refresh')
    await flush()

    const failure = screen.getByTestId('athena-hpc-trash-failure')

    expect(failure.textContent).toBe(HPC_TRASH_SECTION.failed)
    expect(failure.getAttribute('role')).toBe('alert')
  })

  test('with the agent paused the list is read and an item is restored all the same', async () => {
    await boot({ cluster: { paused: true } })

    expect(rows()).toHaveLength(3)
    await restore(0)
    await flush()
    expect(rows()).toHaveLength(2)
    expect(cluster.main.trash).toHaveLength(2)
  })

  test('not connected: one line that it needs the connection, no second Connect, and main is asked nothing', async () => {
    await boot({ cluster: { signedIn: false } })

    expect(screen.getByTestId('athena-hpc-trash-not-connected').textContent).toBe(HPC_TRASH_SECTION.notConnected)
    expect(screen.queryByTestId('athena-hpc-trash')).toBeNull()
    expect(screen.getAllByRole('button', { name: HPC_STATUS.connect })).toHaveLength(1)
    expect(within(screen.getByTestId(`athena-hpc-page-section-${HPC_TRASH_ID}`)).queryByRole('button')).toBeNull()
    expect(cluster.api.trashList).not.toHaveBeenCalled()

    // Connected, it is read.
    await act(async () => cluster.set({ signedIn: true }))
    await flush()
    expect(cluster.api.trashList).toHaveBeenCalledTimes(1)
    expect(rows()).toHaveLength(3)
  })

  test('the section is at order 30 on the page', async () => {
    await boot()

    const section = registry.getArea(HPC_PAGE_SECTIONS_AREA).find(entry => entry.id === HPC_TRASH_ID)

    expect(section?.order).toBe(30)
    expect(section?.source).toBe('athena')
  })

  test.each([{ f20: 'off' as const }, { f19: 'off' as const }, { variant: 'stock' as const }])(
    'with %o there is no such section',
    async setup => {
      await boot(setup)

      expect(registry.getArea(HPC_PAGE_SECTIONS_AREA)).toEqual([])
      expect(screen.queryByTestId('athena-hpc-trash')).toBeNull()
      expect(cluster.api.trashList).not.toHaveBeenCalled()
    }
  )

  test('a row going off takes the section out', async () => {
    await boot()
    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA).map(entry => entry.id)).toEqual([HPC_TRASH_ID])

    await act(async () => setClientConfigSnapshot(hpcFixtureSnapshot({ f20: 'off' })))
    expect(registry.getArea(HPC_PAGE_SECTIONS_AREA)).toEqual([])
  })
})
