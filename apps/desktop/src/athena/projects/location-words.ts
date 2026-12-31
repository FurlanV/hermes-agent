/** F39 slice 04: what the window says of the folders of a project. Words only: nothing here asks or decides. */

import type { ExpeditionCallFailure } from '../../../electron/athena/expedition-call'
import type { ExpeditionState } from '../../../electron/athena/expedition-types'
import type { HpcSettingsProblem } from '../../../electron/athena/hpc-cluster-types'
import type { ProjectLocationCheckResult, ProjectLocationGit } from '../../../electron/athena/project-location-types'

import type { Holds, Location, Place } from './locations'

const count = (chats: number): string => `${chats} ${chats === 1 ? 'chat' : 'chats'}`

export const LOCATION_TEXT = {
  add: 'Add',
  addHere: 'Add to project',
  addTo: 'Add a folder or repository',
  back: (project: string) => `Back to ${project}`,
  browse: 'Browse…',
  cancel: 'Cancel',
  chatsMove: (chats: number) =>
    chats === 1
      ? '1 chat already works in this folder. It will move to this project.'
      : `${chats} chats already work in this folder. They will move to this project.`,
  check: 'Check',
  checkAgain: 'Check again',
  checking: 'Checking…',
  chooseExpedition: 'Projects on Expedition',
  connect: 'Connect',
  expeditionFind: 'Find a project on Expedition',
  expeditionMore: 'Only the first projects are shown. Type a part of the name to find another.',
  expeditionNone: 'No project was found.',
  failed: (why: string) => `The folders could not be read: ${why}`,
  field: { hpc: 'Folder on the HPC', laptop: 'Folder on this computer' },
  foundOk: 'Found. Files can be written there.',
  foundReadOnly: 'Found. It can be read, and not written.',
  heading: 'Folders and repositories',
  holds: 'What it holds',
  hpcHint: 'The full path, or one that starts with ~. Athena looks at it and changes nothing.',
  inProject: 'This one is already in the project.',
  mainCopy: 'main copy',
  mainFolder: 'main folder',
  makeMain: 'Make this the main copy',
  notAdded: (failed: readonly { path: string; why: string }[]) =>
    failed.map(({ path, why }) => `${path}: ${why}`).join('\n'),
  notAddedTitle: (project: string, folders: number) =>
    folders === 1
      ? `“${project}” is made. One folder could not be added`
      : `“${project}” is made. ${folders} folders could not be added`,
  notDone: 'Could not change the folder',
  openSettings: 'Open project settings',
  optionsOf: (place: string, path: string) => `Options for ${path}, ${place}`,
  pickTitle: 'Choose a folder',
  remove: 'Remove from project',
  removeAsk: (chats: number) =>
    chats > 0
      ? `Nothing is deleted on any computer. ${count(chats)} ${chats === 1 ? 'works' : 'work'} there and ${chats === 1 ? 'leaves' : 'leave'} the project with it.`
      : 'Nothing is deleted on any computer.',
  removeTitle: (path: string) => `Remove ${path} from the project?`,
  sameFolder: (path: string) => `This is the same folder as ${path}, which is already in the project.`,
  settings: 'Settings',
  setUp: 'Set up',
  told: 'Chats in this project are told these paths and what each folder holds, so the names in a path reach the model.',
  tryAgain: 'Try again',
  waiting: 'Waiting for sign-in'
} as const

export const PLACE_WORDS: Readonly<Record<Place, string>> = {
  expedition: 'Expedition',
  hpc: 'HPC',
  laptop: 'This computer'
}

export const HOLDS_WORDS: Readonly<Record<Holds, string>> = {
  code: 'Code',
  data: 'Data',
  documents: 'Documents',
  mixed: 'Files of several kinds'
}

/** "Git repository, branch main": what git says of a folder; null for one that is no repository. */
export const gitWords = (git: null | ProjectLocationGit): null | string =>
  git ? (git.branch ? `Git repository, branch ${git.branch}` : 'Git repository') : null

/** The one line on what a place holds and which copy it is. `all`: the project's places. */
export function placeLine(location: Location, all: readonly Location[]): string {
  const group = location.same_as ?? location.id
  const copies = all.filter(other => (other.same_as ?? other.id) === group)
  const main = copies.find(copy => copy.is_main)

  const copy =
    copies.length < 2
      ? null
      : location.is_main
        ? LOCATION_TEXT.mainCopy
        : `copy of the one ${main?.place === 'hpc' ? 'on the HPC' : `in ${main?.path}`}`

  return [HOLDS_WORDS[location.holds], gitWords(location.git), copy, location.main_folder ? LOCATION_TEXT.mainFolder : null]
    .filter(Boolean)
    .join(' · ')
}

// ── how a place is ────────────────────────────────────────────────────────────

