// The user's own key for a package that asks for one (F34), between Electron main and the renderer. Types only: no
// value here ever holds a key on its way back from main.

/** `none`: no key; `refused`: the service no longer accepts it; `reenter`: the server can no longer read it. */
export type UserKeyState = 'none' | 'ok' | 'reenter' | 'refused'

/** Today's use of the user's account at the service, in US dollars, as a check just read it. */
export interface UserKeyAccount {
  budget: number
  left: number
  used: number
}

/** What the Athena server says of the stored key. Never the key. */
export interface UserKeyView {
  /** After a check that the service answered. */
  account?: UserKeyAccount
  /** The key's last characters, or '' when it is too short to show any. */
  hint: string
  set: boolean
  state: UserKeyState
}

export type UserKeyResult = { key: UserKeyView; ok: true } | { code: string; message: string; ok: false }
