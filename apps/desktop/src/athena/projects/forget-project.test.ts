// F39 slice 05: main forgets a project the user removed (src/store/projects.ts `deleteProject`), and only once hermes has
// it no more.
import { atom } from 'nanostores'
import { afterEach, expect, test, vi } from 'vitest'

import { activeGateway } from '@/store/gateway'
import { deleteProject } from '@/store/projects'

import { $clientConfig, setClientConfigSnapshot } from '../managed/client-config'
import { LUNA, managedSnapshot } from '../managed/managed-models-fixture'

vi.mock('@/store/gateway', () => ({
  $gateway: atom(null),
  activeGateway: vi.fn(),
  activeGatewayConnectionId: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(),
  isActivePrimary: vi.fn(() => true)
}))

const gateway = (request: ReturnType<typeof vi.fn>) =>
  vi.mocked(activeGateway).mockReturnValue({ connectionState: 'open', request } as never)

afterEach(() => {
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
  $clientConfig.set(null)
})

test('main is told once hermes removed the project, and not when it could not', async () => {
  const forget = vi.fn(async () => ({ status: 'ok' }))

  const snapshot = managedSnapshot([LUNA])

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { projects: { forget } }
  setClientConfigSnapshot({
    ...snapshot,
    config: { ...snapshot.config, features: { ...(snapshot.config.features as object), F39: 'on' } }
  })

  gateway(vi.fn().mockRejectedValue(new Error('locked')))
  await expect(deleteProject('p_1')).rejects.toThrow('locked')
  expect(forget).not.toHaveBeenCalled()

  gateway(vi.fn().mockResolvedValue({ active_id: null, projects: [], scoped_session_ids: [] }))
  await deleteProject('p_1')
  expect(forget).toHaveBeenCalledExactlyOnceWith({ project: 'p_1' })
})
