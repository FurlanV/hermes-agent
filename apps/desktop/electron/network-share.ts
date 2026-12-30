import type { Session } from 'electron'

// Merely looking at `\\server\share\a.png` makes Windows sign in to that server with the user's
// password hash. A reply can name such a path, so nothing here may touch one until the user asks.

/**
 * Whether a resolved path is on a network share. Resolve first: that turns every mix of slashes
 * into `\\`, while on macOS and Linux it leaves no leading `//`. The two WSL names are this computer.
 */
export function isNetworkShare(resolvedPath: string): boolean {
  return /^[\\/]{2}(?!(?:wsl\$|wsl\.localhost)[\\/])/i.test(resolvedPath)
}

/** Whether loading a `file:` URL would reach another computer. `appHost`: where the app itself is installed. */
export function fileUrlNamesShare(url: string, appHost = ''): boolean {
  try {
    const { hostname, pathname } = new URL(url)

    if (hostname) {
      return hostname !== appHost && isNetworkShare(`//${decodeURIComponent(hostname)}/`)
    }

    // `file:////server/share` has no host, and Chromium still reads it as a share.
    return /^(?:[\\/]|%2f|%5c){2}/i.test(pathname)
  } catch {
    return true
  }
}

/**
 * Refuse such loads for the app's own windows, whatever put the URL there: an `<img>` in Markdown,
 * CSS, or an inline HTML preview. In a `file://` page even `src="//server/a.png"` is a share.
 * A session keeps one `onBeforeRequest` listener, and this is the default session's.
 */
export function blockNetworkShareLoads(session: Session, appUrl: string): void {
  const appHost = new URL(appUrl).hostname

  session.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (details, callback) =>
    callback({ cancel: fileUrlNamesShare(details.url, appHost) })
  )
}
