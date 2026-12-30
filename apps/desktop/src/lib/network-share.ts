// Windows signs in to `\\server\share` with the user's password hash as soon as a program looks at
// it. What a reply names is drawn without a click, so it must not reach a share until the user
// opens it. The main process refuses these reads (electron/network-share.ts); this side covers the
// sources the page would load itself, and says which reads the user asked for.

import { isBrowserHostedDesktop, isWindowsPlatform } from '@/lib/platform'

// Main process and share are both this Windows computer's: a browser page reads neither.
const onWindowsDesktop = () => isWindowsPlatform() && !isBrowserHostedDesktop()

// The two WSL names are this computer.
const SHARE_RE = /^[\\/]{2}(?!(?:wsl\$|wsl\.localhost)[\\/])/i

/** Whether a path or `file:` URL is on another computer, in any spelling a browser or Windows accepts. */
export function isNetworkShare(target: string): boolean {
  if (!onWindowsDesktop()) {
    return false
  }

  // The URL parser drops these characters, so `\t//server/a.png` still names a server.
   
  const spelled = target.replace(/^[\0-\x20]+|[\t\n\r]/g, '')

  if (!/^file:/i.test(spelled)) {
    return SHARE_RE.test(spelled)
  }

  try {
    const { hostname, pathname } = new URL(spelled)

    return hostname ? SHARE_RE.test(`//${decodeURIComponent(hostname)}/`) : /^(?:[\\/]|%2f|%5c){2}/i.test(pathname)
  } catch {
    return true
  }
}

/** Last argument of a bridge read the user asked for: only then may it reach a network share. */
export const opened = (): [] | ['opened'] => (onWindowsDesktop() ? ['opened'] : [])
