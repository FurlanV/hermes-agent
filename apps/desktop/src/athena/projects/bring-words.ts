/** F39 slice 13: what the window says when a project's files are brought where they are needed. Words only. */

import {
  type CloneStop,
  COPY_MAX_BYTES,
  type CopyProblem,
  type MoveProblem,
  type ProjectMove,
  type PullChanged,
  type PullResult,
  type PullStop,
  type ResultsView,
  type ResultWait
} from '../../../electron/athena/project-bring-types'
import { formatFileSize } from '../folders/file-details'

import { moment, shownName } from './file-words'
import { PLACE_WORDS } from './location-words'
import type { Place } from './locations'

/** What was said of a row last. `quiet`: the row itself shows it, so it is only read aloud. */
export interface Said {
  /** The user can go on with a chat in the copy on this computer. */
  chat?: boolean
  text: string
  tone: 'bad' | 'plain' | 'quiet'
}

export const BRING_TEXT = {
  copyHere: 'Copy here',
  copying: 'Copying…',
  keepBoth: 'Keep both',
  move: 'Move to project space',
  moving: 'Moving on the HPC. Nothing passes through this computer.',
  openChat: 'Open a chat',
  pull: { expedition: 'Pull', hpc: 'Pull on the HPC', laptop: 'Pull' } as Readonly<Record<Place, string>>,
  pullHere: 'Pull on this computer',
  pulling: 'Pulling…',
  tooLarge: `Over ${formatFileSize(COPY_MAX_BYTES)}, so Athena does not copy it here.`
} as const

const many = (count: number, one: string): string => `${count.toLocaleString()} ${one}${count === 1 ? '' : 's'}`

