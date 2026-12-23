// The Athena desktop plugin (athena client/desktop-plugins/athena) inside this Desktop: the real build, over
// the real SDK, registry and title bar.
// F36 slice 05: the first-run notice is mounted in `titleBar.center`, so the HPC and Expedition pages keep the fixed
// title bar buttons, and nothing is sent until the notice is accepted.
// F36 slice 06: the notice has no X, only its button closes it, and it promises nothing the app cannot do; the palette
// has no data request entry until something serves them (slice 09).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { COMPOSER_AREAS, type ComposerDraft, type ComposerMiddleware } from '@/app/chat/composer/contrib'
import { ROUTES_AREA } from '@/app/routes'
import { TitlebarControls } from '@/app/shell/titlebar-controls'
import { createPluginContext } from '@/contrib/plugin'
import { registry } from '@/contrib/registry'
import { I18nProvider } from '@/i18n'

import { buildAthenaPlugin, HAS_ATHENA_PLUGIN, loadAthenaPlugin } from './athena-plugin.test-helper'

const ACCEPT = 'I understand'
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
  })

  afterEach(() => act(() => unload()))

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
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(await middleware().handler(draft)).toBeNull()

    act(() => screen.getByRole('button', { name: ACCEPT }).click())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await middleware().handler(draft)).toBe(draft)

    cleanup()
    titleBar('/hpc')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('only its button closes the notice, and the button has the focus', () => {
    titleBar('/')

    const notice = screen.getByRole('dialog')

    expect(within(notice).getAllByRole('button').map(button => button.textContent)).toEqual([ACCEPT])
    expect(window.document.activeElement).toBe(screen.getByRole('button', { name: ACCEPT }))

    fireEvent.keyDown(notice, { key: 'Escape' })
    fireEvent.pointerDown(window.document.querySelector('[data-slot="dialog-overlay"]')!)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  test('the notice sends nobody to a page that is not there', () => {
    titleBar('/')

    const text = screen.getByRole('dialog').textContent

    expect(text).toContain('To ask for an export or a deletion, contact the Athena team.')
    expect(text).not.toMatch(/Athena page/)
  })

  test('a user who accepted the notice before is not asked again', () => {
    createPluginContext('athena').storage.set('first-run-ack', 1)
    titleBar('/')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('the palette has no entry that always fails', () => {
    expect(registry.getArea('palette').filter(item => item.source === 'plugin:athena')).toEqual([])
  })
})
