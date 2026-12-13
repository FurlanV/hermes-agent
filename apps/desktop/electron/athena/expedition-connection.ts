// Athena Expedition: the connection test's one call (F28 slice 12).
//
// `POST /api/v2/auth/validate_key` with `{"audience": "API"}` (the workbench's specification, 26.08.19), sent with
// the key by expedition-http.ts. The workbench answers `{valid, username, message}`, so a key that is good also names
// its user. Where the key goes in the request (the `authorization` header) is what the spike tries (slice 41).
//
// How an answer reads, in the test's words (`ExpeditionTestFailure`):
// - 200 with `valid: true`: the key works, for the user named. `valid: false`: refused, or `no_audience` when the
//   workbench's message says the key lacks the audience (a key made without "API" works for nothing Athena does).
// - 401: refused (`no_audience` when its message names the audience). 403: `not_permitted`.
// - A redirect (never followed), an answer that is not JSON, or one that is not the API's: `not_a_workbench`. So is a
//   404 or 405: no such call there. Any other status: `workbench_error`.
// - No connection: `unreachable` or `certificate`; nothing within the limit: `no_answer`.
// Nothing the workbench said is passed on but the user name: the page shows a fixed text for each word.

import { type ExpeditionHttpLimits, expeditionRequest, type ExpeditionTarget } from './expedition-http'
import type { ExpeditionTestFailure } from './expedition-types'

/** The audience a key must have for the API v2, which every call Athena makes is. */
export const EXPEDITION_AUDIENCE = 'API'

export type ExpeditionKeyCheck = { failure: ExpeditionTestFailure } | { username: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Whether the workbench's message says the key lacks the audience. */
const namesAudience = (body: unknown): boolean =>
  isRecord(body) &&
  ['message', 'error'].some(field => typeof body[field] === 'string' && /audience/i.test(body[field] as string))

/** Ask the workbench whether the key is good for the API, and whose it is. */
export async function validateExpeditionKey(
  target: ExpeditionTarget,
  key: string,
  limits?: Partial<ExpeditionHttpLimits>
): Promise<ExpeditionKeyCheck> {
  const answer = await expeditionRequest(target, 'validateKey', key, {
    body: { audience: EXPEDITION_AUDIENCE },
    limits
  })

  if ('failure' in answer) {
    switch (answer.failure) {
      case 'certificate':

      case 'no_answer':

      case 'unreachable':
        return { failure: answer.failure }

      default:
        return { failure: 'not_a_workbench' }
    }
  }

  const { body, status } = answer

  if (status === 200) {
    if (!isRecord(body) || typeof body.valid !== 'boolean') {
      return { failure: 'not_a_workbench' }
    }

    if (body.valid) {
      return { username: typeof body.username === 'string' ? body.username : '' }
    }

    return { failure: namesAudience(body) ? 'no_audience' : 'key_refused' }
  }

  if (status === 401) {
    return { failure: namesAudience(body) ? 'no_audience' : 'key_refused' }
  }

  if (status === 403) {
    return { failure: 'not_permitted' }
  }

  return {
    failure: status === 404 || status === 405 || status < 200 || status > 599 ? 'not_a_workbench' : 'workbench_error'
  }
}
