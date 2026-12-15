// @vitest-environment node
// P22 slice 06: upstream v0.23.5 runs a default-plugins preflight before the local gateway starts. It fetches catalog
// plugins unless lazy installs are off, and Athena turns them off in managed scope (`security.allow_lazy_installs:
// false`). That holds only while the preflight child is started with HERMES_MANAGED_DIR, so this pins that the
// runner Electron main uses hands it on: from the Desktop's environment, through `athenaGatewayParentEnv` (the
// runner's `buildParentEnv`, see backend-approval-env.test.ts), into the child's environment.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  buildDefaultPluginsPreflightInvocation,
  createPreflightGatewayRunner,
  type DefaultPluginsPreflightResult,
  type PreflightBackend
} from '../default-plugins-preflight'

import { athenaGatewayParentEnv } from './backend-approval-env'

const homes: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  homes.splice(0).forEach(home => rmSync(home, { force: true, recursive: true }))
})

function hermesHome(): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'athena-preflight-env-'))
  mkdirSync(path.join(home, 'profiles', 'research'), { recursive: true })
  homes.push(home)

  return home
}

// A local backend as `hermes gateway ensure` resolves it for a source checkout.
const backend: PreflightBackend = { command: '/opt/hermes/.venv/bin/python', kind: 'python', env: {} }

function runnerFor(home: string, snapshot: Parameters<typeof athenaGatewayParentEnv>[2]) {
  const seen: NodeJS.ProcessEnv[] = []

  const runner = createPreflightGatewayRunner({
    buildParentEnv: profile => athenaGatewayParentEnv(home, profile, snapshot),
    buildSpawnEnv: env => env,
    getSignal: () => new AbortController().signal,
    hermesHome: home,
    log: () => undefined,
    resolveCwd: () => home,
    runEnsure: async (_backend, _cwd, _home, parentEnv) => parentEnv,
    runPreflight: async (spawnBackend, options): Promise<DefaultPluginsPreflightResult> => {
      const invocation = buildDefaultPluginsPreflightInvocation(spawnBackend, {
        home: options.home,
        parentEnv: options.parentEnv
      })

      seen.push(invocation?.env ?? {})

      return {
        aborted: false,
        elapsedMs: 0,
        error: null,
        exitCode: 4,
        logLine: null,
        payload: null,
        skipped: true,
        timedOut: false
      }
    }
  })

  return { runner, seen }
}

describe('the default-plugins preflight in an Athena Desktop', () => {
  test.each(['default', 'research'])(
    'runs with the managed scope Athena was started with (profile %s)',
    async profile => {
      const home = hermesHome()
      const managed = path.join(home, 'athena', 'managed')
      vi.stubEnv('HERMES_MANAGED_DIR', managed)
      const snapshot = { config: {}, variant: 'athena' as const }
      const { runner, seen } = runnerFor(home, snapshot)

      const ensure = await runner.prepare(backend, profile)
      const gatewayEnv = await ensure()

      // The preflight child and the gateway after it read the same managed scope.
      expect(seen).toHaveLength(1)
      expect(seen[0]!.HERMES_MANAGED_DIR).toBe(managed)
      expect((gatewayEnv as NodeJS.ProcessEnv).HERMES_MANAGED_DIR).toBe(managed)
    }
  )

  test('without it in the Desktop environment the child has none, which is what the check above would catch', async () => {
    const home = hermesHome()
    vi.stubEnv('HERMES_MANAGED_DIR', undefined)
    const { runner, seen } = runnerFor(home, null)

    await runner.prepare(backend, 'default')

    expect(seen[0]!.HERMES_MANAGED_DIR).toBeUndefined()
  })
})
