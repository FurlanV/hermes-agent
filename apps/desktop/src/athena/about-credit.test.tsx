// F14 slices 09 and 12: About names the maker (TCAG) and keeps the Hermes Agent credit, the upstream link and the
// MIT licence behind "Open-source licences", in the Athena build only.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { AboutSettings } from '@/app/settings/about-settings'
import type { DesktopUpdateStatus, DesktopVersionInfo } from '@/global'
import { en } from '@/i18n/en'
import { openPreview } from '@/store/preview'
import type * as UpdatesStore from '@/store/updates'

import { aboutSentence, AthenaAboutCredit, FORK_LICENSE_TEXT, LICENSE_CREDIT, UPSTREAM_URL } from './about-credit'
import { $clientConfig, type ClientConfigSnapshot } from './managed/client-config'

vi.mock('@/store/preview', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openPreview: vi.fn()
}))

// About's update cards talk to Electron; keep them idle (the same stubs as about-settings.test.tsx).
vi.mock('@/store/updates', async (): Promise<Record<string, unknown>> => {
  const { atom } = await import('nanostores')
  const actual = await vi.importActual<typeof UpdatesStore>('@/store/updates')
  const idle = { applying: false, command: null, error: null, log: [], message: '', percent: null, stage: 'idle' }

  return {
    $backendUpdateApply: atom(idle),
    $backendUpdateChecking: atom(false),
    $backendUpdateStatus: atom<DesktopUpdateStatus | null>(null),
    $desktopVersion: atom<DesktopVersionInfo | null>(null),
    $updateApply: atom(idle),
    $updateChecking: atom(false),
    $updateStatus: atom<DesktopUpdateStatus | null>({ behind: 0, supported: true }),
    checkBackendUpdates: vi.fn(async () => null),
    checkUpdates: vi.fn(async () => null),
    openUpdateOverlayFor: vi.fn(),
    openUpdatesWindow: vi.fn(),
    refreshDesktopVersion: vi.fn(async () => null),
    setUpdateChannel: vi.fn(async () => null),
    sourceUpdateChannel: actual.sourceUpdateChannel,
    sourceUpdateTrack: actual.sourceUpdateTrack,
    startActiveUpdate: vi.fn()
  }
})

const LICENSE_FILE = path.resolve(import.meta.dirname, '../../../../LICENSE')

const snapshot = (overrides: Partial<ClientConfigSnapshot> = {}): ClientConfigSnapshot => ({
  config: { features: {} },
  configVersion: 118,
  devOverridesActive: false,
  error: null,
  role: 'researcher',
  source: 'server',
  variant: 'athena',
  verifiedAt: '2026-11-09T19:00:00Z',
  ...overrides
})

const SENTENCE = 'Athena is an AI research assistant made by TCAG.'

const openExternal = vi.fn(async () => {})

beforeEach(() => {
  openExternal.mockClear()
  vi.mocked(openPreview).mockClear()
  Object.assign(window, { hermesDesktop: { ...window.hermesDesktop, openExternal } })
})

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
})

