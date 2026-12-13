// F28 slice 11: the key on Settings › Expedition. The user pastes their workbench key into a password field and
// presses Save key: it is handed to main once and saved, with no tick box (decision 14); the field is cleared and the
// page says "Saved", with no part of the key (decision 13). Another key replaces it; "Remove key" deletes it. Where
// the computer has no secret store the page says the key is kept until Athena quits. A refused key is marked so. The
// page says in three steps how to make a key (the audience "API", an expiry date) and opens the workbench.
// Slice 12: "Test connection" asks main, with the saved key or the one in the field (saved by main only when the
// workbench takes it, and the field is then cleared), and says in words how it ended, or the user the workbench named.
// Slice 47: a key of the user's that expires within 14 days is named with its date, and how to make a new one.
// Slice 16: "Pause Expedition access" asks main to turn the switch; the page says what main says.
// Main is a stand-in (`window.athenaDesktop.expedition`); electron/athena/expedition-credential.test.ts and
// expedition-connection.test.ts cover main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  type AthenaExpeditionApi,
  checkExpeditionKey,
  EXPEDITION_TEST_FAILURES,
  type ExpeditionKeyState,
  type ExpeditionState,
  type ExpeditionTestFailure
} from '../../../electron/athena/expedition-types'

import { $clientConfig, type ClientConfigSnapshot, setClientConfigSnapshot } from './client-config'
import { $expedition, $expeditionTest } from './expedition'
import { EXPEDITION_EXPIRY } from './expedition-expiry'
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
  /** What main's next connection tests answer, in order (then: passed). */
  outcomes: (ExpeditionTestFailure | 'passed')[]
  /** Whether main says the agent's Expedition access is paused. */
  paused: boolean
  state: () => ExpeditionState
  /** Every typed key a test carried (`null`: the saved key). */
  tested: (null | string)[]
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
      pause: vi.fn(async (paused: boolean) => {
        fake.paused = paused

        return fake.state()
      }),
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
      status: vi.fn(async () => fake.state()),
      test: vi.fn(async (key?: string) => {
        fake.tested.push(key ?? null)
        const outcome = fake.outcomes.shift() ?? 'passed'

        if (outcome === 'passed') {
          if (key !== undefined) {
            fake.keys.push(key)
          }

          fake.key = { canSave: fake.key.canSave, saved: true }

          return { ok: true as const, state: fake.state(), username: 'researcher1' }
        }

        if (key === undefined && (outcome === 'key_refused' || outcome === 'no_audience')) {
          fake.key = { ...fake.key, refused: true }
        }

        return { failure: outcome, ok: false as const, state: fake.state() }
      })
    },
    baseUrl,
    key,
    keys: [],
    openExternal: vi.fn(async () => {}),
    outcomes: [],
    paused: false,
    state: () => ({ baseUrl: fake.baseUrl, key: fake.key, ...(fake.paused ? { paused: true as const } : {}) }),
    tested: []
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
  $expeditionTest.set({ running: false })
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

describe('Test connection', () => {
  const testButton = () => screen.getByTestId('athena-expedition-test') as HTMLButtonElement
  const result = () => screen.findByTestId('athena-expedition-test-result')

  test('with the saved key: a valid key shows the user the workbench named', async () => {
    await renderPage(fakeMain({ canSave: true, saved: true }))

    fireEvent.click(testButton())

    expect((await result()).textContent).toBe('Connected to the workbench as researcher1.')
    expect(main.tested).toEqual([null])
  })

  test('each failure says its own words; a refused key is marked refused', async () => {
    const fake = fakeMain({ canSave: true, saved: true })
    fake.outcomes = ['unreachable', 'no_audience']
    await renderPage(fake)

    fireEvent.click(testButton())
    await waitFor(async () => expect((await result()).textContent).toBe(EXPEDITION_TEST_FAILURES.unreachable))
    expect((await result()).textContent).toContain('only from the hospital network or its VPN')
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('saved')

    fireEvent.click(testButton())
    await waitFor(async () => expect((await result()).textContent).toBe(EXPEDITION_TEST_FAILURES.no_audience))
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('refused')
  })

  test('with a key in the field: it is tested before it is saved, and the field is cleared once main took it', async () => {
    await renderPage()

    expect(testButton().disabled).toBe(true)
    type(KEY)
    expect(testButton().disabled).toBe(false)
    expect(screen.getByTestId('athena-expedition-status').textContent).toContain(EXPEDITION_SETTINGS.testTyped)

    fireEvent.click(testButton())

    await waitFor(async () => expect((await result()).getAttribute('data-athena-expedition-test')).toBe('passed'))
    expect(main.tested).toEqual([KEY])
    expect(main.api.save).not.toHaveBeenCalled()
    expect(input().value).toBe('')
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('saved')
    holdsNoPiece(KEY)
  })

  test('a typed key the workbench refuses stays in the field, and nothing is saved', async () => {
    const fake = fakeMain()
    fake.outcomes = ['key_refused']
    await renderPage(fake)

    type(KEY)
    fireEvent.click(testButton())

    await waitFor(async () => expect((await result()).textContent).toBe(EXPEDITION_TEST_FAILURES.key_refused))
    expect(main.keys).toEqual([])
    expect(input().value).toBe(KEY)
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('no-key')
  })

  test('a typed text that is not a key is named, and nothing is sent', async () => {
    await renderPage(fakeMain({ canSave: true, saved: true }))

    type('two words')
    fireEvent.click(testButton())

    expect((await screen.findByTestId('athena-expedition-key-problem')).textContent).toBe(
      EXPEDITION_KEY_PROBLEMS.invalid
    )
    expect(main.api.test).not.toHaveBeenCalled()
  })

  test('there is nothing to test with no key and none typed, or with no workbench named', async () => {
    await renderPage()
    expect(testButton().disabled).toBe(true)
    cleanup()

    await renderPage(fakeMain({ canSave: true, saved: true }, null))
    expect(testButton().disabled).toBe(true)
  })

  test('when main does not answer the page says the test could not run', async () => {
    const fake = fakeMain({ canSave: true, saved: true })
    fake.api.test.mockRejectedValueOnce(new Error('main is gone'))
    await renderPage(fake)

    fireEvent.click(testButton())
    await waitFor(async () => expect((await result()).textContent).toBe(EXPEDITION_SETTINGS.testFailed))
  })
})

