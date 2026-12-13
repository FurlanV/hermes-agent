// F28 slice 26: the Trash row of Settings › Expedition (expedition-trash.tsx).
// - What main lists is shown newest first: where each item was, its project, when it was deleted and its size, with
//   Restore. Restore sends back the id main gave, never a place; restored, the row is gone; refused, it says why.
// - "Empty trash" asks once ("Delete for good") and only then asks main; "Keep" asks main nothing.
// - Under level `read` (main's `canChange` false) there is no Restore and no "Empty trash".
// - With no key Athena may send, nothing is asked of main.
// Main is a stand-in (`window.athenaDesktop.expeditionTrash`); electron/athena/expedition-trash.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import type {
  AthenaExpeditionTrashApi,
  ExpeditionTrashItem,
  ExpeditionTrashListResult
} from '../../../electron/athena/expedition-trash-types'

import type { ExpeditionState } from './expedition'
import { EXPEDITION_TRASH, EXPEDITION_TRASH_RESTORE_FAILURES, ExpeditionTrashRow } from './expedition-trash'

const NOW = Date.now()

const item = (name: string, minutes: number, extra: Partial<ExpeditionTrashItem> = {}): ExpeditionTrashItem => ({
  deletedAt: NOW - minutes * 60_000,
  id: `id-${name}`,
  kind: 'file',
  originalPath: `scripts/${name}`,
  projectId: 'p1',
  projectName: 'Pipelines',
  size: 2048,
  trashPath: `.athena/trash/20261213T040000Z-abcdef/${name}`,
  ...extra
})

const STATE: ExpeditionState = {
  baseUrl: 'https://research.apps.dap.sickkids.ca',
  key: { canSave: true, saved: true }
}

function fakeMain(listed: ExpeditionTrashListResult) {
  let answer = listed

  const api = {
    empty: vi.fn<AthenaExpeditionTrashApi['empty']>(async () => {
      answer = { ...(answer as Extract<ExpeditionTrashListResult, { ok: true }>), items: [] }

      return { emptied: 2, failed: 0, ok: true }
    }),
    list: vi.fn<AthenaExpeditionTrashApi['list']>(async () => answer),
    restore: vi.fn<AthenaExpeditionTrashApi['restore']>(async (id: string) => {
      if (id === 'id-taken.py') {
        return { failure: 'exists', ok: false }
      }

      answer = {
        ...(answer as Extract<ExpeditionTrashListResult, { ok: true }>),
        items: (answer as Extract<ExpeditionTrashListResult, { ok: true }>).items.filter(other => other.id !== id)
      }

      return { ok: true, path: 'scripts/x', projectName: 'Pipelines' }
    })
  }

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { expeditionTrash: api }

  return api
}

const listed = (items: ExpeditionTrashItem[], canChange = true): ExpeditionTrashListResult => ({
  canChange,
  items,
  more: false,
  ok: true,
  projects: 1,
  unread: []
})

const flush = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))
const rows = () => screen.queryAllByTestId('athena-expedition-trash-item')
const press = (id: string) => act(async () => void fireEvent.click(screen.getByTestId(id)))