const listed = (names: readonly string[], more = 0): string => {
  const all = [...names.map(shownName), ...(more > 0 ? [`${more.toLocaleString()} more`] : [])]

  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

// ── Pull ────────────────────────────────────────────────────────────────────

const PULL_STOPS: Readonly<Record<Exclude<PullStop, 'changed_files' | 'in_the_way' | 'programs'>, string>> = {
  address: 'The address of its remote is one Athena does not pull from. It has to start with https:// or ssh://.',
  ahead: 'This copy has commits the git server does not have yet. Nothing was pulled.',
  busy: 'Git is in the middle of something in this folder, such as a merge. Finish that first.',
  disk_full: 'There is not enough room for it.',
  diverged: 'This copy and the git server each have commits the other does not. They have to be merged, which a chat can help with.',
  failed: 'Git could not pull.',
  host_key: 'This computer does not know the git server yet. Connect to it once in a terminal, then try again.',
  missing: 'The folder is not there any more.',
  no_branch: 'The git server does not have this branch.',
  no_git: 'Git was not found.',
  no_remote: 'This repository has no remote to pull from.',
  not_a_repository: 'This folder is no git repository any more.',
  not_connected: 'The HPC is not connected. Connect it and try again.',
  not_found: 'The git server does not know this repository, or your account may not read it.',
  not_yours: 'This folder belongs to another user, so git does not change it.',
  on_no_branch: 'No branch is checked out here. Check one out first.',
  read_only: 'Nothing can be written in this folder.',
  refused: 'Athena may not change this folder.',
  sign_in: 'The git server asks who you are, and Athena never types a password. Set up an SSH key that works without one, or pull in a terminal.',
  timed_out: 'It took too long.',
  unreachable: 'The git server cannot be reached.'
}

/** Of these the user could think that something was done. */
const NOTHING_CHANGED: readonly PullStop[] = ['disk_full', 'failed', 'timed_out']

/** What can only go on with someone who reads both sides: for these a chat opens. */
const FOR_A_CHAT: readonly PullStop[] = ['ahead', 'changed_files', 'diverged', 'in_the_way']

/** Git stopped while it wrote the files, and not all is as it was. */
function stoppedInTheMiddle(why: PullStop, changed: PullChanged, names: string): Said {
  if (changed === 'unknown') {
    return {
      text:
        why === 'not_connected'
          ? 'The connection to the HPC was lost while git wrote the files. It may have finished there. Connect it and pull again to see.'
          : 'Git stopped while it wrote the files, and Athena could not see what is there now. Look at the folder before you go on.',
      tone: 'bad'
    }
  }

  const reason = why === 'disk_full' || why === 'read_only' || why === 'timed_out' ? PULL_STOPS[why] : PULL_STOPS.failed

  return {
    chat: true,
    text: `${reason} The version is the one of before, but these files are not as they were: ${names}. Each is the new version, or what was saved in it meanwhile. Look at them before you go on.`,
    tone: 'bad'
  }
}

export function pullSaid(result: PullResult): Said {
  if (result.status === 'pulled') {
    return { text: `Pulled ${many(result.commits, 'commit')}.`, tone: 'quiet' }
  }

  if (result.status === 'nothing_newer') {
    return {
      text: 'The git server has nothing newer. What the other copy has more is not pushed yet.',
      tone: 'plain'
    }
  }

  if (result.status === 'bad_request') {
    return { text: PULL_STOPS.missing, tone: 'bad' }
  }

  const names = listed(result.files ?? [], result.more)

  if (result.changed) {
    return stoppedInTheMiddle(result.why, result.changed, names)
  }

  const text =
    result.why === 'changed_files'
      ? `Not pulled: these files have changes that are not committed: ${names}. Commit the changes or put them back first.`
      : result.why === 'in_the_way'
        ? `Not pulled: ${names} would be written over. Move or rename what is here first.`
        : result.why === 'programs'
          ? `Not pulled: settings of this repository make git run other programs or go to another server (${names}). Pull it in a terminal if you trust them.`
          : `${PULL_STOPS[result.why]}${NOTHING_CHANGED.includes(result.why) ? ' Nothing was changed.' : ''}`

  return { chat: FOR_A_CHAT.includes(result.why), text, tone: 'bad' }
}

// ── clone ───────────────────────────────────────────────────────────────────

export const CLONE_TEXT = {
  address: 'Address of the repository',
  addressHint: 'It starts with https:// or is one of SSH, such as git@git.example.org:lab/study.git.',
  busy: 'Cloning…',
  clone: 'Clone',
  folder: 'Put it in',
  menu: 'Clone a repository…',
  notAdded: (path: string, why: string) => `It is in ${path}, but could not be added to the project: ${why}`,
  parentTitle: 'Choose the folder to put it in',
  start: 'Clone and add',
  stop: 'Stop',
  title: 'Clone a repository'
} as const

const CLONE_STOPS: Readonly<Record<CloneStop, string>> = {
  address: 'This is not an address Athena clones from. It has to start with https:// or be one of SSH.',
  address_password: 'This address holds a password or a token. Use the address without it.',
  disk_full: 'There is not enough room for it. Nothing was left behind.',
  exists: 'A folder with its name is there already. Choose another folder.',
  failed: 'Git could not clone it. Nothing was left behind.',
  host_key: PULL_STOPS.host_key,
  name: 'The name of this repository cannot be the name of a folder.',
  no_git: 'Git was not found on this computer.',
  no_parent: 'There is no such folder on this computer.',
  not_found: PULL_STOPS.not_found,
  protected: 'Athena puts nothing in this folder. Choose another one.',
  read_only: PULL_STOPS.read_only,
  sign_in: 'The git server asks who you are, and Athena never types a password. Set up an SSH key that works without one, or clone in a terminal.',
  stopped: 'Stopped. Nothing was left behind.',
  timed_out: 'It took too long. Nothing was left behind.',
  unreachable: PULL_STOPS.unreachable
}

export const cloneStopWords = (why: 'busy' | CloneStop): string =>
  why === 'busy' ? 'Another repository is being cloned. Wait for it to finish.' : CLONE_STOPS[why]

// ── one file ────────────────────────────────────────────────────────────────

const COPY_PROBLEMS: Readonly<Record<CopyProblem, string>> = {
  changed: 'the file changed while it was copied. Try again.',
  connection_lost: 'the connection was lost. No part of it was left behind.',
  disk_full: 'there is not enough room. No part of it was left behind.',
  failed: 'something went wrong. No part of it was left behind.',
  missing: 'it is not there any more.',
  name: 'this computer cannot have a file with this name.',
  no_folder: 'the project’s folder on this computer cannot take it.',
  not_a_file: 'it is not a file.',
  not_connected: 'the HPC is not connected.',
  protected: 'Athena does not read this folder.',
  refused: 'it is in a folder Athena may not use.',
  secret: 'it may hold a password or a key.',
  timed_out: 'it took too long. No part of it was left behind.',
  too_large: `it is over ${formatFileSize(COPY_MAX_BYTES)}.`,
  unreadable: 'it may not be opened with your account.'
}

export const copyProblemWords = (why: CopyProblem): string => `Not copied: ${COPY_PROBLEMS[why]}`

export const existsQuestion = (path: string) => ({
  confirmLabel: BRING_TEXT.keepBoth,
  description: 'It is another file. Nothing is replaced: keep both, and the new one gets a number in its name.',
  title: `“${shownName(path.split(/[\\/]/).at(-1)!)}” is there already`
})

export const syncedQuestion = (service: string) => ({
  confirmLabel: 'Copy it anyway',
  description: `This project’s folder is one that ${service} sends to its servers. A file from the HPC can hold data about patients.`,
  title: `Copy it to a folder in ${service}?`
})

/** Why a result did not come by itself. */
export function waitWords(wait: ResultWait, size: null | number, maxMb: number): string {
  switch (wait) {
    case 'exists':
      return 'Not copied here: another file has its name.'

    case 'no_place':
      return 'Not copied here: it is in no folder of this project.'

    case 'off':
      return 'Not copied here by itself: the rule is off.'

    case 'run_too_large':
      return 'Not copied here: the results of its job are over 200 MB together.'

    case 'synced':
      return 'Not copied here by itself: the project’s folder is synced.'

    case 'too_large':
      return size !== null && size > COPY_MAX_BYTES
        ? BRING_TEXT.tooLarge
        : `Not copied here by itself: it is over ${maxMb} MB.`

    default:
      return `Not copied here: ${COPY_PROBLEMS[wait]}`
  }
}

/** Of a row that has copies here. `made`: a job of the project made it. */
export function copiedWords({ files, older }: { files: number; older: number }, isFile: boolean, made: boolean): string {
  if (isFile) {
    return `${made ? 'Made on HPC, copied here to open.' : 'On the HPC, copied here to open.'}${older > 0 ? ' The one on the HPC is newer.' : ''}`
  }

  const old = older === 0 ? '' : older === files ? ' The ones on the HPC are newer.' : ` ${older.toLocaleString()} of them ${older === 1 ? 'is' : 'are'} older than on the HPC.`

  return `${many(files, 'file')} of it ${files === 1 ? 'is' : 'are'} copied here to open.${old}`
}

export const waitingInside = (count: number): string =>
  `${many(count, 'result')} in it ${count === 1 ? 'was' : 'were'} not copied here.`

// ── a move on the HPC ───────────────────────────────────────────────────────

export const MOVE_TEXT = {
  cancel: 'Cancel',
  from: 'From',
  go: 'Move',
  how: 'Where the new place is on another disk, the HPC copies it, compares the sizes, and only then puts the old one in the trash of its folder. On the same disk it only gets its new place. Nothing passes through this computer.',
  nowhere: 'This project has no folder on the HPC outside scratch. Add one under “Where this project lives”, then move it there.',
  scripts: 'Scripts and jobs that name the old folder have to name the new one.',
  size: 'Size',
  sizeUnknown: 'Counted before it starts',
  starting: 'Starting…',
  title: (name: string) => `Move ${name} out of scratch?`,
  to: 'To'
} as const

const MOVE_PROBLEMS: Readonly<Record<MoveProblem, string>> = {
  changed: 'files in it changed meanwhile. A job may still write there.',
  cut_off: 'the HPC stopped it.',
  different: 'the copy was not the size of the original.',
  disk_full: 'there is not enough room in the project space.',
  exists: 'something with its name is there already.',
  failed: 'the HPC could not copy it.',
  missing: 'it is not there any more.',
  not_connected: 'the HPC is not connected.',
  not_yours: 'it belongs to another user.',
  refused: 'Athena may not move it there.'
}

export const moveProblemWords = (why: MoveProblem): string => `Not moved: ${MOVE_PROBLEMS[why]} It is where it was.`

/** Of the row at the place a move ended in. */
export function movedWords(move: ProjectMove, now: number): string {
  const when = `Moved here ${moment(Date.parse(move.at) / 1000, now)}.`

  return move.original === 'trash'
    ? `${when} The old one is in the trash of its folder.`
    : move.original === 'kept'
      ? `${when} The old one is still in ${shownName(move.from)}: Athena could not take it away.`
      : when
}

export const movingWords = (move: ProjectMove): string =>
  move.done !== null && move.size
    ? `${BRING_TEXT.moving} ${formatFileSize(Math.min(move.done, move.size))} of ${formatFileSize(move.size)}.`
    : BRING_TEXT.moving

// ── the rules ───────────────────────────────────────────────────────────────

export const RULES_TEXT = {
  allow: (service: string) => `Copy results here even though ${service} syncs the folder`,
  copy: 'Copy results here after a job',
  copyHint: 'What an approved plan names, once its job ended well. A chat in this project can read what is copied here.',
  edit: 'Edit',
  editAll: 'Edit the rules',
  fixed: 'These two stay: a file over 1 GB is never copied, and Copy here takes one file of up to 100 MB. Nothing is ever replaced.',
  limit: 'Up to this size each',
  main: 'Main copy of the code',
  notSaved: 'The rules could not be saved.',
  save: 'Save',
  title: 'Rules of this project',
  why: (service: string) => `${service} sends this folder to its servers, and results can hold data about patients.`
} as const

/** The rule on results, as it is now. */
export function resultsRuleWords({ rule, sync }: Extract<ResultsView, { status: 'ok' }>): string {
  if (rule.copy && sync && !rule.synced) {
    return `Results are not copied here by themselves. ${RULES_TEXT.why(sync)}`
  }

  return rule.copy
    ? `Results under ${rule.maxMb} MB are copied here so you can open them offline.`
    : 'Results are not copied here by themselves. Copy here brings one.'
}

export const placeAndPath = (place: Place, path: string): string => `${PLACE_WORDS[place]}, ${shownName(path)}`
