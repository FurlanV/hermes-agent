// @vitest-environment jsdom
// Settings as a page in the sheet (F37): the page has its name, the entries and the search; Escape and the button close
// it. With the row off it is Hermes' overlay with its breadcrumb.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'

import { SettingsView } from '@/app/settings'
import type * as BillingState from '@/app/settings/billing/use-billing-state'
import { $commandPaletteOpen, $commandPalettePage } from '@/store/command-palette'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { $clientConfig } from '../managed/client-config'

import { lookConfig } from './look-fixture'

vi.mock('@/app/settings/config-settings', () => ({ ConfigSettings: () => null }))
vi.mock('@/app/settings/about-settings', () => ({ AboutSettings: () => null }))
vi.mock('@/app/settings/notifications-settings', () => ({ NotificationsSettings: () => null }))
vi.mock('@/app/settings/billing/use-billing-state', async importOriginal => ({
  ...(await importOriginal<typeof BillingState>()),
  useBillingState: () => ({ data: undefined }),
  useSubscriptionState: () => ({ data: undefined })
}))

const onClose = vi.fn()

function open(look: 'off' | 'on', search = '?tab=notifications&page=sounds') {
  $clientConfig.set(lookConfig(look))

  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[`/settings${search}`]}>
        <SettingsView onClose={onClose} />
      </MemoryRouter>
    </QueryClientProvider>
  )

  return window.document.querySelector<HTMLElement>('[data-overlay-surface]')!
}

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  $commandPaletteOpen.set(false)
  $commandPalettePage.set(null)
})

test('the page is named Settings, and its title is the open entry after the one it is under', () => {
  const page = open('on')

  expect(page.hasAttribute('data-overlay-page')).toBe(true)
  // Once beside the entries, and once beside the menu that takes their place in a narrow sheet: CSS shows one.
  expect(screen.getAllByRole('heading', { level: 1 }).map(title => title.textContent)).toEqual(['Settings', 'Settings'])
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Sounds')

  const heading = page.querySelector<HTMLElement>('[data-slot="athena-settings-heading"]')!

  fireEvent.click(within(heading).getByRole('button', { name: 'Notifications' }))
  expect(screen.getByRole('heading', { level: 2 }).textContent).not.toBe('Sounds')
})

test('an entry without pages of its own is the title alone', () => {
  const page = open('on', '?tab=plugins')
  const heading = page.querySelector<HTMLElement>('[data-slot="athena-settings-heading"]')!

  expect(heading.textContent).toBe('Plugins')
  expect(within(heading).queryByRole('button')).toBeNull()
})

test('the search and the close button are in the bar, and Escape closes too', () => {
  const page = open('on')
  const bar = page.querySelector<HTMLElement>('[data-slot="overlay-bar"]')!

  fireEvent.click(bar.querySelector('[data-slot="settings-search"]')!)
  expect([$commandPaletteOpen.get(), $commandPalettePage.get()]).toEqual([true, 'settings'])
  $commandPaletteOpen.set(false)

  fireEvent.click(within(bar).getByRole('button', { name: 'Close settings' }))
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(2)
})

test('with the row off it is an overlay with a breadcrumb', () => {
  const page = open('off')

  expect(page.hasAttribute('data-overlay-page')).toBe(false)
  expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
  expect(page.querySelector('[data-slot="overlay-bar"] [data-slot="settings-search"]')).toBeNull()
  expect(screen.getByRole('navigation', { name: 'Notifications' }).textContent).toBe('SettingsNotificationsSounds')
})
