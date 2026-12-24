// The Athena desktop plugin (athena client/desktop-plugins/athena) inside this Desktop: the real build, over
// the real SDK, registry and title bar.
// F36 slice 05: the first-run notice is mounted in `titleBar.center`, so the HPC and Expedition pages keep the fixed
// title bar buttons, and nothing is sent until the notice is accepted.
// F36 slice 06: the notice has no X, only "I understand" closes it, and it promises nothing the app cannot do.
// F36 slice 07: the status badge and the settings page show what main answers (`window.athenaDesktop.account`), and
// say the status is unavailable when it cannot tell. The app has no sign-in, so the page says how to sign in.
// F36 slice 19: the "project" text box is behind feature row F36b, off by default. The saved tags stay.
// F36 slice 09: "Your data" on the settings page sends a request for an export, a deletion or a pause, once, and lists
// the earlier ones. The palette and the notice open that page: the notice makes way for Settings, accepts nothing, and
// is back when Settings closes.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { HashRouter, MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { ComposerTopSlot } from '@/app/chat/composer/composer-top-slot'
import { COMPOSER_AREAS, type ComposerDraft, type ComposerMiddleware } from '@/app/chat/composer/contrib'
import type { PaletteContribution } from '@/app/command-palette/contrib'
import { ROUTES_AREA } from '@/app/routes'
import { TitlebarControls } from '@/app/shell/titlebar-controls'
import { createPluginContext } from '@/contrib/plugin'
import { Slot } from '@/contrib/react/slot'
import { registry } from '@/contrib/registry'
import { pluginSettingsHref, SETTINGS_PLUGINS_AREA } from '@/contrib/settings-pages'
import { I18nProvider } from '@/i18n'
import { $activeSessionId, $gatewayState } from '@/store/session'

import type {
  AccountStatus,
  AccountStatusResult,
  DataRequestResult,
  DataRequestsResult,
  DataRequestView
} from '../../../electron/athena/account-types'

import { buildAthenaPlugin, HAS_ATHENA_PLUGIN, loadAthenaPlugin } from './athena-plugin.test-helper'
import { $clientConfig, setClientConfigSnapshot } from './client-config'
import { installFeaturePolicy } from './feature-policy'

const ACCEPT = 'I understand'
const OPEN_DATA = 'Open your data requests'
const PAGES = ['/hpc', '/expedition']

function titleBar(pathname: string) {
  render(
    <MemoryRouter initialEntries={[pathname]}>
      <I18nProvider configClient={null} initialLocale="en">
        <TitlebarControls onOpenSettings={() => {}} />
      </I18nProvider>
    </MemoryRouter>
  )
}

/** The names of the title bar's own buttons, in order. */
function buttonsOn(pathname: string): string[] {
  titleBar(pathname)

  const names = [...window.document.querySelectorAll('[data-titlebar-cluster] button')].map(
    button => button.getAttribute('aria-label') ?? ''
  )

  cleanup()

  return names
}

let disposeRoutes: () => void

beforeEach(() => {
  window.localStorage.clear()
  disposeRoutes = registry.registerMany(
    PAGES.map(path => ({ area: ROUTES_AREA, data: { path }, id: `test-route:${path}`, render: () => null }))
  )
})

afterEach(() => {
  cleanup()
  disposeRoutes()
})

describe('a contribution in titleBar.center', () => {
  test.each(PAGES)('leaves both button clusters on %s', pathname => {
    const dispose = registry.register({ area: 'titleBar.center', id: 'test-notice', render: () => <span>notice</span> })

    try {
      titleBar(pathname)
      expect(screen.getByText('notice')).toBeTruthy()
      expect(screen.getByLabelText('Window controls')).toBeTruthy()
      expect(screen.getByLabelText('App controls')).toBeTruthy()
    } finally {
      act(dispose)
    }
  })
})

