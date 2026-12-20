// F34 slice 08: main saves, shows and removes the user's own key through `athena config key`; the key goes over
// standard input only, and no argument, log line or answer holds it.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { AthenaUserKeys, installAthenaUserKeys, type RunKeyCli, USER_KEY_CHANNELS, userKeyResult } from './user-key'

const KEY = 'marker-key-7q8r'
const SAVED = { hint: '7q8r', package: 'openalex', set: true, state: 'ok', updated_at: '2026-12-17T00:00:00Z' }

function keys(run: RunKeyCli, cli: null | string = '/opt/athena/bin/athena') {
  const lines: string[] = []

  return { keys: new AthenaUserKeys({ cli: () => cli, env: () => ({}), log: line => lines.push(line), run }), lines }
}

describe('the CLI call', () => {
  test('get, set and remove', async () => {
    const run = vi.fn<RunKeyCli>(async () => ({ code: 0, stdout: `${JSON.stringify(SAVED)}\n` }))
    const { keys: it, lines } = keys(run)
    expect(await it.get('openalex')).toEqual({ key: { hint: '7q8r', set: true, state: 'ok' }, ok: true })
    await it.set('openalex', ` ${KEY}\n`)
    await it.remove('openalex')
    await it.check('openalex')
    expect(run.mock.calls.map(([, args, , input]) => [args, input])).toEqual([
      [['config', 'key', 'openalex', '--json'], ''],
      [['config', 'key', 'openalex', '--stdin', '--json'], KEY],
      [['config', 'key', 'openalex', '--remove', '--json'], ''],
      [['config', 'key', 'openalex', '--check', '--json'], '']
    ])
    expect(lines.join('\n')).not.toContain(KEY)
  })

  test('what is not a package or a key runs nothing', async () => {
    const run = vi.fn<RunKeyCli>()
    const { keys: it } = keys(run)

    for (const id of ['../x', '--stdin', '', 5, undefined]) {
      expect((await it.set(id, KEY)).ok).toBe(false)
    }

    for (const key of ['', '  ', 5, undefined, 'x'.repeat(3000)]) {
      expect(await it.set('openalex', key)).toMatchObject({ code: 'bad_key', ok: false })
    }

    expect(run).not.toHaveBeenCalled()
    expect(await keys(run, null).keys.get('openalex')).toMatchObject({ code: 'no_cli', ok: false })
  })

  test('calls run one after the other', async () => {
    const order: string[] = []

    const run: RunKeyCli = async (_file, args) => {
      order.push(`start ${args[3]}`)
      await new Promise(resolve => setTimeout(resolve, 10))
      order.push(`end ${args[3]}`)

      return { code: 0, stdout: JSON.stringify(SAVED) }
    }

    const { keys: it } = keys(run)
    await Promise.all([it.set('openalex', KEY), it.remove('openalex')])
    expect(order).toEqual(['start --stdin', 'end --stdin', 'start --remove', 'end --remove'])
  })
})

test('the preload bridge and main use the same channels', () => {
  const here = import.meta.dirname
  const preload = readFileSync(path.join(here, 'preload-bridge.ts'), 'utf8')

  for (const channel of Object.values(USER_KEY_CHANNELS)) {
    expect(preload).toContain(`'${channel}'`)
  }

  expect(readFileSync(path.join(here, '..', 'main.ts'), 'utf8')).toContain('installAthenaUserKeys({')
})

describe('the answer', () => {
  test('known fields only, and nothing that holds the key', () => {
    expect(userKeyResult(JSON.stringify({ ...SAVED, key: KEY, hint: KEY }))).toEqual({
      key: { hint: KEY.slice(0, 4), set: true, state: 'ok' },
      ok: true
    })
    const account = { daily_budget_usd: 1, left_today_usd: 0.75, prepaid_left_usd: 5, used_today_usd: 0.25 }
    expect(userKeyResult(JSON.stringify({ ...SAVED, account }))).toMatchObject({
      key: { account: { budget: 1, left: 0.75, used: 0.25 } }
    })
    expect(userKeyResult(JSON.stringify({ ...SAVED, account: { ...account, used_today_usd: KEY } }))).toEqual({
      key: { hint: '7q8r', set: true, state: 'ok' },
      ok: true
    })
    expect(userKeyResult('{"error": "key_refused", "message": "OpenAlex did not accept this key."}', KEY)).toEqual({
      code: 'key_refused',
      message: 'OpenAlex did not accept this key.',
      ok: false
    })

    for (const bad of ['', 'Traceback', '[]', '{"state": "odd"}', `{"error": "x", "message": "bad ${KEY}"}`]) {
      const result = userKeyResult(bad, KEY)
      expect(result).toMatchObject({ code: 'failed', ok: false })
      expect(JSON.stringify(result)).not.toContain(KEY)
    }
  })
})

describe.skipIf(process.platform === 'win32')('a real process', () => {
  let dir = ''

  afterEach(() => rmSync(dir, { force: true, recursive: true }))

  const script = (body: string) => {
    dir = mkdtempSync(path.join(tmpdir(), 'athena-user-key-'))
    const file = path.join(dir, 'athena')
    writeFileSync(file, `#!/bin/sh\n${body}\n`)
    chmodSync(file, 0o700)

    return file
  }

  const installed = (cli: string) => {
    const handlers = new Map<string, (event: unknown, request: unknown) => unknown>()
    const lines: string[] = []
    installAthenaUserKeys({
      cli: () => cli,
      env: () => ({ PATH: process.env.PATH }),
      ipcMain: { handle: (channel, handler) => void handlers.set(channel, handler as never) },
      log: line => lines.push(line)
    })

    return { ask: (channel: string, request: unknown) => handlers.get(channel)!({}, request), lines }
  }

  test('the key arrives on standard input, not in the arguments', async () => {
    const cli = script(`cat > "$(dirname "$0")/input"; echo "$@" > "$(dirname "$0")/args"; echo '${JSON.stringify(SAVED)}'`)
    const { ask, lines } = installed(cli)
    expect(await ask(USER_KEY_CHANNELS.set, { id: 'openalex', key: KEY })).toMatchObject({ ok: true })
    expect(readFileSync(path.join(dir, 'input'), 'utf8')).toBe(KEY)
    expect(readFileSync(path.join(dir, 'args'), 'utf8').trim()).toBe('config key openalex --stdin --json')
    expect(lines).toEqual(['[athena] key of openalex set: exit 0'])
  })

  test('a CLI that fails without reading its input', async () => {
    const cli = script(`echo "${KEY}" >&2; exit 3`)
    const { ask, lines } = installed(cli)
    expect(await ask(USER_KEY_CHANNELS.set, { id: 'openalex', key: KEY })).toMatchObject({ code: 'failed', ok: false })
    expect(lines).toEqual(['[athena] key of openalex set: exit 3 (failed)'])
  })
})
