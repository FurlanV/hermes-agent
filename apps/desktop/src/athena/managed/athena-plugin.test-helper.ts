// The Athena desktop plugin as this Desktop runs it: built from athena's client/desktop-plugins/athena by the script
// that hashes it, and loaded by the real disk loader over the real SDK and registry.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { loadRuntimePlugin, unloadRuntimePlugin } from '@/contrib/runtime-loader'

const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const buildScript = path.resolve(import.meta.dirname, '../scripts/desktop-plugin-hash.mjs')

/** False with no athena checkout, or one without the plugin's `npm install`: the tests that need it are skipped. */
export const HAS_ATHENA_PLUGIN = existsSync(path.join(athenaRepo, 'client/desktop-plugins/athena/node_modules/esbuild'))

/** The built `plugin.js`. It takes about a second: build it once per file. */
export const buildAthenaPlugin = (): string =>
  execFileSync(process.execPath, [buildScript, '--source'], {
    encoding: 'utf8',
    env: { ...process.env, ATHENA_REPO: athenaRepo }
  })

let loads = 0

/** Load it. Each call evaluates a new copy, so no state is left over from an earlier test. Returns the unload. */
export async function loadAthenaPlugin(source: string): Promise<() => void> {
  const RealBlob = globalThis.Blob
  const { createObjectURL, revokeObjectURL } = URL

  // The loader imports blob URLs, which vite's module runner cannot resolve: node's own loader takes data URLs.
  globalThis.Blob = class {
    constructor(readonly parts: string[]) {}
  } as unknown as typeof Blob

  URL.createObjectURL = blob =>
    `data:text/javascript;base64,${Buffer.from((blob as unknown as { parts: string[] }).parts.join('')).toString('base64')}`

  URL.revokeObjectURL = () => undefined

  try {
    const id = await loadRuntimePlugin(`${source}\n// load ${(loads += 1)}`, 'athena')

    if (id !== 'athena') {
      throw new Error('the Athena plugin did not load')
    }
  } finally {
    globalThis.Blob = RealBlob
    Object.assign(URL, { createObjectURL, revokeObjectURL })
  }

  return () => unloadRuntimePlugin('athena')
}
