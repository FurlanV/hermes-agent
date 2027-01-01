// Athena Expedition (F28 slice 20): one call of the closed list made for the agent's tools, and how its end reads in
// the tools' words.
//
// - The call is `Expedition.call` (expedition.ts): the workbench of the verified config, the key Athena may send by
//   itself (`usableKey`: never one the workbench refused), main's limits, and the closed list (expedition-http.ts).
//   With no workbench, no key or a refused key, nothing is sent.
// - What comes back is the status and the JSON body of a 2xx answer, or one word (`ExpeditionCallFailure`):
//   - `not_configured`, `no_key`, `key_refused`: the words of `expedition_status` (expedition-status-op.ts). A 401
//     is `key_refused`, and main marks the key refused (F28 decision 11), so it is not sent by itself again;
//   - `unreachable`: no connection, a certificate, no answer in time, a redirect (never followed) or an answer that
//     is not the API's: the agent needs only that it cannot work there now;
//   - `not_permitted` (403), `not_found` (404), `workbench_error` (any other status).
//   Nothing the workbench said is passed on with a failure.
// - A request off the closed list, or with a value that does not pass its pattern, is refused before anything is
//   sent (`ExpeditionCallRefused`). For an operation of the socket that is the agent's mistake: `expeditionOpCall`
//   answers it `bad_request`, as slice 45 says.

import type { Writable } from 'node:stream'

import type { Expedition } from './expedition'
import { type ExpeditionCall, ExpeditionCallRefused, type ExpeditionRequestOptions } from './expedition-http'
import { HpcSocketError } from './hpc-socket-types'

/** Why a call of the agent's tools got no answer it can use. */
export type ExpeditionCallFailure =
  'key_refused' | 'no_key' | 'not_configured' | 'not_found' | 'not_permitted' | 'unreachable' | 'workbench_error'

export const EXPEDITION_CALL_FAILURES: readonly ExpeditionCallFailure[] = [
  'not_configured',
  'no_key',
  'key_refused',
  'unreachable',
  'not_permitted',
  'not_found',
  'workbench_error'
]

/** A call's end: the body of a 2xx answer with its status, or why there is none. */
export type ExpeditionCallAnswer = { body: unknown; status: number } | ExpeditionCallFailed

/**
 * `open`: the answer does not say that the call was not carried out. A proxy in front of the workbench answers 502, 503
 * or 504 when it stops waiting, and the workbench may do the work after that; its own 500 may come after half of it.
 */
export interface ExpeditionCallFailed {
  failure: ExpeditionCallFailure
  open?: true
}

/** Whether an answer with this status leaves open what became of the call. */
export const expeditionLeavesOpen = (status: number): boolean => status >= 500 || status === 408

/** Whether a call that failed so may have been carried out, or may still be. */
export const expeditionMayHave = ({ failure, open }: ExpeditionCallFailed): boolean => failure === 'unreachable' || open === true

/**
 * A download's end (slice 23): the bytes of a 2xx answer, at most the cap, whether there were more, and the size the
 * workbench announced; or why there is none. The bytes still hold whatever the file held, the key too: scrub them.
 */
export type ExpeditionDownloadCallAnswer =
  { bytes: Buffer; size: null | number; status: number; truncated: boolean } | ExpeditionCallFailed

/**
 * A download into a sink's end (slice 27): how many bytes of a 2xx answer were written, at most the cap, whether there
 * were more, and the size the workbench announced; or why there is none.
 */
export type ExpeditionSinkCallAnswer =
  { size: null | number; status: number; truncated: boolean; written: number } | ExpeditionCallFailed

/** The word for an answer that is not 2xx. */
export function expeditionStatusFailure(status: number): Exclude<ExpeditionCallFailure, 'no_key' | 'not_configured'> {
  switch (status) {
    case 401:
      return 'key_refused'

    case 403:
      return 'not_permitted'

    case 404:
      return 'not_found'

    default:
      return 'workbench_error'
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * `Expedition.call` for an operation of the socket: a request Athena refused to build (off the closed list, a value
 * that does not pass its pattern) is the agent's `bad_request`. Nothing was sent then.
 */
export async function expeditionOpCall<C extends ExpeditionCall>(
  expedition: Pick<Expedition, 'call'>,
  call: C,
  options: ExpeditionRequestOptions<C> = {}
): Promise<ExpeditionCallAnswer> {
  try {
    return await expedition.call(call, options)
  } catch (error) {
    if (error instanceof ExpeditionCallRefused) {
      throw new HpcSocketError('bad_request')
    }

    throw error
  }
}

/** `Expedition.downloadTo` for an operation of the socket (slice 27): a request Athena refused to build is `bad_request`. */
export async function expeditionOpDownloadTo<C extends ExpeditionCall>(
  expedition: Pick<Expedition, 'downloadTo'>,
  call: C,
  options: ExpeditionRequestOptions<C> & { sink: Writable }
): Promise<ExpeditionSinkCallAnswer> {
  try {
    return await expedition.downloadTo(call, options)
  } catch (error) {
    if (error instanceof ExpeditionCallRefused) {
      throw new HpcSocketError('bad_request')
    }

    throw error
  }
}

/** `Expedition.download` for an operation of the socket (slice 23): a request Athena refused to build is `bad_request`. */
export async function expeditionOpDownload<C extends ExpeditionCall>(
  expedition: Pick<Expedition, 'download'>,
  call: C,
  options: ExpeditionRequestOptions<C> = {}
): Promise<ExpeditionDownloadCallAnswer> {
  try {
    return await expedition.download(call, options)
  } catch (error) {
    if (error instanceof ExpeditionCallRefused) {
      throw new HpcSocketError('bad_request')
    }

    throw error
  }
}
