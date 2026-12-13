// Athena Expedition (F28 slice 10): Settings › Expedition as main and the renderer both see it. No runtime imports,
// so the renderer and the sandboxed preload can use these. Main is the authority.

/** The feature row that gates Settings › Expedition, the `athena:expedition:*` channels and everything else of F28. */
export const EXPEDITION_FEATURE = 'F28'

/** The Settings page's entry in the feature registry (row F28): the view `expedition`, `?tab=expedition`. */
export const EXPEDITION_SETTINGS_PAGE_ENTRY = 'settings:expedition'

/** The form on that page (row F28). */
export const EXPEDITION_SETTINGS_ENTRY = 'settings-control:expedition'

/** The window's channels (mirrored in preload-bridge.ts). Row F28's wildcard (`athena:expedition:*`) covers them. */
export const EXPEDITION_CHANNELS = Object.freeze({
  /** main → every window: the state after each change. */
  changed: 'athena:expedition:changed',
  status: 'athena:expedition:status'
} as const)

/**
 * What the window is told of Expedition. Never the key, nor any part of it.
 */
export interface ExpeditionState {
  /**
   * The workbench's address, from the signed client config (`expedition.base_url`). The page shows it and never asks
   * for it. Null when the config's section is one Athena refuses: Expedition is then not configured on this laptop.
   */
  baseUrl: null | string
  /** The key: only whether one is saved. */
  key: { saved: boolean }
}

/** `window.athenaDesktop.expedition`. The calls reject while row F28 is off, in a stock build and outside Electron. */
export interface AthenaExpeditionApi {
  onChanged: (callback: (state: ExpeditionState) => void) => () => void
  status: () => Promise<ExpeditionState>
}
