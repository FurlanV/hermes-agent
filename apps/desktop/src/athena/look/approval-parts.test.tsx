// F37: the card that asks before a command runs: a question over the command, "Run" and "Don't run".
import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'

import { PendingApprovalStack } from '@/components/assistant-ui/tool/approval'
import { I18nProvider } from '@/i18n'
import { resetAppLocaleRegistry } from '@/i18n/registry'
import { clearAllPrompts, setApprovalRequest } from '@/store/prompts'
import { $activeSessionId } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { setAthenaBrandForTests } from '../brand-text'
import { $clientConfig } from '../managed/client-config'

import { lookConfig } from './look-fixture'

function Runtime({ children }: { children: ReactNode }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({ isRunning: false, messages: [], onNew: async () => {} })

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
}

const ask = (command = 'rm -rf results/scratch', locale: 'de' | 'en' = 'en') => {
  $activeSessionId.set('sess-1')
  setApprovalRequest({
    command,
    description: 'delete in root path',
    requestId: 'apr-1',
    sessionId: 'sess-1'
  })
  render(
    <MemoryRouter>
      <I18nProvider configClient={null} initialLocale={locale}>
        <Runtime>
          <PendingApprovalStack />
        </Runtime>
      </I18nProvider>
    </MemoryRouter>
  )

  return document.querySelector('[data-slot="tool-approval-title"]')!.textContent
}

const runIcon = () => document.querySelector('[data-approval-run] .tabler-icon-player-play')

beforeAll(() => {
  stubMenuDomApis()
  stubResizeObserver()
})

beforeEach(() => {
  setAthenaBrandForTests(true)
  resetAppLocaleRegistry()
})

afterEach(() => {
  cleanup()
  clearAllPrompts()
  setAthenaBrandForTests(null)
  resetAppLocaleRegistry()
  $activeSessionId.set(null)
  $clientConfig.set(null)
})

test('asks a question over the command, and "Don’t run" is the way to say no', () => {
  expect(ask()).toBe('Run this command?')
  expect(screen.getByRole('button', { name: /^Run/ })).toBeTruthy()
  expect(runIcon()).not.toBeNull()
  expect(screen.getByRole('button', { name: /^Don’t run/ })).toBeTruthy()
  // The reason is on the card, so no button has to ask for it.
  expect(screen.getByText('delete in root path')).toBeTruthy()
})

test('with no command to show it asks whether to allow what it describes', () => {
  expect(ask('<terminal> (plugin approval rule)')).toBe('Allow this?')
})

test('Hermes`s words with the look off', () => {
  $clientConfig.set(lookConfig('off'))
  expect(ask()).toBe('Command')
  expect(runIcon()).toBeNull()
  expect(screen.getByRole('button', { name: /^Reject/ })).toBeTruthy()
})

test('another language keeps its own words', () => {
  expect(ask(undefined, 'de')).not.toBe('Run this command?')
  expect(screen.queryByRole('button', { name: /^Don’t run/ })).toBeNull()
})