/** What the user can do about a place Athena cannot reach. */
export type PlaceAction = 'connect' | 'expedition' | 'hpc'

export interface PlaceProblem {
  action?: PlaceAction
  text: string
}

export interface PlaceStatus {
  action?: PlaceAction
  look: 'bad' | 'good' | 'quiet'
  text: string
}

export interface Reach {
  /** Null while row F28 is off for the role, and before main's first answer. */
  expedition: ExpeditionState | null
  hpc: 'connected' | 'not_connected' | 'not_set_up' | 'off' | 'waiting'
}

const FOUND: Readonly<Record<Location['state'], PlaceStatus>> = {
  missing: { look: 'bad', text: 'Not found' },
  ok: { look: 'good', text: 'Connected' },
  read_only: { look: 'quiet', text: 'Read only' },
  unknown: { look: 'bad', text: 'Cannot be read' }
}

const NOT_FOR_YOU: PlaceStatus = { look: 'quiet', text: 'Not available' }

const HPC_REACH: Readonly<Record<Exclude<Reach['hpc'], 'connected'>, PlaceStatus>> = {
  not_connected: { action: 'connect', look: 'quiet', text: 'Not connected' },
  not_set_up: { action: 'hpc', look: 'quiet', text: 'Not set up' },
  off: NOT_FOR_YOU,
  waiting: { look: 'quiet', text: LOCATION_TEXT.waiting }
}

/** How a place is now: reachable first, then what the last look at it found. */
export function placeStatus({ place, state }: Pick<Location, 'place' | 'state'>, reach: Reach): PlaceStatus {
  if (place === 'hpc' && reach.hpc !== 'connected') {
    return HPC_REACH[reach.hpc]
  }

  if (place === 'expedition') {
    const { expedition } = reach

    if (!expedition || expedition.baseUrl === null) {
      return NOT_FOR_YOU
    }

    if (!expedition.key.saved || expedition.key.refused) {
      return { action: 'expedition', look: 'quiet', text: expedition.key.saved ? 'Key refused' : 'Not set up' }
    }

    if (expedition.paused) {
      return { look: 'quiet', text: 'Paused' }
    }
  }

  return FOUND[state]
}

// ── why a place cannot be added ───────────────────────────────────────────────

const HPC_REFUSED: Readonly<Record<HpcSettingsProblem, string>> = {
  denied_path: 'Your administrator keeps Athena out of this folder.',
  invalid: 'This is not a path. Type the full path of a folder.',
  not_absolute: 'Type the full path, or one that starts with ~.',
  required: 'Type the path of a folder.',
  root: 'This is the whole disk. Choose a folder of the project.',
  shared_parent: 'Other people’s folders are in this one. Choose a folder of the project.',
  too_many: 'Type one path.'
}

const HPC_ANSWERS = {
  bad_request: { text: 'This is not a path. Type the full path of a folder.' },
  not_a_folder: { text: 'This is a file, not a folder.' },
  not_found: { text: 'There is no such folder on the HPC.' },
  timed_out: { text: 'The HPC did not answer in time. Try again.' },
  unreadable: { text: 'Your account on the HPC may not open this folder.' },
  unresolvable: { text: 'This path leads nowhere: a link in it is broken or goes in a circle.' }
} as const satisfies Record<string, PlaceProblem>

/** Why a look at a folder on the HPC gave none. Null: main did not answer. */
export function hpcProblem(answer: Exclude<ProjectLocationCheckResult, { status: 'ok' }> | null): PlaceProblem {
  switch (answer?.status) {
    case undefined:
      return { text: 'Athena could not ask the HPC. Try again.' }

    case 'not_connected':
      return answer.reason === 'not_configured'
        ? { action: 'hpc', text: 'The HPC is not set up yet.' }
        : { action: 'connect', text: 'The HPC is not connected. Connect, then check again.' }

    case 'refused':
      return { text: HPC_REFUSED[answer.problem] }

    default:
      return HPC_ANSWERS[answer!.status]
  }
}

export const EXPEDITION_PROBLEMS: Readonly<Record<'bad_request' | ExpeditionCallFailure, PlaceProblem>> = {
  bad_request: { text: 'Athena could not ask Expedition. Try again.' },
  key_refused: { action: 'expedition', text: 'Expedition refused your key. Save another one.' },
  no_key: { action: 'expedition', text: 'Expedition is not set up yet: it needs your key.' },
  not_configured: { text: 'Your administrator has not named a workbench Athena can use.' },
  not_found: { text: 'Expedition does not have this list.' },
  not_permitted: { text: 'Your account on Expedition may not list projects.' },
  unreachable: { text: 'Expedition did not answer. Check that you are on the hospital’s network.' },
  workbench_error: { text: 'Expedition had a problem. Try again later.' }
}
