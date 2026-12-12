// F27 slice 08: when the download is ready, the popover and the About card offer "Restart to update". With chats
// running a turn, the button says how many it stops ("Stop 2 chats and update") and lists them: the only
// confirmation, no dialog. A restart that did not happen says why. Main is a stand-in.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { atom } from 'nanostores'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { $sessions } from '@/store/session'

import type { AppUpdateState, AthenaAppUpdateApi } from '../../../electron/athena/app-update-types'

import { AppUpdateActions } from './update-actions'
import { $appUpdate, $runningChats, UPDATE_TEXT, updateView } from './update-store'

const { working } = vi.hoisted(() => ({ working: { current: null as null | ReturnType<typeof atom<readonly string[]>> } }))

vi.mock('@/store/session-states', async importOriginal => {
  const { atom: makeAtom } = await import('nanostores')

  working.current = makeAtom<readonly string[]>([])

  return { ...(await importOriginal<Record<string, unknown>>()), $workingSessionIds: working.current }
})

const setWorking = (ids: string[]) => working.current?.set(ids)

const READY: AppUpdateState = {
  checkError: null,
  checkedAt: 1,
  checking: false,
  download: { payload: '/root/desktop/update-cache/0.2.0-alpha.13/p.tar.gz', phase: 'ready', version: '0.2.0-alpha.13' },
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

function stand(after: AppUpdateState = { ...READY, restarting: true }) {
  const bridge: Pick<AthenaAppUpdateApi, 'apply'> = { apply: vi.fn(async () => after) }

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { update: bridge }

  return bridge
}

const show = (state: AppUpdateState) => render(<AppUpdateActions state={state} view={updateView(state)} />)

const sessions = (titles: Record<string, string>) =>
  $sessions.set(Object.entries(titles).map(([id, title]) => ({ id, title }) as never))

afterEach(() => {
  cleanup()
  setWorking([])
  $sessions.set([])
  $appUpdate.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
})

describe('restart to update', () => {
  test('with no chat running: "Restart to update", which asks main', async () => {
    const bridge = stand()

    show(READY)

    const button = screen.getByTestId('athena-update-restart')

    expect(button.textContent).toBe(UPDATE_TEXT.restart)
    expect(screen.queryByTestId('athena-update-running-chats')).toBeNull()

    await act(async () => void fireEvent.click(button))
    expect(bridge.apply).toHaveBeenCalledTimes(1)
    expect($appUpdate.get()?.restarting).toBe(true)
  })

  test('with chats running, the button names how many it stops and lists them; nothing stops before the click', async () => {
    const bridge = stand()

    sessions({ a: 'Plot the sequencing QC', b: 'Draft the methods section', c: '' })
    setWorking(['a', 'b'])
    show(READY)

    expect(screen.getByTestId('athena-update-restart').textContent).toBe('Stop 2 chats and update')
    expect(screen.getByTestId('athena-update-running-chats').textContent).toContain('Plot the sequencing QC')
    expect(screen.getByTestId('athena-update-running-chats').textContent).toContain('Draft the methods section')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bridge.apply).not.toHaveBeenCalled()
  })

  test('one running chat, untitled: "Stop 1 chat and update", listed as an untitled chat', () => {
    stand()
    sessions({ c: '' })
    setWorking(['c'])
    show(READY)

    expect(screen.getByTestId('athena-update-restart').textContent).toBe('Stop 1 chat and update')
    expect(screen.getByText(UPDATE_TEXT.untitledChat)).toBeTruthy()
  })

  test('more than four chats: four are listed, and the rest counted', () => {
    stand()
    sessions({ a: 'A', b: 'B', c: 'C', d: 'D', e: 'E', f: 'F' })
    setWorking(['a', 'b', 'c', 'd', 'e', 'f'])
    show(READY)

    expect(screen.getByText('and 2 more')).toBeTruthy()
    expect($runningChats.get().count).toBe(6)
  })

  test('while restarting, the button waits', () => {
    stand()
    show({ ...READY, restarting: true })

    const button = screen.getByTestId('athena-update-restart') as HTMLButtonElement

    expect(button.disabled).toBe(true)
    expect(button.textContent).toBe(UPDATE_TEXT.restarting)
  })

  test('a restart that did not happen says why', () => {
    stand()
    show({ ...READY, restartError: 'The Athena launcher did not start (ENOENT).' })

    expect(screen.getByTestId('athena-update-restart-error').textContent).toBe('The Athena launcher did not start (ENOENT).')
  })
})
