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

/** `no_cli`: this app cannot find the athena CLI; `timeout`: it did not answer; `failed`: anything else. */
export interface AccountFailure {
  code: 'failed' | 'no_cli' | 'timeout'
  message: string
  ok: false
}

export type AccountStatusResult = AccountFailure | { ok: true; status: AccountStatus }
