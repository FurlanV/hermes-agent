import { TITLEBAR_HEIGHT, TOUCH_TITLEBAR_HEIGHT } from '@/app/shell/titlebar'
import { useAthenaLook } from '@/athena/look/look'
import { useMediaQuery } from '@/hooks/use-media-query'
import { hostHas } from '@/lib/host-capabilities'
import { TOUCH_POINTER_QUERY } from '@/lib/touch-interaction'

import { LOOK_TITLEBAR_HEIGHT } from '../../../electron/athena/window-chrome-types'

/** Browser touch chrome needs a 44px band, not Electron's compact 34px band. */
export function useTouchTitlebar(): boolean {
  const touch = useMediaQuery(TOUCH_POINTER_QUERY)

  return hostHas('touchSizedControls') && touch
}

export function useTitlebarHeight(): number {
  const touch = useTouchTitlebar()

  // Athena (F37): the look's bar is higher than both.
  if (useAthenaLook()) {
    return LOOK_TITLEBAR_HEIGHT
  }

  return touch ? TOUCH_TITLEBAR_HEIGHT : TITLEBAR_HEIGHT
}
