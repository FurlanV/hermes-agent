// @vitest-environment jsdom
// F37b: Settings › Appearance › Tab Strip says that a chat has no tabs, only while it shows its name.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { AppearanceSettings } from '@/app/settings/appearance-settings'

import { $clientConfig, setClientConfigSnapshot } from './client-config'

afterEach(() => {
  cleanup()
  $clientConfig.set(null)
})

it('Tab Strip says that a chat shows its name instead, and does not with the row off', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AppearanceSettings />
    </QueryClientProvider>
  )
  expect(screen.getByText(/Show tabs above a zone.*A chat always shows its name instead/)).toBeTruthy()

  act(() => setClientConfigSnapshot({ config: { features: { F37b: 'off' } }, source: 'test', variant: 'athena' }))
  expect(screen.getByText(/Show tabs above a zone/)).toBeTruthy()
  expect(screen.queryByText(/A chat always shows its name/)).toBeNull()
})