describe('the About credit', () => {
  test('the sentence is built from branding.json', () => {
    expect(aboutSentence()).toBe(SENTENCE)
    expect(LICENSE_CREDIT).toBe('Athena includes Hermes Agent, © Nous Research, used under the MIT License.')
  })

  test('the licence shown is the fork LICENSE file, byte for byte', () => {
    expect(FORK_LICENSE_TEXT).toBe(readFileSync(LICENSE_FILE, 'utf8'))
    expect(FORK_LICENSE_TEXT).toMatch(/^MIT License$/m)
    expect(FORK_LICENSE_TEXT).toMatch(/^Copyright \(c\) 2025 Nous Research$/m)
  })

  test('the Athena build shows the sentence, and the credit, the upstream link and the licence on request', () => {
    $clientConfig.set(snapshot())
    const { container } = render(<AthenaAboutCredit />)
    const credit = container.querySelector('[data-athena-about-credit]')!

    expect(screen.getByText(SENTENCE)).toBeTruthy()

    const toggle = screen.getByRole('button', { name: 'Open-source licences' })

    // Closed: no fork sentence, no Hermes, no SickKids, no upstream link.
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-athena-license]')).toBeNull()
    expect(credit.textContent).not.toMatch(/Hermes|SickKids|fork/i)
    expect(screen.queryByRole('link')).toBeNull()

    fireEvent.click(toggle)

    const shown = container.querySelector('[data-athena-license]')

    expect(screen.getByRole('button', { name: 'Hide licences' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(LICENSE_CREDIT)).toBeTruthy()
    expect(screen.getByRole('link', { name: UPSTREAM_URL }).getAttribute('href')).toBe(
      'https://github.com/NousResearch/hermes-agent'
    )
    expect(shown?.textContent).toBe(readFileSync(LICENSE_FILE, 'utf8'))
    expect(container.querySelector('[data-athena-licenses]')?.id).toBe(toggle.getAttribute('aria-controls'))
    expect(credit.textContent).not.toMatch(/fork of|SickKids/i)

    fireEvent.click(screen.getByRole('button', { name: 'Hide licences' }))
    expect(container.querySelector('[data-athena-license]')).toBeNull()
    expect(credit.textContent).not.toMatch(/Hermes/)
  })

  test('an older snapshot without a variant reads as Athena', () => {
    const { variant: _variant, ...older } = snapshot()

    $clientConfig.set(older)
    render(<AthenaAboutCredit />)

    expect(screen.getByText(SENTENCE)).toBeTruthy()
  })

  test('the upstream link opens in the system browser, not the in-app pane', async () => {
    $clientConfig.set(snapshot())
    render(<AthenaAboutCredit />)

    fireEvent.click(screen.getByRole('button', { name: 'Open-source licences' }))
    fireEvent.click(screen.getByRole('link', { name: UPSTREAM_URL }))
    await Promise.resolve()

    expect(openExternal).toHaveBeenCalledWith(UPSTREAM_URL)
    expect(openPreview).not.toHaveBeenCalled()
  })

  test('colours come from theme tokens, so light and dark both read', () => {
    $clientConfig.set(snapshot())
    const { container } = render(<AthenaAboutCredit />)
    fireEvent.click(screen.getByRole('button', { name: 'Open-source licences' }))

    const credit = container.querySelector('[data-athena-about-credit]')!

    for (const node of [credit, ...credit.querySelectorAll('*')]) {
      expect(node.getAttribute('style')).toBeNull()
      expect(node.getAttribute('class') ?? '').not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl|\b(?:white|black)\b/i)
    }
  })

  test.each([
    ['no client config (no Electron bridge)', null],
    ['the stock variant', snapshot({ variant: 'stock' })]
  ])('renders nothing with %s', (_label, snap) => {
    $clientConfig.set(snap)
    const { container } = render(<AthenaAboutCredit />)

    expect(container.innerHTML).toBe('')
  })
})

describe('Settings › About', () => {
  test('mounts the credit under the version hero in the Athena build', () => {
    $clientConfig.set(snapshot())
    const { container } = render(<AboutSettings />)

    const hero = screen.getByRole('heading', { name: en.updates.appName })
    const credit = container.querySelector('[data-athena-about-credit]')
    const managedLine = container.querySelector('[data-athena-managed-line]')

    expect(credit?.textContent).toContain(SENTENCE)
    expect(managedLine?.textContent).toBe('Managed by TCAG · role researcher · config v118 (server)')
    // The version hero, then the credit, then the managed line.
    expect(hero.compareDocumentPosition(credit!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(credit!.compareDocumentPosition(managedLine!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test.each([
    ['without a client config', null],
    ['in the stock variant', snapshot({ variant: 'stock' })]
  ])('is unchanged %s', (_label, snap) => {
    $clientConfig.set(snap)
    const { container } = render(<AboutSettings />)

    expect(container.querySelector('[data-athena-about-credit]')).toBeNull()
    expect(screen.queryByText(SENTENCE)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open-source licences' })).toBeNull()
  })
})
