/** For tests: what the look's stylesheets declare, and the client config that turns row F37 on or off. */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import type { ClientConfigSnapshot } from '../managed/client-config'
import type { Mode } from '../painted-theme-fixture'

export const lookConfig = (f37: 'off' | 'on'): ClientConfigSnapshot => ({
  config: { features: { F37: f37 }, role: 'researcher' },
  configVersion: 7,
  devOverridesActive: false,
  error: null,
  role: 'researcher',
  source: 'server',
  variant: 'athena',
  verifiedAt: '2026-12-23T12:00:00Z'
})

/** The custom properties `file` declares on <html> while the look is on, in one mode. */
export function lookVariables(file: string, mode: Mode): Record<string, string> {
  const css = readFileSync(path.join(import.meta.dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks = [...css.matchAll(/(?<=^|\})\s*:root(\.dark)?\[data-athena-look\]\s*\{([^{}]*)\}/g)]

  return Object.fromEntries(
    blocks
      .filter(([, dark]) => !dark || mode === 'dark')
      .flatMap(([, , body]) => [...body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(match => [match[1]!, match[2]!.trim()]))
  )
}
