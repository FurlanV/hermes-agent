// F28 slice 11: the key on Settings › Expedition. The user pastes their workbench key into a password field and
// presses Save key: it is handed to main once and saved, with no tick box (decision 14); the field is cleared and the
// page says "Saved", with no part of the key (decision 13). Another key replaces it; "Remove key" deletes it. Where
// the computer has no secret store the page says the key is kept until Athena quits. A refused key is marked so. The
// page says in three steps how to make a key (the audience "API", an expiry date) and opens the workbench.
// Main is a stand-in (`window.athenaDesktop.expedition`); electron/athena/expedition-credential.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  type AthenaExpeditionApi,
  checkExpeditionKey,
  type ExpeditionKeyState,
  type ExpeditionState
} from '../../../electron/athena/expedition-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { $expedition } from './expedition'
import { AthenaExpeditionSettings, EXPEDITION_KEY_PROBLEMS, EXPEDITION_SETTINGS } from './expedition-settings'
import { installFeaturePolicy } from './feature-policy'
import { LUNA, managedSnapshot } from './managed-models-fixture'

const ADDRESS = 'https://research.apps.dap.sickkids.ca'
const KEY = 'fake-expedition-key-for-tests-0000-not-real-7c4d'
const OTHER_KEY = 'fake-expedition-key-for-tests-1111-not-real-2a9f'

interface FakeMain {
  api: { [Call in keyof AthenaExpeditionApi]: ReturnType<typeof vi.fn<AthenaExpeditionApi[Call]>> }
  baseUrl: null | string
  key: ExpeditionKeyState
  /** Every key the window handed over. */
  keys: string[]
  openExternal: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>
  state: () => ExpeditionState
}

let main: FakeMain
let offPolicy: () => void

function fakeMain(
  key: ExpeditionKeyState = { canSave: true, saved: false },
  baseUrl: null | string = ADDRESS
): FakeMain {
  const fake: FakeMain = {
    api: {
      onChanged: vi.fn(() => () => {}),
      remove: vi.fn(async () => {
        fake.key = { canSave: fake.key.canSave, ...(fake.key.reason ? { reason: fake.key.reason } : {}), saved: false }

        return fake.state()
      }),
      save: vi.fn(async (key: string) => {
        const checked = checkExpeditionKey(key)

        if ('problem' in checked) {
          return { ok: false as const, problem: checked.problem }
        }

        fake.keys.push(key)
        fake.key = { canSave: fake.key.canSave, ...(fake.key.reason ? { reason: fake.key.reason } : {}), saved: true }

        return { ok: true as const, state: fake.state() }
      }),
      status: vi.fn(async () => fake.state())
    },
    baseUrl,
    key,
    keys: [],
    openExternal: vi.fn(async () => {}),
    state: () => ({ baseUrl: fake.baseUrl, key: fake.key })
  }

  return fake
}

const snapshot = (f28: 'off' | 'on' = 'on'): ClientConfigSnapshot => {
  const base = managedSnapshot([LUNA])

  return {
    ...base,
    config: {
      ...base.config,
      features: { ...(base.config.features as object), F28: f28 },
      managed: { ...(base.config.managed as object), features: 'enforce' }
    }
  }
}

function install(fake: FakeMain): void {
  main = fake
  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { expedition: fake.api }
  ;(window as { hermesDesktop?: unknown }).hermesDesktop = { openExternal: fake.openExternal }
}

async function renderPage(fake = fakeMain()) {
  install(fake)
  setClientConfigSnapshot(snapshot())
  render(<AthenaExpeditionSettings />)

  return screen.findByTestId('athena-expedition-settings')
}

const input = () => screen.getByTestId('athena-expedition-key-input') as HTMLInputElement
const statusLine = () => screen.getByTestId('athena-expedition-status-line')

function type(value: string): void {
  fireEvent.change(input(), { target: { value } })
}

/** No part of the key anywhere on the page or in its store. */
function holdsNoPiece(key: string): void {
  const page = window.document.body.innerHTML
  const stored = JSON.stringify($expedition.get())

  for (const piece of [key, key.slice(0, 8), key.slice(-8)]) {
    expect(page.includes(piece), `the page holds ${piece}`).toBe(false)
    expect(stored.includes(piece), `the store holds ${piece}`).toBe(false)
  }
}

beforeEach(() => {
  offPolicy = installFeaturePolicy()
})

afterEach(() => {
  cleanup()
  offPolicy()
  $clientConfig.set(null)
  $expedition.set(null)
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
  delete (window as { hermesDesktop?: unknown }).hermesDesktop
})