describe('before a key expires (slice 47)', () => {
  const SOON = { comment: 'Athena on the laptop', expiresAt: '2026-12-20T12:00:00.000Z' }
  const NO_COMMENT = { comment: '', expiresAt: '2026-12-24T12:00:00.000Z' }

  test('a key that expires within 14 days is named with its date, with how to make a new one', async () => {
    const fake = fakeMain({ canSave: true, saved: true })
    const plain = fake.state
    fake.state = () => ({ ...plain(), expiring: [SOON, NO_COMMENT] })
    await renderPage(fake)

    const warning = await screen.findByTestId('athena-expedition-expiry')

    expect(warning.textContent).toContain(EXPEDITION_EXPIRY.title)
    expect(warning.textContent).toContain('The key "Athena on the laptop" expires on December 20, 2026.')
    expect(warning.textContent).toContain('A key with no comment expires on December 24, 2026.')
    expect(warning.textContent).toContain(EXPEDITION_EXPIRY.howToReplace)
    expect(EXPEDITION_EXPIRY.title).toBe('A workbench key expires within 14 days')
    expect(EXPEDITION_EXPIRY.howToReplace).toMatch(/Make a key for Athena/)
  })

  test('with no key near its end there is no warning', async () => {
    await renderPage(fakeMain({ canSave: true, saved: true }))

    expect(screen.queryByTestId('athena-expedition-expiry')).toBeNull()
  })
})

describe('Pause Expedition access (slice 16)', () => {
  const toggle = () => screen.getByTestId('athena-expedition-pause')
  const hint = () => screen.getByTestId('athena-expedition-pause-hint')

  test('the switch asks main to pause, and the page and the strip say what main says', async () => {
    await renderPage(fakeMain({ canSave: true, saved: true }))

    expect(screen.getByTestId('athena-expedition-group-access').textContent).toContain(EXPEDITION_SETTINGS.pause)
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(hint().textContent).toBe(EXPEDITION_SETTINGS.pauseHint)

    fireEvent.click(toggle())

    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(main.api.pause).toHaveBeenCalledWith(true)
    expect(hint().getAttribute('data-athena-expedition-paused')).toBe('yes')
    expect(hint().textContent).toBe(EXPEDITION_SETTINGS.pausedHint)
    expect(hint().textContent).toContain('Test connection still works')
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('paused')
    expect(statusLine().textContent).toContain(EXPEDITION_SETTINGS.statusPaused)
    // Test connection is still there to press.
    expect((screen.getByTestId('athena-expedition-test') as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
    expect(main.api.pause).toHaveBeenLastCalledWith(false)
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('saved')
  })

  test('a pause main holds from before shows as on', async () => {
    const fake = fakeMain()
    fake.paused = true
    await renderPage(fake)

    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(statusLine().getAttribute('data-athena-expedition-status')).toBe('paused')
  })

  test('when main does not answer, the page says so and the switch stays as it was', async () => {
    const fake = fakeMain()
    fake.api.pause.mockRejectedValue(new Error('no answer'))
    await renderPage(fake)

    fireEvent.click(toggle())

    await waitFor(() =>
      expect(screen.getByTestId('athena-expedition-pause-failed').textContent).toBe(EXPEDITION_SETTINGS.pauseFailed)
    )
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })

  test('the words say Athena and never Hermes', () => {
    for (const text of [
      EXPEDITION_SETTINGS.pause,
      EXPEDITION_SETTINGS.pauseHint,
      EXPEDITION_SETTINGS.pausedHint,
      EXPEDITION_SETTINGS.statusPausedHint
    ]) {
      expect(text).not.toMatch(/hermes/i)
    }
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
