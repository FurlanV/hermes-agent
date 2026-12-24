// F36 slice 18: the messages behind Athena › Settings… in the macOS app menu (no imports, so the renderer can use it).

/** Mirrored in preload-bridge.ts. */
export const SETTINGS_MENU_CHANNELS = Object.freeze({
  /** Main to a window: Settings was asked for. The window answers with `take`. */
  open: 'athena:settings-menu:open',
  /** A window to main: is a request waiting for this window? The answer is given once. */
  take: 'athena:settings-menu:take'
})

/** `window.athenaDesktop.settingsMenu` (preload-bridge.ts). */
export interface AthenaSettingsMenuApi {
  onOpen: (callback: () => void) => () => void
  take: () => Promise<boolean>
}
