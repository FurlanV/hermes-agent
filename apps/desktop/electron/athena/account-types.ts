// The user's Athena account on this computer (F36 slice 07), between Electron main and the Athena desktop plugin
// (athena client/desktop-plugins/athena/src/api.ts mirrors these shapes). Types only: no value here holds a token.

export type CaptureTier = 'full' | 'metadata'

/** What the Athena plugin shows of `athena status --json`, and nothing else of it. */
export interface AccountStatus {
  /** Whether activity is recorded now: a policy is cached and it allows capture. */
  captureOn: boolean
  /** ISO time, or null with no policy. */
  policyExpiresAt: null | string
  role: null | string
  signedIn: boolean
  tier: CaptureTier | null
}

/** What a user may ask about their own captured data (F36 slice 09). A data steward acts on it by hand. */
export type DataRequestKind = 'delete' | 'export' | 'pause'

export type DataRequestStatus = 'completed' | 'in_review' | 'received' | 'rejected'

export interface DataRequestView {
  /** ISO time. */
  createdAt: string
  id: string
  kind: DataRequestKind
  status: DataRequestStatus
}

/**
 * - `no_cli`: this app cannot find the athena CLI;
 * - `timeout`: it did not answer (never for a sent request: that is `unknown`);
 * - `not_signed_in`, `unreachable`, `unavailable`, `refused`: the server has nothing;
 * - `unknown`: a request was sent and no answer came back, so it may be on the server;
 * - `failed`: anything else. A request that `failed` was not sent.
 */
export type AccountFailureCode =
  | 'failed'
  | 'no_cli'
  | 'not_signed_in'
  | 'refused'
  | 'timeout'
  | 'unavailable'
  | 'unknown'
  | 'unreachable'

export interface AccountFailure {
  code: AccountFailureCode
  /** One plain sentence. It never holds the CLI's or the server's own words. */
  message: string
  ok: false
}

export type AccountStatusResult = AccountFailure | { ok: true; status: AccountStatus }

export type DataRequestResult = AccountFailure | { ok: true; request: DataRequestView }

export type DataRequestsResult = AccountFailure | { ok: true; requests: DataRequestView[] }