describe.skipIf(!HAS_ATHENA_PLUGIN)('the Athena plugin', () => {
  let source: string
  let unload: () => void

  const middleware = () =>
    registry.getArea(COMPOSER_AREAS.middleware).find(item => item.id === 'athena:first-run-gate')!
      .data as unknown as ComposerMiddleware

  beforeAll(() => {
    source = buildAthenaPlugin()
  })

  beforeEach(async () => {
    unload = await loadAthenaPlugin(source)
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
    $gatewayState.set('open')
  })

  afterEach(() => {
    vi.useRealTimers()
    act(() => {
      unload()
      $gatewayState.set('idle')
    })
  })

  /** The app is connected and its start screen has faded out. */
  const started = () => act(() => vi.advanceTimersByTime(1500))

  test('the HPC and Expedition pages have the same title bar buttons as Artifacts', () => {
    const artifacts = buttonsOn('/artifacts')

    expect(artifacts).toContain('Open settings')

    for (const pathname of PAGES) {
      expect(buttonsOn(pathname), pathname).toEqual(artifacts)
    }
  })

  test('on a new install the notice opens and nothing is sent until it is accepted', async () => {
    const draft = { text: 'hello' } as ComposerDraft

    titleBar('/')
    started()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(await middleware().handler(draft)).toBeNull()

    act(() => screen.getByRole('button', { name: ACCEPT }).click())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await middleware().handler(draft)).toBe(draft)

    cleanup()
    titleBar('/hpc')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('the notice waits for the start screen to go, and sending waits for the notice', async () => {
    $gatewayState.set('connecting')
    titleBar('/')
    act(() => vi.advanceTimersByTime(60_000))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await middleware().handler({ text: 'hello' } as ComposerDraft)).toBeNull()

    act(() => $gatewayState.set('open'))
    act(() => vi.advanceTimersByTime(1100))
    expect(screen.queryByRole('dialog'), 'the start screen is still fading').toBeNull()

    started()
    expect(screen.getByRole('dialog')).toBeTruthy()

    // A later drop of the connection does not take it away.
    act(() => $gatewayState.set('connecting'))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  test('only "I understand" closes the notice, and it has the focus', () => {
    titleBar('/')
    started()

    const notice = screen.getByRole('dialog')

    expect(within(notice).getAllByRole('button').map(button => button.textContent)).toEqual([
      OPEN_DATA,
      ACCEPT
    ])
    expect(window.document.activeElement).toBe(screen.getByRole('button', { name: ACCEPT }))

    fireEvent.keyDown(notice, { key: 'Escape' })
    fireEvent.pointerDown(window.document.querySelector('[data-slot="dialog-overlay"]')!)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  test('the notice opens the page it names; that accepts nothing, and the notice is back afterwards', async () => {
    const draft = { text: 'hello' } as ComposerDraft

    window.location.hash = '#/'
    render(
      <HashRouter>
        <I18nProvider configClient={null} initialLocale="en">
          <TitlebarControls onOpenSettings={() => {}} />
        </I18nProvider>
      </HashRouter>
    )
    started()
    expect(screen.getByRole('dialog').textContent).toContain('go to Settings › Plugins › Athena')

    fireEvent.click(screen.getByRole('button', { name: OPEN_DATA }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(window.location.hash).toBe(`#${pluginSettingsHref('athena')}`)
    // The page under it can be used, and still nothing is sent.
    expect(window.document.body.style.pointerEvents).not.toBe('none')
    expect(await middleware().handler(draft)).toBeNull()

    act(() => {
      window.location.hash = '#/'
    })
    expect(await screen.findByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: ACCEPT }))
    expect(await middleware().handler(draft)).toBe(draft)
  })

  test('a user who accepted the notice before is not asked again', () => {
    createPluginContext('athena').storage.set('first-run-ack', 1)
    titleBar('/')
    started()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('the palette entries open the settings page and send nothing', () => {
    const requestData = vi.fn()
    const target = window as unknown as { athenaDesktop?: unknown }
    target.athenaDesktop = { account: { requestData } }

    const entries = registry.getArea('palette').filter(item => item.source === 'plugin:athena')

    expect(entries).toHaveLength(3)

    for (const entry of entries) {
      window.location.hash = '#/'
      ;(entry.data as unknown as PaletteContribution).run()
      expect(window.location.hash).toBe(`#${pluginSettingsHref('athena')}`)
    }

    expect(requestData).not.toHaveBeenCalled()
    delete target.athenaDesktop
  })

  describe('the status, from main', () => {
    const SIGNED_IN: AccountStatus = {
      captureOn: true,
      policyExpiresAt: '2026-12-24T10:00:00.000Z',
      role: 'researcher',
      signedIn: true,
      tier: 'full'
    }

    const SIGNED_OUT: AccountStatus = { captureOn: false, policyExpiresAt: null, role: null, signedIn: false, tier: null }

    const main = window as unknown as { athenaDesktop?: { account: { status: () => Promise<AccountStatusResult> } } }

    /** Main answers this from now on, and the user comes back to the window. */
    const answer = (result: AccountStatusResult) =>
      act(async () => {
        main.athenaDesktop = { account: { status: async () => result } }
        window.dispatchEvent(new Event('focus'))
      })

    const settingsPage = () => {
      const page = registry.getArea(SETTINGS_PLUGINS_AREA).find(item => item.source === 'plugin:athena')!

      return render(<>{page.render!()}</>).container
    }

    afterEach(() => {
      delete main.athenaDesktop
    })

    test('signed in, the badge names the tier and the settings page the role and the tier', async () => {
      render(<Slot area="statusBar.right" />)
      await answer({ ok: true, status: SIGNED_IN })
      expect(screen.getByText('Athena: full capture').title).toContain('Role: researcher')

      await answer({ ok: true, status: { ...SIGNED_IN, tier: 'metadata' } })
      expect(screen.getByText('Athena: metadata only')).toBeTruthy()

      const page = settingsPage()

      await waitFor(() => expect(page.textContent).toContain('Signed in. Role: researcher. Capture tier: metadata'))
    })

    test('signed out, capture is off, and the page says how to sign in with no button that does nothing', async () => {
      render(<Slot area="statusBar.right" />)
      await answer({ ok: true, status: SIGNED_OUT })
      expect(screen.getByText('Athena: capture off')).toBeTruthy()

      const page = settingsPage()

      expect(page.textContent).toContain('Not signed in. Capture is off.')
      expect(page.textContent).toContain('To sign in, ask your Athena admin for a new invite')
      expect(page.textContent).toContain('You are not signed in, so you cannot send a request from here.')
      expect(page.querySelectorAll('button')).toHaveLength(0)
    })

    test('a policy that turns capture off reads as off', async () => {
      render(<Slot area="statusBar.right" />)
      await answer({ ok: true, status: { ...SIGNED_IN, captureOn: false } })
      expect(screen.getByText('Athena: capture off')).toBeTruthy()
    })

    test('with no CLI, or no bridge, the status is unavailable and the plugin keeps working', async () => {
      render(<Slot area="statusBar.right" />)
      expect(await screen.findByText('Athena: status unavailable')).toBeTruthy()

      await answer({ code: 'no_cli', message: 'No command-line tool.', ok: false })
      expect(screen.getByText('Athena: status unavailable').title).toBe('No command-line tool.')
      expect(settingsPage().textContent).toContain('Status unavailable. No command-line tool.')
    })
  })

  describe('your data, on the settings page', () => {
    const STATUS: AccountStatusResult = {
      ok: true,
      status: { captureOn: true, policyExpiresAt: null, role: 'researcher', signedIn: true, tier: 'full' }
    }

    const OLD: DataRequestView = {
      createdAt: '2026-12-01T10:00:00.000Z',
      id: '0b9d1c0e-5a53-4a0e-9f0f-3a4bb3c1d2e4',
      kind: 'export',
      status: 'completed'
    }

    const UNKNOWN: DataRequestResult = { code: 'unknown', message: 'No answer.', ok: false }

    /** Main with a server behind it: a request that is taken is on the list from then on. */
    function server(answer?: () => DataRequestResult | Promise<DataRequestResult>) {
      const kept: DataRequestView[] = [OLD]

      const account = {
        dataRequests: vi.fn(async (): Promise<DataRequestsResult> => ({ ok: true, requests: [...kept] })),
        requestData: vi.fn(async (kind: DataRequestView['kind']): Promise<DataRequestResult> => {
          if (answer) {
            return answer()
          }

          const request: DataRequestView = { ...OLD, id: `new-${kept.length}`, kind, status: 'received' }
          kept.unshift(request)

          return { ok: true, request }
        }),
        status: async () => STATUS
      }

      ;(window as unknown as { athenaDesktop?: unknown }).athenaDesktop = { account }

      return account
    }

    const rows = () => screen.queryAllByRole('listitem').map(row => row.textContent)
    const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
    const said = () => screen.getByRole('status').textContent

    async function openPage() {
      const page = registry.getArea(SETTINGS_PLUGINS_AREA).find(item => item.source === 'plugin:athena')!

      render(
        <I18nProvider configClient={null} initialLocale="en">
          {page.render!()}
        </I18nProvider>
      )
      await waitFor(() => expect(rows().length).toBeGreaterThan(0))
    }

    afterEach(() => {
      delete (window as unknown as { athenaDesktop?: unknown }).athenaDesktop
    })

    test('an export is sent at once and is on the list with its status', async () => {
      const { requestData } = server()

      await openPage()
      expect(rows()).toEqual([expect.stringMatching(/^Export, .*: Closed by the data steward$/)])

      fireEvent.click(button('Ask for an export'))
      await waitFor(() => expect(rows()).toHaveLength(2))
      expect(requestData.mock.calls).toEqual([['export']])
      expect(rows()[0]).toMatch(/^Export, .*: Waiting for the data steward$/)
      expect(said()).toBe('Your request was sent. A data steward will handle it.')
    })

    test.each([
      ['Ask for a deletion', 'delete', 'Deletion'],
      ['Ask for a pause', 'pause', 'Pause']
    ])('%s: asked once; Cancel sends nothing, Send request sends one', async (action, kind, name) => {
      const { requestData } = server()

      await openPage()
      fireEvent.click(button(action))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(requestData).not.toHaveBeenCalled()

      fireEvent.click(button(action))

      const send = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send request' })

      fireEvent.click(send)
      fireEvent.click(send)
      await waitFor(() => expect(rows()).toHaveLength(2))
      expect(requestData.mock.calls).toEqual([[kind]])
      expect(rows()[0]).toContain(`${name}, `)
    })

    /** Enter on the element that has the focus, as a browser has it: a button is clicked unless the key was taken. */
    const enter = (repeat = false) => {
      const target = window.document.activeElement!

      if (fireEvent.keyDown(target, { key: 'Enter', repeat }) && target instanceof HTMLButtonElement) {
        fireEvent.click(target)
      }
    }

    test.each(['Ask for a deletion', 'Ask for a pause'])(
      '%s: an Enter that is held does not also answer the question; a new one does',
      async action => {
        const { requestData } = server()

        await openPage()
        button(action).focus()
        enter()

        const send = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send request' })

        expect(window.document.activeElement).toBe(send)

        await act(async () => {
          enter(true)
          enter(true)
        })
        expect(requestData).not.toHaveBeenCalled()
        expect(screen.getByRole('dialog')).toBeTruthy()

        await act(async () => enter())
        expect(requestData).toHaveBeenCalledTimes(1)
      }
    )

    test('an export: an Enter that is held sends one', async () => {
      const { requestData } = server()

      await openPage()
      button('Ask for an export').focus()
      await act(async () => enter())
      await waitFor(() => expect(button('Ask for an export').disabled).toBe(false))
      button('Ask for an export').focus()
      await act(async () => enter(true))
      expect(requestData).toHaveBeenCalledTimes(1)
    })

    test('while one is being sent no other can be', async () => {
      let finish = (_: DataRequestResult) => {}
      const { requestData } = server(() => new Promise(resolve => (finish = resolve)))

      await openPage()
      fireEvent.click(button('Ask for an export'))
      fireEvent.click(button('Ask for an export'))
      expect(requestData).toHaveBeenCalledTimes(1)

      for (const name of ['Ask for an export', 'Ask for a deletion', 'Ask for a pause']) {
        expect(button(name).disabled, name).toBe(true)
      }

      await act(async () => finish({ ok: true, request: OLD }))
      expect(button('Ask for an export').disabled).toBe(false)
    })

    test('a lost answer: nobody knows whether it arrived, and the list is read again', async () => {
      const { dataRequests } = server(() => UNKNOWN)

      await openPage()
      fireEvent.click(button('Ask for an export'))
      await waitFor(() => expect(said()).toMatch(/^It is not known whether your request arrived/))
      expect(dataRequests).toHaveBeenCalledTimes(2)
    })

    test('offline: it says that nothing was sent', async () => {
      server(() => ({ code: 'unreachable', message: 'The Athena server cannot be reached.', ok: false }))
      await openPage()
      fireEvent.click(button('Ask for an export'))
      await waitFor(() => expect(said()).toBe('Your request was not sent. The Athena server cannot be reached.'))
    })
  })

  describe('the project tag, behind row F36b', () => {
    let uninstall: () => void

    const config = (features: Record<string, string> = {}) =>
      act(() =>
        setClientConfigSnapshot({
          config: { features },
          configVersion: null,
          devOverridesActive: false,
          error: 'missing',
          role: null,
          source: 'bundled',
          verifiedAt: null
        })
      )

    const messageBoxActions = () => render(<ComposerTopSlot area={COMPOSER_AREAS.actions} sessionId="chat-1" />).container

    beforeEach(() => {
      uninstall = installFeaturePolicy()
      createPluginContext('athena').storage.set('tag:chat-1', 'asd-genes')
      $activeSessionId.set('chat-1')
    })

    afterEach(() => {
      act(() => {
        uninstall()
        $clientConfig.set(null)
        $activeSessionId.set(null)
      })
    })

    test('off by default: nothing is drawn, not even an empty box, and the tag stays saved', () => {
      config()
      expect(messageBoxActions().innerHTML).toBe('')
      expect(createPluginContext('athena').storage.get('tag:chat-1', '')).toBe('asd-genes')
    })

    test('with the row on the field is back with the tag saved before, each chat with its own', () => {
      config()
      messageBoxActions()
      config({ F36b: 'on' })
      expect(screen.getByLabelText<HTMLInputElement>('Project tag').value).toBe('asd-genes')

      act(() => $activeSessionId.set('chat-2'))
      expect(screen.getByLabelText<HTMLInputElement>('Project tag').value).toBe('')
    })

    test('the row hides that field only', () => {
      const dispose = registry.register({ area: COMPOSER_AREAS.actions, id: 'other', render: () => <span>other</span> })

      try {
        config()
        expect(messageBoxActions().textContent).toBe('other')
      } finally {
        act(dispose)
      }
    })
  })
})
