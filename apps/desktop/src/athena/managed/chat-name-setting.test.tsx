// @vitest-environment jsdom
// F37b: Settings › Appearance › Tab Strip says which mode it is for, only while a chat shows its name in Simple mode.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { AppearanceSettings } from '@/app/settings/appearance-settings'

import { $clientConfig, setClientConfigSnapshot } from './client-config'

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
})

it('Tab Strip says that it applies to Advanced, and does not with the row off', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AppearanceSettings />
    </QueryClientProvider>
  )
  expect(screen.getByText(/Show tabs above a zone.*Applies to Advanced mode/)).toBeTruthy()

  act(() => setClientConfigSnapshot({ config: { features: { F37b: 'off' } }, source: 'test', variant: 'athena' }))
  expect(screen.getByText(/Show tabs above a zone/)).toBeTruthy()
  expect(screen.queryByText(/Applies to Advanced mode/)).toBeNull()
})
