// F36 slice 07: main tells the Athena desktop plugin the user's sign-in, role and capture tier through
// `athena status --json`. Only known fields reach the window, and no token reaches it or the log.
// F36 slice 09: main also lists the user's data requests and sends one. The kind is checked here, a request is never
// sent twice for one wish, and a send whose answer is lost says that nobody knows, not that it failed.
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

const REQUEST = {
  created_at: '2026-12-23T15:00:00.123456Z',
  kind: 'delete',
  note: `please ${TOKEN}`,
  request_id: '0b9d1c0e-5a53-4a0e-9f0f-3a4bb3c1d2e4',
  status: 'received',
  updated_at: '2026-12-23T15:00:00.123456Z'
}

const VIEW = { createdAt: '2026-12-23T15:00:00.123Z', id: REQUEST.request_id, kind: 'delete', status: 'received' }

/** What the CLI prints with --json when it did not work, exit 1. */
const refusal = (error: string) => answer({ error, message: `${error} ${TOKEN}` }, 1)

describe('data requests', () => {
  test('sending one: a fixed command, and only the known fields of the record', async () => {
    const run = vi.fn<RunAccountCli>(async () => answer({ request: { ...REQUEST, subject_id: 'x' } }))
    const { account: it, lines } = account(run)

    expect(await it.requestData('delete')).toEqual({ ok: true, request: VIEW })
    expect(run.mock.calls.map(([, args]) => args)).toEqual([['request-data', 'delete', '--json']])
    expect(lines).toEqual(['[athena] account data request (delete): exit 0'])
  })

  test('another kind runs nothing', async () => {
    const run = vi.fn<RunAccountCli>()

    for (const kind of ['everything', '--help', 'export --note x', '', undefined, ['export'], { kind: 'export' }]) {
      expect(await account(run).account.requestData(kind)).toMatchObject({ code: 'failed', ok: false })
    }

    expect(run).not.toHaveBeenCalled()
  })

  test('asked again while one is being sent, it is sent once; afterwards it is a new request', async () => {
    let finish = (_: ReturnType<typeof answer>) => {}
    const run = vi.fn<RunAccountCli>(() => new Promise(resolve => (finish = resolve)))
    const { account: it } = account(run)
    const both = [it.requestData('delete'), it.requestData('delete')]

    finish(answer({ request: REQUEST }))
    expect(await Promise.all(both)).toEqual([
      { ok: true, request: VIEW },
      { ok: true, request: VIEW }
    ])
    expect(run).toHaveBeenCalledTimes(1)

    void it.requestData('delete')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  })

  test('a send with no answer is not known to have failed', async () => {
    for (const lost of [
      { code: 1, stdout: '', timedOut: true },
      { code: 1, stdout: `Traceback ${TOKEN}`, timedOut: false },
      answer({ request: 'odd' }),
      refusal('no_answer'),
      refusal('something_new')
    ]) {
      const { account: it, lines } = account(async () => lost)
      const result = await it.requestData('export')

      expect(result).toMatchObject({ code: 'unknown', ok: false })
      expect(JSON.stringify(result) + lines.join('\n')).not.toContain(TOKEN)
    }
  })

  test('a send that reached nobody says so', async () => {
    for (const code of ['not_signed_in', 'unreachable', 'unavailable', 'refused']) {
      const result = await account(async () => refusal(code)).account.requestData('pause')

      expect(result).toMatchObject({ code, ok: false })
      expect(JSON.stringify(result)).not.toContain(TOKEN)
    }

    // An athena CLI from before `--json`: it stops at the arguments. One that cannot be started sends nothing either.
    for (const code of [2, 127]) {
      const gone = account(async () => ({ code, stdout: '', timedOut: false })).account

      expect(await gone.requestData('pause')).toMatchObject({ code: 'failed', ok: false })
    }

    expect(await account(vi.fn(), null).account.requestData('pause')).toMatchObject({ code: 'no_cli', ok: false })
  })

  test('the list: known fields, newest first as the server gives it', async () => {
    const older = { ...REQUEST, kind: 'export', request_id: REQUEST.request_id.replace('0b', '0c'), status: 'completed' }
    const run = vi.fn<RunAccountCli>(async () => answer({ requests: [REQUEST, older, { kind: TOKEN }, null] }))
    const result = await account(run).account.dataRequests()

    expect(result).toEqual({
      ok: true,
      requests: [VIEW, { ...VIEW, id: older.request_id, kind: 'export', status: 'completed' }]
    })
    expect(run.mock.calls.map(([, args]) => args)).toEqual([['data-requests', '--json']])
  })

  test('a list that cannot be read', async () => {
    const code = async (result: ReturnType<typeof answer>) => account(async () => result).account.dataRequests()

    expect(await code(refusal('unreachable'))).toMatchObject({ code: 'unreachable', ok: false })
    expect(await code(refusal('failed'))).toMatchObject({ code: 'failed', ok: false })
    expect(await code(answer({ requests: 'odd' }))).toMatchObject({ code: 'failed', ok: false })
    expect(await code({ code: 1, stdout: '', timedOut: true })).toMatchObject({ code: 'timeout', ok: false })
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

  const ask = async (body: string, channel: string = ACCOUNT_CHANNELS.status, request?: unknown) => {
    dir = mkdtempSync(path.join(tmpdir(), 'athena-account-'))
    const cli = path.join(dir, 'athena')
    writeFileSync(cli, `#!/bin/sh\n${body}\n`)
    chmodSync(cli, 0o700)

    const handlers = new Map<string, (event: unknown, request: unknown) => unknown>()
    const lines: string[] = []
    installAthenaAccount({
      cli: () => cli,
      env: () => ({ PATH: process.env.PATH }),
      ipcMain: { handle: (channel, handler) => void handlers.set(channel, handler as never) },
      log: line => lines.push(line)
    })

    return { lines, result: await handlers.get(channel)!({}, request) }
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

  test('the window names a kind, and the CLI is run with it', async () => {
    const script = `[ "$*" = "request-data delete --json" ] || exit 2; echo '${JSON.stringify({ request: REQUEST })}'`

    expect((await ask(script, ACCOUNT_CHANNELS.requestData, { kind: 'delete' })).result).toEqual({
      ok: true,
      request: VIEW
    })
    expect((await ask(script, ACCOUNT_CHANNELS.requestData, 'delete')).result).toMatchObject({ code: 'failed' })
  })
})
