/**
 * F36 slice 14: a role's new installs start in Simple mode (feature row F36, off by default).
 *
 * It happens once, when the first verified config that names a role arrives, that is at the first sign-in. With the
 * row on, a new install (`first-start.ts`) is put in Simple mode. With it off, nothing changes. Either way the install
 * is then marked `done` and no later config, restart or role change touches the mode again. A user who changed the
 * mode before signing in has chosen, so that also marks it `done`.
 *
 * Upstream's default (Advanced) and the way the mode is stored are as they were.
 */

import { $interfaceMode, setInterfaceMode } from '@/store/interface-mode'

import { featureStates } from '../../../electron/athena/feature-registry'

import { $clientConfig, type ClientConfigSnapshot } from './client-config'
import { readStartModeMark, writeStartModeMark } from './first-start'

export const START_MODE_FEATURE = 'F36'

/** The one primary window. Other kinds of window have a `win` in their address, and File › New Window's a `peer`. */
const isPrimaryWindow = () => {
  const params = new URLSearchParams(window.location.search)

  return !params.has('win') && !params.has('peer')
}

const isSignedIn = (snapshot: ClientConfigSnapshot | null): snapshot is ClientConfigSnapshot =>
  Boolean(snapshot?.role) && snapshot?.source !== 'bundled' && snapshot?.variant !== 'stock'

/** Follow the config until the one decision is made. Called once at boot; returns the unsubscribe. */
export function installStartMode(): () => void {
  if (!isPrimaryWindow() || readStartModeMark() !== 'waiting') {
    return () => {}
  }

  let timer: ReturnType<typeof setTimeout> | undefined

  const decide = () => {
    timer = undefined
    const snapshot = $clientConfig.get()

    // Another window may have decided meanwhile.
    if (!isSignedIn(snapshot) || readStartModeMark() !== 'waiting') {
      return
    }

    stop()
    writeStartModeMark('done')

    if (featureStates(snapshot.config).flag(START_MODE_FEATURE)) {
      setInterfaceMode('simple')
    }
  }

  const offMode = $interfaceMode.listen(() => {
    stop()
    writeStartModeMark('done')
  })

  const offConfig = $clientConfig.subscribe(snapshot => {
    if (isSignedIn(snapshot) && timer === undefined) {
      // Not at once: at boot this runs before `main.tsx` starts the shared preferences' sync, and a mode written
      // before that is not sent to the machine's store, which would then put Advanced back on the next start.
      timer = setTimeout(decide, 0)
    }
  })

  function stop() {
    offMode()
    offConfig()
    clearTimeout(timer)
  }

  return stop
}