afterEach(() => {
  cleanup()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('the Trash row of Settings › Expedition', () => {
  test('lists what main lists, with where each was, its project, when and its size', async () => {
    fakeMain(
      listed([
        item('a.py', 5),
        item('data', 180, { kind: 'folder', size: null }),
        item('b.py', 60, { originalPath: null })
      ])
    )
    render(<ExpeditionTrashRow state={STATE} />)
    await flush()

    expect(screen.getByText(EXPEDITION_TRASH.title)).toBeTruthy()
    expect(rows().map(row => within(row).getByTestId('athena-expedition-trash-item-path').textContent)).toEqual([
      'scripts/a.py',
      'scripts/data',
      EXPEDITION_TRASH.unknownPlace
    ])
    expect(within(rows()[0]!).getByTestId('athena-expedition-trash-item-details').textContent).toMatch(
      /^Pipelines · Deleted .* · 2 KB$/
    )
    expect(within(rows()[1]!).getByTestId('athena-expedition-trash-item-details').textContent).toMatch(/Folder$/)
    // An item whose record says nothing cannot be restored from here.
    expect((within(rows()[2]!).getByTestId('athena-expedition-trash-restore') as HTMLButtonElement).disabled).toBe(true)
  })

  test('Restore sends the id main gave, and the row goes; a refusal is said and the row stays', async () => {
    const main = fakeMain(listed([item('a.py', 5), item('taken.py', 10)]))

    render(<ExpeditionTrashRow state={STATE} />)
    await flush()

    await act(async () => void fireEvent.click(within(rows()[0]!).getByTestId('athena-expedition-trash-restore')))
    await flush()

    expect(main.restore).toHaveBeenCalledWith('id-a.py')
    expect(rows()).toHaveLength(1)

    await act(async () => void fireEvent.click(within(rows()[0]!).getByTestId('athena-expedition-trash-restore')))
    await flush()

    expect(main.restore).toHaveBeenLastCalledWith('id-taken.py')
    expect(rows()).toHaveLength(1)
    expect(screen.getByTestId('athena-expedition-trash-item-failure').textContent).toBe(
      EXPEDITION_TRASH_RESTORE_FAILURES.exists
    )
  })

  test('"Empty trash" asks once; Keep asks main nothing, "Delete for good" empties', async () => {
    const main = fakeMain(listed([item('a.py', 5), item('b.py', 10)]))

    render(<ExpeditionTrashRow state={STATE} />)
    await flush()

    await press('athena-expedition-trash-empty')
    expect(screen.getByText(EXPEDITION_TRASH.emptyTrashQuestion)).toBeTruthy()
    await act(async () => void fireEvent.click(screen.getByText(EXPEDITION_TRASH.emptyTrashCancel)))
    expect(main.empty).not.toHaveBeenCalled()
    expect(rows()).toHaveLength(2)

    await press('athena-expedition-trash-empty')
    await press('athena-expedition-trash-confirm')
    await flush()

    expect(main.empty).toHaveBeenCalledTimes(1)
    expect(rows()).toHaveLength(0)
    expect(screen.getByTestId('athena-expedition-trash-total').textContent).toBe(EXPEDITION_TRASH.emptied(2))
    expect(screen.getByTestId('athena-expedition-trash-empty-state').textContent).toBe(EXPEDITION_TRASH.trashEmpty)
  })

  test('under level `read` there is no Restore and no "Empty trash"', async () => {
    fakeMain(listed([item('a.py', 5)], false))
    render(<ExpeditionTrashRow state={STATE} />)
    await flush()

    expect(rows()).toHaveLength(1)
    expect(screen.queryByTestId('athena-expedition-trash-restore')).toBeNull()
    expect(screen.queryByTestId('athena-expedition-trash-empty')).toBeNull()
    expect(screen.getByTestId('athena-expedition-trash-read-only').textContent).toBe(EXPEDITION_TRASH.cannotChange)
  })

  test('with no key Athena may send, main is asked nothing; a failed list says why', async () => {
    const main = fakeMain({ failure: 'unreachable', ok: false })

    render(<ExpeditionTrashRow state={{ ...STATE, key: { canSave: true, refused: true, saved: true } }} />)
    await flush()

    expect(main.list).not.toHaveBeenCalled()
    expect(screen.getByTestId('athena-expedition-trash-not-ready').textContent).toBe(EXPEDITION_TRASH.failedKeyRefused)

    cleanup()
    render(<ExpeditionTrashRow state={STATE} />)
    await flush()

    expect(main.list).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('athena-expedition-trash-failure').textContent).toBe(EXPEDITION_TRASH.failedUnreachable)
  })

  test('no session accepted since Athena started: it says there is no trash to show', async () => {
    fakeMain({ canChange: true, items: [], more: false, ok: true, projects: 0, unread: [] })
    render(<ExpeditionTrashRow state={STATE} />)
    await flush()

    expect(screen.getByTestId('athena-expedition-trash-empty-state').textContent).toBe(EXPEDITION_TRASH.noProjects)
    expect((screen.getByTestId('athena-expedition-trash-empty') as HTMLButtonElement).disabled).toBe(true)
  })
})
