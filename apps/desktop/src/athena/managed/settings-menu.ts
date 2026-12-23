/**
 * F36 slice 18: Athena › Settings… in the macOS app menu, on the window's side. Main says that Settings was asked for
 * (electron/athena/settings-menu.ts); this window takes the request and opens the page `nav.settings` (⌘,) opens. A
 * request made before the window could hear it is taken here, when the renderer starts.
 */

import { SETTINGS_ROUTE } from '@/app/routes'
import { recordAction } from '@/store/desktop-metrics'
import { requestRoute } from '@/store/recovery-requests'

import type { AthenaSettingsMenuApi } from '../../../electron/athena/settings-menu-types'

const bridge = (): AthenaSettingsMenuApi | undefined =>
  (window as { athenaDesktop?: { settingsMenu?: AthenaSettingsMenuApi } }).athenaDesktop?.settingsMenu

/** Follow the menu item. Called once at boot; returns the unsubscribe. */
export function connectSettingsMenu(api: AthenaSettingsMenuApi | undefined = bridge()): () => void {
  if (!api) {
    return () => {}
  }

  const take = () =>
    void api.take().then(
      asked => {
        if (asked) {
          recordAction('nav.settings', 'menu')
          requestRoute(SETTINGS_ROUTE)
        }
      },
      () => undefined
    )

  const off = api.onOpen(take)
  take()

  return off
}
