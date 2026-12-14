// P22 slice 01: the surfaces the code registers, with the entry ids the policy seams decide them by, and the
// entries left open on purpose (open-entries.json). Used by unnamed-entries.test.ts. Sources are described there.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { ipcEntries, restEntries, rpcEntries } from './backend-policy'
import { rowsForEntry } from './feature-registry'
import { toolInstallRowFor } from './tool-install-policy'

const desktop = path.resolve(import.meta.dirname, '../..')
const repo = path.resolve(desktop, '../..')
const PROBE = 'athena-probe'

export interface OpenEntries {
  reasons: Record<string, string>
  entries: Record<string, string>
}

export const open: OpenEntries = JSON.parse(readFileSync(path.join(import.meta.dirname, 'open-entries.json'), 'utf8'))

/** A route template's concrete path, as a call would send it (`{name}` and `{name:path}` filled with a probe). */
const concrete = (template: string) => template.replace(/\{[^}]+\}/g, PROBE)

/** Each surface the code registers, with the entry ids a call to it is decided by. */
export interface Surface {
  entries: string[]
  /** How it is listed in open-entries.json. */
  key: string
}

function ledgerSurfaces(): Surface[] {
  const ledger = JSON.parse(readFileSync(path.join(repo, 'tests/hermes_cli/serve_handler_ledger.json'), 'utf8'))

  return (ledger.handlers as { handler: string; kind: string }[]).map(({ handler, kind }) => {
    if (kind === 'rpc') {
      return { entries: rpcEntries(handler), key: `rpc:${handler}` }
    }

    const [verb, template] = handler.split(' ')
    const method = verb === 'WS' ? 'GET' : verb

    return { entries: restEntries({ method, pathname: concrete(template) }), key: `rest:${verb} ${template}` }
  })
}

function slashSurfaces(): Surface[] {
  const source = readFileSync(path.join(repo, 'hermes_cli/commands.py'), 'utf8')
  const blocks = source.split(/\bCommandDef\(/).slice(1)
  const names = new Set<string>()

  for (const block of blocks) {
    const name = /^\s*"([^"]+)"/.exec(block)?.[1]

    if (!name) {
      continue
    }

    names.add(name)
    const aliases = /\baliases=\(([^)]*)\)/.exec(block)?.[1] ?? ''

    for (const alias of aliases.matchAll(/"([^"]+)"/g)) {
      names.add(alias[1])
    }
  }

  return [...names].map(name => ({
    entries: rpcEntries('command.dispatch', { name }),
    key: `slash:${name.toLowerCase()}`
  }))
}

function mainSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(item => {
    const full = path.join(dir, item.name)

    if (item.isDirectory()) {
      return item.name === 'athena' || item.name.includes('fixture') ? [] : mainSources(full)
    }

    return /\.(ts|mts)$/.test(item.name) && !/\.test(-helper)?\.|\.d\.ts$/.test(item.name) ? [full] : []
  })
}

function ipcSurfaces(): Surface[] {
  const surfaces = new Map<string, Surface>()
  const call = /\bipcMain\.(?:handle|handleOnce|on|once)\(\s*([^,)\s][^,)]*)/g

  for (const file of mainSources(path.join(desktop, 'electron'))) {
    const relative = path.relative(desktop, file).split(path.sep).join('/')

    for (const match of readFileSync(file, 'utf8').matchAll(call)) {
      const literal = /^(['"`])([^'"`$]*)\1$/.exec(match[1].trim())

      if (literal) {
        const channel = literal[2]
        surfaces.set(`ipc:${channel}`, { entries: ipcEntries(channel), key: `ipc:${channel}` })
      } else {
        surfaces.set(`ipc-site:${relative}`, { entries: [], key: `ipc-site:${relative}` })
      }
    }
  }

  return [...surfaces.values()]
}

/** The open-entries.json key that covers `key`: exact first, then the longest `*` prefix. */
export function openKeyFor(key: string): null | string {
  if (key in open.entries) {
    return key
  }

  const prefixes = Object.keys(open.entries)
    .filter(k => k.endsWith('*') && key.startsWith(k.slice(0, -1)))
    .sort((a, b) => b.length - a.length)

  return prefixes[0] ?? null
}

export const named = (s: Surface) => s.entries.some(e => rowsForEntry(e) !== null || toolInstallRowFor(e) !== null)

export function surfaces(): Surface[] {
  return [...ledgerSurfaces(), ...slashSurfaces(), ...ipcSurfaces()]
}
