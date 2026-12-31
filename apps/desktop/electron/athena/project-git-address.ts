// Athena's Project section (F39 slice 13): the address of a git repository Athena reaches for the user, to clone or to pull.
//
// Git takes far more than an address there: `ext::sh -c …` runs a program, `file://` and a path read this computer, and a
// word that starts with a dash is an option. So only `https://`, `ssh://` and `user@host:path` are taken.

export type GitAddress =
  | { address: string }
  /** It is not one Athena takes, or it holds a password or a token. */
  | { problem: 'address' | 'address_password' }

const MAX_ADDRESS = 1024

/** A name for a computer or an account that ssh cannot take for an option. */
const HOST = /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)$/
const USER = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/

const badPath = (path: string): boolean => path === '' || path.replace(/^\/+/, '').startsWith('-')

/**
 * The address, checked. `typed`: the user gave it now, so one that holds a password is not taken: it would be written into
 * the repository's settings and seen in the list of running programs. One that git has already is used as it is.
 */
export function gitAddress(text: string, typed: boolean): GitAddress {
  const address = text.trim()
  const bad: GitAddress = { problem: 'address' }

  // eslint-disable-next-line no-control-regex
  if (address === '' || address.length > MAX_ADDRESS || /[\u0000-\u0020\u007f\\]/.test(address)) {
    return bad
  }

  const url = /^(https|ssh):\/\/(?:([^@/?#]*)@)?([^/?#@]+?)(?::(\d{1,5}))?(\/[^?#]*)$/i.exec(address)

  if (url) {
    const [, scheme, account, host, , path] = url
    const [user = '', ...secret] = (account ?? '').split(':')

    if (!HOST.test(host!) || badPath(path!.slice(1))) {
      return bad
    }

    // An `https` address needs no name: what stands there is mostly a token.
    if (typed && account !== undefined && (secret.length > 0 || scheme!.toLowerCase() === 'https')) {
      return { problem: 'address_password' }
    }

    return scheme!.toLowerCase() === 'ssh' && account !== undefined && !USER.test(user) ? bad : { address }
  }

  // user@host:path, and not C:\path or a scheme git runs a helper for (`ext::`).
  const [, user, host, path] = /^(?:([^@:/]+)@)?([^@:/]+):(?!:)(.+)$/.exec(address) ?? []

  return host === undefined ||
    host.length < 2 ||
    !HOST.test(host) ||
    (user !== undefined && !USER.test(user)) ||
    /^\/\//.test(path!) ||
    badPath(path!)
    ? bad
    : { address }
}

/**
 * Whether what comes from an address may be from the HPC. `login`: its login host. A name without a dot is one of the
 * user's own ssh settings, and may stand for it.
 */
export function mayBeHpc(address: string, login: string): boolean {
  const host = /^(?:https|ssh):\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:]+)/i.exec(address)?.[1] ?? /^(?:[^@:/]+@)?([^:/]+):/.exec(address)?.[1] ?? ''

  return host.toLowerCase() === login.toLowerCase() || !/[.:]/.test(host)
}

/** The name git gives the folder of a clone; empty when the address names none that can be one. */
export function repositoryName(address: string): string {
  const name = address
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split(/[/:]/)
    .pop()!

  return isFolderName(name) ? name : ''
}

/** Whether this can be the name of a new folder on any computer. */
export const isFolderName = (name: string): boolean =>
  name.length > 0 &&
  Buffer.byteLength(name) <= 200 &&
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f\u007f<>:"/\\|?*]/.test(name) &&
  !/^[.\-~ ]|[. ]$/.test(name) &&
  !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)
