// Athena's Project section (F39 slice 05): the channels of a project's level (project-rules.ts). They are row F39's: not
// registered while it is off, and each call asks the row again and must come from the main frame of one of the app's own
// windows. This is the only way a level is set, and a project forgotten. The pause of a project (slice 11) is row F39c's
// too.

import type { BrowserWindow, IpcMain } from 'electron'

import type { AthenaClientConfig } from './client-config'
import { hpcWindowChannel } from './hpc-agent-session'
import { onMainPoliciesChanged } from './main-policy'
import { PROJECT_RULE_CHANNELS } from './project-rule-types'
import type { ProjectRules } from './project-rules'
import { PLANS_FEATURE, PROJECTS_FEATURE } from './project-run-types'

export interface InstallProjectRulesOptions {
  allWindows: () => readonly Pick<BrowserWindow, 'isDestroyed' | 'webContents'>[]
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
  ipcMain: Pick<IpcMain, 'handle'>
  /** The user changed the level of a project, or paused it or let it go on (F39 slice 17). */
  onChosen?: () => void
  /** The user chose "Runs small jobs" (F39 slice 17). `before`: a project was at it before now. */
  onSmall?: (before: boolean) => void
  rules: ProjectRules
}

export function installAthenaProjectRules({ allWindows, clientConfig, ipcMain, onChosen, onSmall, rules }: InstallProjectRulesOptions): {
  close: () => void
  /** The level of a project changed: the windows ask again. */
  tell: () => void
} {
  const live = () => allWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
  const guarded = hpcWindowChannel(clientConfig, live, PROJECTS_FEATURE)

  const tell = () => {
    if (rules.on()) {
      for (const win of live()) {
        // No level: the window asks for the project it shows.
        win.webContents.send(PROJECT_RULE_CHANNELS.changed, null)
      }
    }
  }

  ipcMain.handle(
    PROJECT_RULE_CHANNELS.read,
    guarded(PROJECT_RULE_CHANNELS.read, payload => rules.view(payload))
  )
  ipcMain.handle(
    PROJECT_RULE_CHANNELS.set,
    guarded(PROJECT_RULE_CHANNELS.set, payload => {
      const before = rules.hadSmall()
      const answer = rules.set(payload)

      if (answer.status === 'ok') {
        onChosen?.()

        if (answer.level === 'small') {
          onSmall?.(before)
        }

        tell()
      }

      return answer
    })
  )

  const pausing = hpcWindowChannel(clientConfig, live, PLANS_FEATURE)

  ipcMain.handle(
    PROJECT_RULE_CHANNELS.pause,
    pausing(PROJECT_RULE_CHANNELS.pause, payload => {
      const answer = rules.pause(payload)

      if (answer.status === 'ok') {
        onChosen?.()
        tell()
      }

      return answer
    })
  )

  ipcMain.handle(
    PROJECT_RULE_CHANNELS.chatOpened,
    guarded(PROJECT_RULE_CHANNELS.chatOpened, payload => rules.opened(payload))
  )
  ipcMain.handle(
    PROJECT_RULE_CHANNELS.forget,
    guarded(PROJECT_RULE_CHANNELS.forget, payload => rules.forget(payload))
  )

  const begin = () => {
    rules.tellMax()
    rules.look()
  }

  begin()

  return {
    // The admin's highest level may have changed.
    close: onMainPoliciesChanged(() => {
      begin()
      tell()
    }),
    tell
  }
}
