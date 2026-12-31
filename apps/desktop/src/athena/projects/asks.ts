/**
 * What main asks the user before the agent cancels a job, stops a run or writes to Expedition in a chat of a project
 * (F39 slice 05). `$projectAsks` is the window's copy of the questions main holds open (electron/athena/project-asks.ts);
 * the dialog (ask-dialog.tsx) shows the first. Main is the authority: nothing here does what is asked. It stays empty
 * while row F39 is off and outside Electron.
 */

import { atom, computed } from 'nanostores'

import { PROJECT_ASK_KINDS, type ProjectAsk, type ProjectAsksApi } from '../../../electron/athena/project-ask-types'
import { PROJECTS_FEATURE } from '../../../electron/athena/project-run-types'
import { rowIsOn } from '../look/look'
import { $clientConfig } from '../managed/client-config'

export const $projectAsks = atom<readonly ProjectAsk[]>([])

const $on = computed($clientConfig, snapshot => rowIsOn(snapshot, PROJECTS_FEATURE))

const api = (): ProjectAsksApi | undefined =>
  (window as { athenaDesktop?: { projects?: ProjectAsksApi } }).athenaDesktop?.projects

const isAsk = (value: unknown): value is ProjectAsk =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as ProjectAsk).id === 'string' &&
  typeof (value as ProjectAsk).subject === 'string' &&
  PROJECT_ASK_KINDS.includes((value as ProjectAsk).kind)

const take = (asks: unknown): void => $projectAsks.set(Array.isArray(asks) ? asks.filter(isAsk) : [])

/** Hand the user's answer to main; false when main did not take it. A question that is gone was answered elsewhere. */
export async function answerProjectAsk(id: string, yes: boolean): Promise<boolean> {
  const result = await api()?.answerAsk({ id, yes }).catch(() => null)

  if (!result) {
    return false
  }

  $projectAsks.set($projectAsks.get().filter(ask => ask.id !== id))

  return true
}

/** Follow main's questions. Returns the unsubscribe. */
export function connectProjectAsks(): () => void {
  const main = api()

  if (!main?.onAsksChanged) {
    return () => {}
  }

  const offChanged = main.onAsksChanged(take)

  // The channels are there only while the row is on.
  const offOn = $on.subscribe(on => {
    if (on) {
      void main.asks().then(take, () => {})
    } else {
      take([])
    }
  })

  return () => {
    offChanged()
    offOn()
  }
}
