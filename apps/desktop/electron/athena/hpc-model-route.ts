// Athena HPC cluster (F26 slices 05 and 13): main's own check that the model which asked for an HPC request may use
// the HPC tools.
//
// The `athena_hpc` plugin refuses a tool call whose model request did not go to an allowed model (athena
// `client/athena_hpc/src/athena_hpc/routes.py`), and sends main, with each socket request, the route it admitted: the
// address and the model of that request (`HpcSocketRequest.route`). The plugin is not a security boundary: any
// program running as the user can speak the socket. So main checks the route again, here, against what it holds
// itself:
//
// - which models are allowed: the verified client config's `hpc.allowed_models` (hpc-cluster-config.ts
//   `hpcAllowedModelIds`; left out, the bridge models);
// - for a bridge (local) model: the name its model server knows it by (`local_models.models.<id>.name`) and the
//   forward main holds to that server now (its own bridge record, the snapshot's `hpcBridge`). The route's address
//   must be a loopback `http` address on that forward's port;
// - for a gateway model an admin listed (slice 13): its alias, on the Model gateway's address (`gatewayUrl`): the
//   `providers.athena-gateway.base_url` of the Profile's own `config.yaml`, which the launcher writes and both
//   gateway providers use (`profileGatewayUrl`). The laptop cannot see what serves an alias: that is the gateway's
//   word.
//
// A request with no route (an older plugin, a program that is not the plugin) is refused, and so is anything this
// cannot read. The route's `provider` is never asked for: hermes names it differently on different paths (F26
// slice 01).
//
// The Expedition socket (F28 slice 17) checks its requests by the same rule with its own list
// (`expedition.allowed_models`): `routeModelOf` takes the allowed ids, and `hpcRouteModel` is it with the HPC's.

import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { parse as parseYaml } from 'yaml'

import type { ClientConfigSnapshot } from './client-config-types'
import { bridgePorts, DEFAULT_MODEL_SERVER } from './hpc-bridge-record'
import { hpcAllowedModelIds } from './hpc-cluster-config'

/** The route a socket request carries: where the model request that asked for it went. */
export interface HpcModelRoute {
  base_url: string
  model: string
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** An address as routes compare it: a fallback's carries a trailing `/`, a primary's does not. */
export const normalizeUrl = (value: string): string => value.trim().replace(/\/+$/, '')

/** The route of a socket request's `route` field, or null when it is not one. */
export function readModelRoute(value: unknown): HpcModelRoute | null {
  if (!isRecord(value) || typeof value.base_url !== 'string' || typeof value.model !== 'string') {
    return null
  }

  if (!value.model || value.model.length > 512 || !value.base_url || value.base_url.length > 2048) {
    return null
  }

  return { base_url: normalizeUrl(value.base_url), model: value.model }
}

export interface HpcModelRouteState {
  /** Where the Model gateway is: a listed gateway model's requests go there (slice 13). Unknown: none matches. */
  gatewayUrl?: null | string
  snapshot: null | Pick<ClientConfigSnapshot, 'config' | 'hpcBridge'>
}

interface AllowedEntry {
  id: string
  kind: 'bridge' | 'gateway'
  model: string
  server: string
}

/**
 * The models of a snapshot whose ids are `allowedIds`, each with the name a request names it by and, for a bridge
 * model, its server.
 */
function allowedEntries(
  snapshot: null | Pick<ClientConfigSnapshot, 'config'>,
  allowedIds: readonly string[]
): AllowedEntry[] {
  const config = snapshot?.config
  const ids = new Set(allowedIds)
  const models = isRecord(config) && isRecord(config.models) ? config.models : {}
  const listed: unknown[] = Array.isArray(models.allowed) ? models.allowed : []
  const local = isRecord(config) && isRecord(config.local_models) ? config.local_models : {}
  const named = isRecord(local.models) ? local.models : {}
  const out: AllowedEntry[] = []

  for (const entry of listed) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !ids.has(entry.id)) {
      continue
    }

    if (entry.provider === 'bridge') {
      const spec = named[entry.id]
      const name = isRecord(spec) && typeof spec.name === 'string' ? spec.name.trim() : ''

      const server =
        isRecord(spec) && typeof spec.server === 'string' && spec.server ? spec.server : DEFAULT_MODEL_SERVER

      if (name) {
        out.push({ id: entry.id, kind: 'bridge', model: name, server })
      }
    } else if (entry.provider === undefined || entry.provider === 'gateway' || entry.provider === 'gateway-chat') {
      out.push({ id: entry.id, kind: 'gateway', model: entry.id, server: '' })
    }
  }

  return out
}

/** The id of the model allowed for the HPC tools that `route` is a request to, or null. */
export function hpcRouteModel(route: HpcModelRoute | null, state: HpcModelRouteState): null | string {
  return routeModelOf(route, state, hpcAllowedModelIds(state.snapshot))
}

/**
 * The id of the model among `allowedIds` (ids of `models.allowed`, resolved by a section's rule) that `route` is a
 * request to, or null: `hpcRouteModel`'s rule for any list (F28 slice 17: `expedition.allowed_models`).
 */
export function routeModelOf(
  route: HpcModelRoute | null,
  state: HpcModelRouteState,
  allowedIds: readonly string[]
): null | string {
  if (!route) {
    return null
  }

  let url: URL

  try {
    url = new URL(route.base_url)
  } catch {
    return null
  }

  const ports = bridgePorts(state.snapshot?.hpcBridge)
  const gateway = state.gatewayUrl ? normalizeUrl(state.gatewayUrl) : null

  for (const entry of allowedEntries(state.snapshot, allowedIds)) {
    if (entry.model !== route.model) {
      continue
    }

    if (entry.kind === 'bridge') {
      const port = Number(url.port)

      if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && port > 0 && ports[entry.server] === port) {
        return entry.id
      }
    } else if (gateway && normalizeUrl(route.base_url) === gateway) {
      return entry.id
    }
  }

  return null
}

let profileCache: { key: string; url: null | string } | null = null

/**
 * The Model gateway's address as the Profile names it: `providers.athena-gateway.base_url` of `$HERMES_HOME/config.yaml`
 * (`athenaDir` is `$HERMES_HOME/athena`), an `http` or `https` address; null when the file, the entry or the address
 * is missing or cannot be read. Read again when the file changes.
 */
export function profileGatewayUrl(athenaDir: string): null | string {
  const file = path.join(path.dirname(athenaDir), 'config.yaml')
  let key: string

  try {
    const info = statSync(file)
    key = `${file}:${info.mtimeMs}:${info.size}`
  } catch {
    return null
  }

  if (profileCache?.key === key) {
    return profileCache.url
  }

  let url: null | string = null

  try {
    const doc: unknown = parseYaml(readFileSync(file, 'utf8'))
    const providers = isRecord(doc) && isRecord(doc.providers) ? doc.providers : {}
    const entry = isRecord(providers['athena-gateway']) ? providers['athena-gateway'] : {}
    const value = typeof entry.base_url === 'string' ? entry.base_url.trim() : ''
    url = /^https?:\/\//.test(value) ? normalizeUrl(value) : null
  } catch {
    url = null
  }

  profileCache = { key, url }

  return url
}
