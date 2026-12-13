// Athena Expedition (F28 slice 38): a Desktop started for development can reach the stand-in workbench on this
// computer (dev/expedition-standin.ts), for docs/f28/try-it in athena. Two narrow seams, honoured only where dev
// overrides are (client-config.ts `devOverridesFromEnv`: `ATHENA_DEV_OVERRIDES=1` and a build that is not a managed
// release), so a released build ignores both, as it ignores the HPC's `ATHENA_HPC_BRIDGE_HOST_KEYS_FILE`
// (hpc-bridge-keys.ts):
// - the address: while the client-config snapshot's dev overrides are active, `expedition.base_url` may be a loopback
//   address with a port (`https://127.0.0.1:<port>`, `https://localhost:<port>`, `https://[::1]:<port>`), which the
//   signed config's rule refuses (expedition-config.ts `expeditionConfig`). Any other address keeps that rule: no
//   port, and a host name;
// - the authority: `ATHENA_EXPEDITION_CA_FILE` names a PEM certificate (the stand-in's `ca.pem`), trusted in place of
//   the system's, for such a loopback address only (expedition.ts `Expedition.target`). The file is read for each
//   request, so a stand-in started after the Desktop is reached.
//
// A managed release, or a start without `ATHENA_DEV_OVERRIDES=1`, keeps the config's rule and trusts the system's
// authorities only. The key still goes to no other address than the config's (expedition-http.ts).

import { readFileSync } from 'node:fs'

import type { DevOverrides } from './client-config'

/** The PEM file of the authority to trust for a loopback workbench while dev overrides are allowed. */
export const EXPEDITION_DEV_CA_FILE_ENV = 'ATHENA_EXPEDITION_CA_FILE'

/** A larger file is no stand-in's authority. */
export const EXPEDITION_DEV_CA_MAX_BYTES = 64 * 1024

/** A loopback address with a port: what the stand-in listens on. */
const DEV_ADDRESS = /^https:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})$/

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/

/** Whether `value` is a loopback `https://` address with a port, the only kind dev overrides add. */
export function isExpeditionDevAddress(value: unknown): value is string {
  const port = typeof value === 'string' ? DEV_ADDRESS.exec(value)?.[1] : undefined

  return port !== undefined && Number(port) <= 65535
}

/** The authority for a loopback workbench, read when asked; null when there is none to trust. */
export type ExpeditionDevAuthority = () => null | string

export const NO_EXPEDITION_DEV_AUTHORITY: ExpeditionDevAuthority = () => null

type Env = Record<string, string | undefined>

/**
 * The development authority: the PEM file `ATHENA_EXPEDITION_CA_FILE` names, only while dev overrides are allowed.
 * Otherwise, and for a file that is missing, too large or holds no certificate, there is none.
 */
export function expeditionDevAuthority(
  env: Env,
  devOverrides: Pick<DevOverrides, 'allowed'>,
  log: (line: string) => void = () => {}
): ExpeditionDevAuthority {
  const file = env[EXPEDITION_DEV_CA_FILE_ENV]?.trim()

  if (!devOverrides.allowed || !file) {
    return NO_EXPEDITION_DEV_AUTHORITY
  }

  log(
    `[athena] expedition: development authority from ${EXPEDITION_DEV_CA_FILE_ENV} (unmanaged build, dev overrides on)`
  )
  let warned = false

  return () => {
    let text: null | string

    try {
      const bytes = readFileSync(file)
      text = bytes.length <= EXPEDITION_DEV_CA_MAX_BYTES ? bytes.toString('utf8') : null
    } catch {
      text = null
    }

    if (text !== null && PEM_CERTIFICATE.test(text)) {
      return text
    }

    if (!warned) {
      warned = true
      log(`[athena] expedition: ${EXPEDITION_DEV_CA_FILE_ENV} names no PEM certificate; the system's authorities only`)
    }

    return null
  }
}
