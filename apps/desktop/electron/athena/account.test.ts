// F36 slice 07: main tells the Athena desktop plugin the user's sign-in, role and capture tier through
// `athena status --json`. Only known fields reach the window, and no token reaches it or the log.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { ACCOUNT_CHANNELS, AthenaAccount, installAthenaAccount, type RunAccountCli } from './account'

const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.marker-token.c2lnbmF0dXJl'

/** What `athena status --json` prints for a signed-in researcher (client/athena_cli main.py `_status`). */
const SIGNED_IN = {
  account: 'Demo Researcher',
  allowed_models: ['gpt-6-sol'],
  build_version: '0.2.0',
  capture_enabled: true,
  dev_build: false,
  entra_configured: false,
  expires_at: '2026-12-24T00:00:00+00:00',
  hermes_home: '/home/user/.athena/profile',
  idp: 'athena',
  install_root: '/home/user/.athena',
  policy_expires_at: '2026-12-24T10:00:00+00:00',
  policy_version: 3,
  queue: { bytes: 0, depth: 0, dropped: 0, oldest_age_seconds: null },
  role: 'researcher',
  signed_in: true,
  tier: 'full'
}

const SIGNED_OUT = { ...SIGNED_IN, capture_enabled: false, policy_expires_at: null, role: null, signed_in: false, tier: null }

const answer = (data: unknown, code = 0) => ({ code, stdout: `${JSON.stringify(data)}\n`, timedOut: false })

function account(run: RunAccountCli, cli: null | string = '/opt/athena/bin/athena') {
  const lines: string[] = []

  return { account: new AthenaAccount({ cli: () => cli, env: () => ({}), log: line => lines.push(line), run }), lines }
}

describe('the status', () => {
  test('signed in: the role and the tier of `athena status`', async () => {
    const run = vi.fn<RunAccountCli>(async () => answer(SIGNED_IN))
    const { account: it } = account(run)

    expect(await it.status()).toEqual({
      ok: true,
      status: {
        captureOn: true,
        policyExpiresAt: '2026-12-24T10:00:00.000Z',
        role: 'researcher',
        signedIn: true,
        tier: 'full'
      }
    })
    expect(run.mock.calls.map(([, args]) => args)).toEqual([['status', '--json']])
  })

  test('signed out, and a policy that turns capture off', async () => {
    expect(await account(async () => answer(SIGNED_OUT)).account.status()).toEqual({
      ok: true,
      status: { captureOn: false, policyExpiresAt: null, role: null, signedIn: false, tier: null }
    })
    expect(await account(async () => answer({ ...SIGNED_IN, capture_enabled: false })).account.status()).toMatchObject({
      status: { captureOn: false, signedIn: true, tier: 'full' }
    })
  })

  test('a token anywhere in the answer goes no further', async () => {
    const leaky = {
      ...SIGNED_IN,
      access_token: TOKEN,
      account: TOKEN,
      queue: { token: TOKEN },
      policy_expires_at: TOKEN,
      role: TOKEN,
      token: { access_token: TOKEN }
    }

    const { account: it, lines } = account(async () => answer(leaky))
    const result = await it.status()

    expect(result).toEqual({
      ok: true,
      status: { captureOn: true, policyExpiresAt: null, role: null, signedIn: true, tier: 'full' }
    })
    expect(JSON.stringify(result) + lines.join('\n')).not.toContain(TOKEN)
  })

  test('with no CLI it says so and runs nothing', async () => {
    const run = vi.fn<RunAccountCli>()

    expect(await account(run, null).account.status()).toMatchObject({ code: 'no_cli', ok: false })
    expect(run).not.toHaveBeenCalled()
  })

  test('a CLI that fails, answers something else or does not answer', async () => {
    for (const bad of [
      answer(SIGNED_IN, 1),
      answer([]),
      answer({ role: 'researcher' }),
      { code: 0, stdout: `Traceback ${TOKEN}`, timedOut: false }
    ]) {
      const { account: it, lines } = account(async () => bad)
      const result = await it.status()

      expect(result).toMatchObject({ code: 'failed', ok: false })
      expect(lines).toEqual([`[athena] account status: exit ${bad.code} (failed)`])
      expect(JSON.stringify(result)).not.toContain(TOKEN)
    }

    expect(await account(async () => ({ code: 1, stdout: '', timedOut: true })).account.status()).toMatchObject({
      code: 'timeout',
      ok: false
    })
  })

  test('calls made during a run share it; the next one asks again; the log has a line per change', async () => {
    let state: unknown = SIGNED_IN
    const run = vi.fn<RunAccountCli>(async () => answer(state))
    const { account: it, lines } = account(run)

    await Promise.all([it.status(), it.status()])
    expect(run).toHaveBeenCalledTimes(1)

    await it.status()
    state = 'broken'
    await it.status()
    expect(run).toHaveBeenCalledTimes(3)
    expect(lines).toEqual(['[athena] account status: exit 0', '[athena] account status: exit 0 (failed)'])
  })
})

test('the preload bridge and main use the same channels', () => {
  const here = import.meta.dirname
  const preload = readFileSync(path.join(here, 'preload-bridge.ts'), 'utf8')

  for (const channel of Object.values(ACCOUNT_CHANNELS)) {
    expect(preload).toContain(`'${channel}'`)
  }

  expect(readFileSync(path.join(here, '..', 'main.ts'), 'utf8')).toContain('installAthenaAccount({')
})

describe.skipIf(process.platform === 'win32')('a real process', () => {
  let dir = ''

  afterEach(() => rmSync(dir, { force: true, recursive: true }))

  const ask = async (body: string) => {
    dir = mkdtempSync(path.join(tmpdir(), 'athena-account-'))
    const cli = path.join(dir, 'athena')
    writeFileSync(cli, `#!/bin/sh\n${body}\n`)
    chmodSync(cli, 0o700)

    const handlers = new Map<string, () => unknown>()
    const lines: string[] = []
    installAthenaAccount({
      cli: () => cli,
      env: () => ({ PATH: process.env.PATH }),
      ipcMain: { handle: (channel, handler) => void handlers.set(channel, handler as never) },
      log: line => lines.push(line)
    })

    return { lines, result: await handlers.get(ACCOUNT_CHANNELS.status)!() }
  }

  test('the CLI is run as `athena status --json`', async () => {
    const { lines, result } = await ask(
      `[ "$*" = "status --json" ] || exit 2; echo '${JSON.stringify({ ...SIGNED_IN, access_token: TOKEN })}'`
    )

    expect(result).toMatchObject({ ok: true, status: { role: 'researcher', tier: 'full' } })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(lines).toEqual(['[athena] account status: exit 0'])
  })

  test('what a failing CLI writes on standard error is neither answered nor logged', async () => {
    const { lines, result } = await ask(`echo "${TOKEN}" >&2; exit 3`)

    expect(result).toMatchObject({ code: 'failed', ok: false })
    expect(lines).toEqual(['[athena] account status: exit 3 (failed)'])
  })
})
