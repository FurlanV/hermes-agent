// Athena Expedition: the one place that sends the user's key to the workbench (F28 slice 12, design D).
//
// - It adds `authorization: Bearer <key>` and nothing else does. Main holds the key (expedition-credential.ts) and
//   hands it here for one request at a time; it is never logged, never put in an answer, and never in an error.
// - It sends only to the workbench's address (`baseUrl`: the signed client config's `expedition.base_url`), over
//   https, on a path from `EXPEDITION_CALLS`: the method and path of each call Athena makes, fixed here. A caller names
//   a call; it never gives an address, a path or a header. (Slice 45 makes this the closed list, with a test that
//   pins it and the patterns an id or a path must pass; each later slice adds its own call.)
// - It follows no redirect at all, so the key can never be sent to another host: a 3xx answers `redirected`.
// - Each request has a limit of 30 s in all (`EXPEDITION_HTTP_LIMITS.timeoutMs`), and an answer is read up to a size
//   cap (`maxBytes`, 1 MiB): a longer one is cut off and answers `too_large`.
// - The trust is the system's: Node's default authorities, to which main adds the system's own store at start
//   (`installSystemCaTrust`, electron/system-ca.ts). The hospital's authority signs the workbench's certificate (open
//   question 8). Only a test gives another authority (`ca`: the stand-in's, expedition-standin.ts); main never does.
// - No proxy (F28 decision 10): the workbench is reached directly, on the hospital network or its VPN.
//
// What comes back is the status and the JSON body, or one word for why there is none: `unreachable` (a name that
// does not resolve, a refused or cut connection), `certificate` (the certificate is not trusted, or not the host's),
// `no_answer` (the limit passed), `redirected`, `not_json` (the answer is not JSON: a sign-in page, another site) or
// `too_large`.

import type { IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'

/** The calls Athena makes to the workbench: method and path, fixed. */
export const EXPEDITION_CALLS = Object.freeze({
  /** Test connection (slice 12): is the key good for the API, and whose is it. Answers `{valid, username, message}`. */
  validateKey: Object.freeze({ method: 'POST', path: '/api/v2/auth/validate_key' })
} as const)

export type ExpeditionCall = keyof typeof EXPEDITION_CALLS

export interface ExpeditionHttpLimits {
  /** The most bytes of an answer that are read. */
  maxBytes: number
  /** How long a request may take in all, from the connection to the last byte. */
  timeoutMs: number
}

export const EXPEDITION_HTTP_LIMITS: ExpeditionHttpLimits = Object.freeze({ maxBytes: 1024 * 1024, timeoutMs: 30_000 })

/** Where a request goes. */
export interface ExpeditionTarget {
  /** The workbench's address: `https://` and a host (a port only in tests: the stand-in's). */
  baseUrl: string
  /** Tests only: the one authority to trust in place of the system's (the stand-in's `ca`). Main never sets it. */
  ca?: string
}

export type ExpeditionHttpFailure =
  'certificate' | 'no_answer' | 'not_json' | 'redirected' | 'too_large' | 'unreachable'

export type ExpeditionHttpAnswer = { body: unknown; status: number } | { failure: ExpeditionHttpFailure }

/** Node's words for a certificate that is not trusted, or not the host's. */
const CERTIFICATE_CODES: ReadonlySet<string> = new Set([
  'CERT_CHAIN_TOO_LONG',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REJECTED',
  'CERT_REVOKED',
  'CERT_SIGNATURE_FAILURE',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
  'INVALID_CA',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
])

/** Why a request got no answer, in one word, from Node's error. Nothing of the error itself is kept. */
export function expeditionNetworkFailure(error: unknown): 'certificate' | 'unreachable' {
  const code = (error as { code?: unknown } | null)?.code

  if (typeof code === 'string' && (CERTIFICATE_CODES.has(code) || /^ERR_(SSL|TLS)_/.test(code))) {
    return 'certificate'
  }

  return 'unreachable'
}

/** The address a call goes to: the workbench's origin and the call's own path. Anything but https is refused. */
export function expeditionUrl(baseUrl: string, call: ExpeditionCall): URL {
  const base = new URL(baseUrl)

  if (base.protocol !== 'https:' || base.username !== '' || base.password !== '') {
    throw new Error('expedition: the workbench address must be https:// and a host')
  }

  const url = new URL(EXPEDITION_CALLS[call].path, base.origin)

  if (url.origin !== base.origin) {
    throw new Error('expedition: a call may not leave the workbench')
  }

  return url
}

/**
 * Make one call to the workbench with the key. Answers the status and the JSON body, or why there is none. Never
 * throws for what the network or the workbench does; throws only for an address that is not https.
 */
export function expeditionRequest(
  target: ExpeditionTarget,
  call: ExpeditionCall,
  key: string,
  options: { body?: unknown; limits?: Partial<ExpeditionHttpLimits> } = {}
): Promise<ExpeditionHttpAnswer> {
  const url = expeditionUrl(target.baseUrl, call)
  const limits = { ...EXPEDITION_HTTP_LIMITS, ...options.limits }
  const payload = options.body === undefined ? null : Buffer.from(JSON.stringify(options.body), 'utf8')

  return new Promise(resolve => {
    let settled = false
    /** Why Athena cut the request off itself, said before the cut: what the errors that follow it then answer. */
    let cut: 'no_answer' | 'too_large' | null = null

    const cutOff = (why: 'no_answer' | 'too_large'): void => {
      cut = why
      req.destroy()
      finish({ failure: why })
    }

    const finish = (answer: ExpeditionHttpAnswer): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(answer)
      }
    }

    const req = httpsRequest(
      url,
      {
        // A new connection each time: nothing of one request outlives it.
        agent: false,
        ...(target.ca === undefined ? {} : { ca: target.ca }),
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${key}`,
          ...(payload ? { 'content-length': String(payload.length), 'content-type': 'application/json' } : {}),
          'user-agent': 'Athena'
        },
        method: EXPEDITION_CALLS[call].method
      },
      (res: IncomingMessage) => {
        const status = res.statusCode ?? 0

        if (status >= 300 && status < 400) {
          // Never followed: the key is not sent anywhere else.
          res.resume()
          finish({ failure: 'redirected' })
          req.destroy()

          return
        }

        const chunks: Buffer[] = []
        let size = 0

        res.on('data', (chunk: Buffer) => {
          size += chunk.length

          if (size > limits.maxBytes) {
            cutOff('too_large')

            return
          }

          chunks.push(chunk)
        })
        res.on('error', () => finish({ failure: cut ?? 'unreachable' }))
        res.on('end', () => {
          const type = String(res.headers['content-type'] ?? '').toLowerCase()

          if (!type.startsWith('application/json')) {
            finish({ failure: 'not_json' })

            return
          }

          try {
            finish({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown, status })
          } catch {
            finish({ failure: 'not_json' })
          }
        })
      }
    )

    const timer = setTimeout(() => cutOff('no_answer'), limits.timeoutMs)

    timer.unref?.()

    req.on('error', error => finish({ failure: cut ?? expeditionNetworkFailure(error) }))

    req.end(payload ?? undefined)
  })
}