describe('saving the key', () => {
  test('a pasted key is handed to main once, the field is cleared, and the page says Saved with no part of it', async () => {
    await renderPage()

    expect(input().type).toBe('password')
    expect(input().autocomplete).toBe('off')
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('no-key')
    expect(screen.queryByText(/remember|save on this computer/i)).toBeNull()

    type(KEY)
    fireEvent.click(screen.getByTestId('athena-expedition-key-save'))

    await waitFor(() => expect(screen.getByTestId('athena-expedition-key-note').textContent).toBe('Saved.'))
    expect(main.keys).toEqual([KEY])
    expect(main.api.save).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('')
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('saved')
    expect(statusLine().textContent).toContain(EXPEDITION_SETTINGS.statusSaved)
    holdsNoPiece(KEY)
  })

  test('another key replaces the saved one', async () => {
    await renderPage(fakeMain({ canSave: true, saved: true }))

    expect(input().placeholder).toBe(EXPEDITION_SETTINGS.keyReplacePlaceholder)
    type(OTHER_KEY)
    fireEvent.click(screen.getByTestId('athena-expedition-key-save'))

    await waitFor(() => expect(main.keys).toEqual([OTHER_KEY]))
    expect(input().value).toBe('')
    holdsNoPiece(OTHER_KEY)
  })

  test('a key that is not one line of visible characters is named, and nothing is sent', async () => {
    await renderPage()

    type('two words')
    fireEvent.click(screen.getByTestId('athena-expedition-key-save'))

    expect((await screen.findByTestId('athena-expedition-key-problem')).textContent).toBe(
      EXPEDITION_KEY_PROBLEMS.invalid
    )
    expect(main.api.save).not.toHaveBeenCalled()
    expect(input().getAttribute('aria-invalid')).toBe('true')
  })

  test('Save key is off while the field is empty', async () => {
    await renderPage()

    expect((screen.getByTestId('athena-expedition-key-save') as HTMLButtonElement).disabled).toBe(true)
    type('   ')
    expect((screen.getByTestId('athena-expedition-key-save') as HTMLButtonElement).disabled).toBe(true)
  })

  test('when main does not answer, the page says so and the field still forgets the key', async () => {
    const fake = fakeMain()
    fake.api.save.mockRejectedValueOnce(new Error('main is gone'))
    await renderPage(fake)

    type(KEY)
    fireEvent.click(screen.getByTestId('athena-expedition-key-save'))

    await waitFor(() =>
      expect(screen.getByTestId('athena-expedition-key-note').textContent).toBe(EXPEDITION_SETTINGS.saveFailed)
    )
    expect(input().value).toBe('')
  })
})

describe('removing the key', () => {
  test('Remove key asks main to delete it, and the page says no key is saved', async () => {
    await renderPage(fakeMain({ canSave: true, saved: true }))

    expect(screen.getByTestId('athena-expedition-group-key').textContent).toContain(EXPEDITION_SETTINGS.removeHint)
    fireEvent.click(screen.getByTestId('athena-expedition-key-remove'))

    await waitFor(() => expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('no-key'))
    expect(main.api.remove).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('athena-expedition-key-remove')).toBeNull()
  })

  test('there is no Remove key while no key is saved', async () => {
    await renderPage()

    expect(screen.queryByTestId('athena-expedition-key-remove')).toBeNull()
  })
})

describe('where the key is kept', () => {
  test('with no secret store the page says, before and after the save, that the key is kept until Athena quits', async () => {
    await renderPage(fakeMain({ canSave: false, reason: 'no_secret_store', saved: false }))

    expect(screen.getByTestId('athena-expedition-key-hint').textContent).toBe(EXPEDITION_SETTINGS.keyMemoryHint)

    type(KEY)
    fireEvent.click(screen.getByTestId('athena-expedition-key-save'))

    await waitFor(() => expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('memory'))
    expect(statusLine().textContent).toContain('until Athena quits')
    expect(statusLine().textContent).toContain(EXPEDITION_SETTINGS.memoryOnly)
    holdsNoPiece(KEY)
  })

  test('a key the workbench refused is marked refused, and is still there to replace or remove', async () => {
    await renderPage(fakeMain({ canSave: true, refused: true, saved: true }))

    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('refused')
    expect(statusLine().textContent).toContain(EXPEDITION_SETTINGS.statusRefusedHint)
    expect(screen.getByTestId('athena-expedition-key-remove')).toBeTruthy()
  })
})

describe('making a key', () => {
  test('three steps name the audience "API" and an expiry date, and the page opens the workbench', async () => {
    await renderPage()

    const steps = screen.getByTestId('athena-expedition-steps')
    expect(steps.querySelectorAll('li')).toHaveLength(3)
    expect(steps.textContent).toContain('the audience "API"')
    expect(steps.textContent).toContain('an expiry date')
    expect(steps.textContent).toContain('for Athena alone')

    fireEvent.click(screen.getByTestId('athena-expedition-open-workbench'))
    expect(main.openExternal).toHaveBeenCalledWith(ADDRESS)
  })

  test('with no workbench named there is nothing to open', async () => {
    await renderPage(fakeMain({ canSave: true, saved: false }, null))

    expect(screen.getByTestId('athena-expedition-steps')).toBeTruthy()
    expect(screen.queryByTestId('athena-expedition-open-workbench')).toBeNull()
  })
})

describe('with row F28 off', () => {
  test('the page shows nothing and asks main nothing', async () => {
    install(fakeMain())
    setClientConfigSnapshot(snapshot('off'))
    render(<AthenaExpeditionSettings />)

    await act(async () => {})
    expect(screen.queryByTestId('athena-expedition-settings')).toBeNull()
    expect(main.api.status).not.toHaveBeenCalled()
  })
})
