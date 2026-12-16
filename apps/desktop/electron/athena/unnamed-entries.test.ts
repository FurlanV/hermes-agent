// @vitest-environment node
// P22 slice 01: fail on a Desktop entry no feature row names.
//
// The feature registry lets through any entry no row lists (feature-registry.ts, header). After an upstream merge a
// new IPC channel, REST route, JSON-RPC method or slash command is therefore live in an Athena build unless someone
// decides otherwise. This test lists what the code registers and checks every entry against:
// - the feature rows (`rowsForEntry`) and the tool-install deny table (`toolInstallRowFor`), with the same entry ids
//   the policy seams build (backend-policy.ts `restEntries`, `rpcEntries`, `ipcEntries`);
// - open-entries.json, the entries left open on purpose, each with a reason.
//
// Where the lists come from:
// - REST routes and JSON-RPC methods: upstream's serve handler ledger (tests/hermes_cli/serve_handler_ledger.json),
//   generated from the running app; upstream's own test fails when it is stale.
// - Slash commands: the `CommandDef(...)` table in hermes_cli/commands.py, names and aliases.
// - IPC channels: `ipcMain.handle/on/once` calls in Electron main outside electron/athena. A channel built at run
//   time (a variable or a template string) cannot be read here: the file is listed as `ipc-site:<file>` instead, so
//   a new such call in another file still fails.
import { describe, expect, test } from 'vitest'

import { ipcEntries, restEntries, rpcEntries } from './backend-policy'
import { named, open, openKeyFor, surfaces } from './unnamed-entries.test-helper'

describe('every Desktop entry is named by a feature row or left open on purpose', () => {
  const all = surfaces()

  test('the collectors find every kind of surface', () => {
    const count = (prefix: string) => all.filter(s => s.key.startsWith(prefix)).length

    expect(count('rest:')).toBeGreaterThan(200)
    expect(count('rpc:')).toBeGreaterThan(100)
    expect(count('slash:')).toBeGreaterThan(50)
    expect(count('ipc:')).toBeGreaterThan(100)
  })

  test('no entry is reachable without a row, a deny entry or a recorded reason', () => {
    const unnamed = all.filter(s => !named(s) && openKeyFor(s.key) === null).map(s => s.key)

    expect(unnamed, 'name each in a feature row, or add it to open-entries.json with a reason').toEqual([])
  })

  test('every recorded open entry still exists, is not named by a row, and has a known reason', () => {
    const keys = new Set(all.map(s => s.key))
    const byKey = new Map(all.map(s => [s.key, s]))

    for (const [key, reason] of Object.entries(open.entries)) {
      expect(open.reasons[reason], `${key}: unknown reason "${reason}"`).toBeTruthy()

      if (key.endsWith('*')) {
        expect(
          [...keys].some(k => k.startsWith(key.slice(0, -1))),
          `${key} covers nothing`
        ).toBe(true)
      } else {
        expect(keys.has(key), `${key} is no longer registered: remove it from open-entries.json`).toBe(true)
        expect(named(byKey.get(key)!), `${key} is now named by a row: remove it from open-entries.json`).toBe(false)
      }
    }
  })

  test("the commands that start turns with no person present are open on the owner's decision", () => {
    for (const key of ['slash:loop', 'slash:heartbeat', 'slash:goal']) {
      expect(open.entries[key], key).toBe('p22-d3-d5')
    }
  })

  test('a new surface no row names fails', () => {
    const made = [
      { entries: ipcEntries('hermes:athena-probe:new'), key: 'ipc:hermes:athena-probe:new' },
      {
        entries: restEntries({ method: 'POST', pathname: '/api/athena-probe-new' }),
        key: 'rest:POST /api/athena-probe-new'
      },
      { entries: rpcEntries('athena_probe.new'), key: 'rpc:athena_probe.new' },
      { entries: rpcEntries('command.dispatch', { name: 'athenaprobe' }), key: 'slash:athenaprobe' }
    ]

    for (const surface of made) {
      expect(named(surface) || openKeyFor(surface.key) !== null, surface.key).toBe(false)
    }
  })
})
