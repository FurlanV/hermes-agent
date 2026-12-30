// v0.23.6 draws the Hermes wing on a new chat and on the page shown when the window cannot load. In the Athena build
// both show Athena's mark; a stock build keeps the wing.
import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { act, cleanup, render, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { Thread } from '@/components/assistant-ui/thread'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'
import { showBootFailure } from '@/lib/boot-failure'
import { stubResizeObserver } from '@/test/jsdom'

import athenaBrand from './brand-plugin'
import { setAthenaBrandForTests } from './brand-text'
import branding from './branding.json'
import { $clientConfig, setClientConfigSnapshot } from './managed/client-config'

beforeAll(stubResizeObserver)

afterEach(() => {
  cleanup()
  setAthenaBrandForTests(null)
  $clientConfig.set(null)
  localStorage.clear()
  document.documentElement.style.colorScheme = ''
})

describe('a new chat', () => {
  let offs: (() => void)[] = []

  afterEach(() => {
    cleanup()
    offs.forEach(off => off())
    offs = []
  })

  /** A fresh draft, with the bundled plugin registered as the loader does. */
  async function newChat({ athena, look = 'on' }: { athena: boolean; look?: 'off' | 'on' }) {
    setAthenaBrandForTests(athena)
    setClientConfigSnapshot({
      config: { features: { F37: look } },
      configVersion: 1,
      role: 'researcher',
      source: 'server',
      ...(!athena && { variant: 'stock' })
    })

    const register = (contribution: Parameters<typeof registry.register>[0]) => {
      offs.push(registry.register(contribution))
    }

    void athenaBrand.register({ register } as never)

    function Chat() {
      const runtime = useExternalStoreRuntime<ThreadMessage>({ messages: [], onNew: async () => {} })

      return (
        <AssistantRuntimeProvider runtime={runtime}>
          <MemoryRouter>
            <I18nProvider configClient={null} initialLocale="en">
              <Thread intro={{}} sessionKey="draft" />
            </I18nProvider>
          </MemoryRouter>
        </AssistantRuntimeProvider>
      )
    }

    const { container } = render(<Chat />)
    await act(async () => {})

    return container
  }

  test.each(['on', 'off'] as const)('Athena, look %s: no wing and no "Hermes"', async look => {
    const chat = await newChat({ athena: true, look })

    expect(chat.querySelector('.brand-wing, [data-slot="aui_intro"]')).toBeNull()
    expect(chat.innerHTML).not.toMatch(/hermes/i)
    expect(chat.textContent).toContain(branding.display)
  })

  test("stock: upstream's wing, and nothing of Athena", async () => {
    const chat = await newChat({ athena: false })

    expect(within(chat).getByRole('img', { name: 'Hermes Agent' }).className).toContain('brand-wing')
    expect(chat.innerHTML).not.toMatch(/athena/i)
  })
})

describe('the page shown when the window cannot load', () => {
  let root: HTMLDivElement

  beforeEach(() => {
    root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    root.remove()
    vi.restoreAllMocks()
  })

  const store = (mode: 'dark' | 'light') => {
    const { accent, accentForeground, background, foreground } = branding.colors[mode]
    localStorage.setItem('hermes-boot-palette', JSON.stringify({ accent, accentForeground, background, foreground }))
    document.documentElement.style.colorScheme = mode
  }

  const mark = () => within(root).getByRole('alert').previousElementSibling as HTMLElement

  test.each(['light', 'dark'] as const)('Athena, %s: its mark, no wing and no "Hermes"', mode => {
    setAthenaBrandForTests(true)
    store(mode)
    showBootFailure(new Error('CSS failed'), vi.fn())

    expect(root.innerHTML).not.toMatch(/hermes|mask/i)
    expect(within(root).getByRole('heading', { level: 1 }).textContent).toBe('Athena couldn’t load')
    expect(mark().getAttribute('aria-hidden')).toBe('true')
    expect(mark().textContent).toBe(branding.display)

    const logo = mark().querySelector('img')!
    // Part of the page: the app's files may be what did not load.
    expect(logo.src.startsWith('data:image/svg+xml')).toBe(true)
    expect(logo.style.filter).toBe(mode === 'dark' ? 'brightness(0) invert(1)' : '')
  })

  test('Athena, with no stored theme: the name takes the colour of the page', () => {
    setAthenaBrandForTests(true)
    showBootFailure(new Error('CSS failed'), vi.fn())

    expect((mark().lastElementChild as HTMLElement).style.color).toBe('inherit')
  })

  test("stock: upstream's wing", () => {
    setAthenaBrandForTests(false)
    showBootFailure(new Error('CSS failed'), vi.fn())

    expect(mark().querySelector('img')).toBeNull()
    expect((mark().firstElementChild as HTMLElement).style.mask).toContain('data:image/svg+xml')
    expect(root.textContent).not.toContain('Athena')
  })
})
