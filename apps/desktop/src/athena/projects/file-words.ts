/** F39 slice 12: what the window says of a project's files. Words only: nothing here asks or decides. */

import { formatFileSize } from '../folders/file-details'

import type { FileAt, FileGroup, FilePlace, FileRow, GitBeside, GitCopy } from './file-store'
import { PLACE_WORDS } from './location-words'
import type { Place } from './locations'

const many = (count: number, one: string, more = `${one}s`): string => `${count.toLocaleString()} ${count === 1 ? one : more}`

export const FILE_TEXT = {
  cancel: 'Cancel',
  close: 'Close',
  columns: { name: 'Name', place: 'Lives on', size: 'Size', use: 'How Athena works with it' },
  empty: 'No files yet',
  emptyHint: 'Drop files here, or add a folder of this computer, the HPC or Expedition.',
  failed: (why: string) => `The files could not be read: ${why}`,
  filter: 'Show files from',
  find: 'Find',
  gitSetUp: 'Set up git',
  inside: (name: string) => `Files in ${name}`,
  left: (count: number) => `${count.toLocaleString()} more are not shown. Type more of the name in Find.`,
  looking: 'Looking for files…',
  neededBy: (titles: readonly string[]) => `Needed by ${titles.join(', ')}`,
  nothingFound: (words: string) => `Nothing here has “${words}” in its name.`,
  nothingHere: (place: Place) => `Nothing from ${place === 'laptop' ? 'this computer' : PLACE_WORDS[place]} is listed.`,
  open: 'Open',
  openFile: (name: string) => `Open ${name}`,
  optionsOf: (name: string) => `Options for ${name}`,
  places: 'Where this project lives',
  refresh: 'Refresh',
  remove: 'Remove from project',
  reveal: 'Show where it is',
  rules: 'Rules',
  showAll: (count: number) => `Show all ${count.toLocaleString()}`,
  tryAgain: 'Try again'
} as const

export const GROUP_WORDS: Readonly<Record<FileGroup, string>> = {
  code: 'Code',
  data: 'Data',
  documents: 'Documents and results'
}

export const FILTERS: readonly { id: 'all' | Place; label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'laptop', label: PLACE_WORDS.laptop },
  { id: 'hpc', label: PLACE_WORDS.hpc },
  { id: 'expedition', label: PLACE_WORDS.expedition }
]

/** Characters that are not seen, or that turn the text around them: a name must not look like another one. */
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g

export const shownName = (name: string): string => name.replace(UNSEEN, '\ufffd')

export const rowName = (row: FileRow): string =>
  row.kind === 'loose' ? `Other files in ${shownName(row.name)}` : shownName(row.name)

/** "today 14:10", "Monday 14:10", and with the date once a week has passed. */
export function moment(seconds: number, now: number): string {
  const at = new Date(seconds * 1000)
  const today = new Date(now * 1000)
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', hour12: false, minute: '2-digit' })

  if (at.toDateString() === today.toDateString()) {
    return `today ${time}`
  }

  return now - seconds < 6 * 86_400
    ? `${at.toLocaleDateString('en', { weekday: 'long' })} ${time}`
    : `${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })} ${time}`
}

export const asOf = (seconds: number, now: number): string => `As of ${moment(seconds, now)}`

const ORDER: readonly Place[] = ['hpc', 'laptop', 'expedition']

const joined = (words: readonly string[]): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`

/** "HPC and this computer", "HPC, scratch". */
export function livesOn(row: FileRow): string {
  const places = ORDER.filter(place => row.at.some(at => at.place === place))
  const scratch = row.at.some(at => at.scratch)

  return joined(
    places.map((place, n) => {
      const word = n > 0 && place === 'laptop' ? 'this computer' : PLACE_WORDS[place]

      return place === 'hpc' && scratch ? `${word}, scratch` : word
    })
  )
}

/** The size when it is known, else how many files. A file that may hold a secret has none. */
export function sizeWords(row: FileRow): string {
  if (row.secret) {
    return ''
  }

  if (row.size !== null && row.what !== 'tickets') {
    return formatFileSize(row.size)
  }

  if (row.count === null || (row.count === 0 && row.more)) {
    return ''
  }

  return row.count === 0 ? 'Empty' : row.more ? `More than ${many(row.count, 'file')}` : many(row.count, 'file')
}

// ── how Athena works with it ──────────────────────────────────────────────────

const COPY_WORDS: Readonly<Record<Place, string>> = {
  expedition: 'The copy on Expedition',
  hpc: 'The copy on the HPC',
  laptop: 'The copy on this computer'
}

/** What one copy is called, by its folder when another one is in the same place. */
function copyName(at: FileAt, all: readonly FileAt[]): string {
  return all.filter(other => other.place === at.place).length > 1 ? `The copy in ${shownName(at.path)}` : COPY_WORDS[at.place]
}

const commits = (count: number): string => many(count, 'commit')

/** Where a copy stands, told from the one on this computer when it is one of the two. */
export function besideWords(row: FileRow, beside: GitBeside): string {
  const main = row.at.find(at => at.is_main)
  const copy = row.at.find(at => at.location_id === beside.location_id)

  if (!main || !copy || beside.state === 'unknown') {
    return 'Athena cannot tell which copy is newer.'
  }

  if (beside.state === 'same') {
    return row.at.length > 2 ? `${copyName(copy, row.at)} matches the main one.` : 'Both copies match.'
  }

  const turned = main.place === 'laptop' && copy.place !== 'laptop'
  const [ahead, behind] = turned ? [beside.behind, beside.ahead] : [beside.ahead, beside.behind]
  const name = copyName(turned ? main : copy, row.at)

  if (beside.state === 'branches') {
    const [mine, other] = turned ? [beside.main_branch, beside.branch] : [beside.branch, beside.main_branch]

    return `${name} is on branch ${shownName(mine)}, the other one on ${shownName(other)}.`
  }

  if (ahead === null || behind === null) {
    return 'Each copy has commits the other does not.'
  }

  return ahead > 0 && behind > 0
    ? `${name} is ${commits(ahead)} ahead and ${commits(behind)} behind.`
    : `${name} is ${ahead > 0 ? `${commits(ahead)} ahead` : `${commits(behind)} behind`}.`
}

/** "This computer: branch main, last commit Monday 14:10, 3 files changed since". */
export function copyWords(row: FileRow, copy: GitCopy, now: number): string {
  const at = row.at.find(({ location_id }) => location_id === copy.location_id)

  const said = [
    copy.head === '' ? 'no commit yet' : copy.branch ? `branch ${shownName(copy.branch)}` : 'on no branch',
    copy.committed_at === null ? null : `last commit ${moment(copy.committed_at, now)}`,
    copy.changed ? `${many(copy.changed, 'file')} changed since` : null
  ].filter(Boolean)

  return `${at ? PLACE_WORDS[at.place] : ''}: ${said.join(', ')}`
}

function codeWords(row: FileRow): string {
  if (row.git) {
    const { compared, remote } = row.git

    return compared.length > 0
      ? `Same git repository. ${compared.map(beside => besideWords(row, beside)).join(' ')}`
      : remote
        ? 'Git repository.'
        : 'Git repository without a remote, so Athena cannot find its other copies.'
  }

  const main = row.at.find(at => at.is_main)

  return row.at.length > 1 && main
    ? `Not in git. ${copyName(main, row.at)} is the main one. The other is a copy, read only.`
    : 'Not in git.'
}

const THERE: Readonly<Record<Place, string>> = {
  expedition: 'Stays there. Athena reads it on Expedition.',
  hpc: 'Stays there. Athena works with it on the HPC.',
  laptop: 'Athena can read it here.'
}

/** What needs the user's eye is `warn`. */
export function workWords(row: FileRow): { text: string; warn: boolean } {
  const plain = (text: string) => ({ text, warn: false })

  if (row.at.some(at => at.scratch)) {
    return row.needed_by.length > 0
      ? { text: `Scratch may be cleared, and ${row.needed_by.length === 1 ? 'a ticket needs' : 'tickets need'} this.`, warn: true }
      : plain('Scratch may be cleared.')
  }

  if (row.secret) {
    return plain('May hold passwords or keys. Athena does not open it.')
  }

  if (row.whole_place) {
    return plain(codeWords(row))
  }

  if (row.what) {
    return plain(row.what === 'tickets' ? 'Ticket and plan text.' : 'Job scripts.')
  }

  if (row.kind === 'link') {
    return plain('A link. Athena lists it and does not follow it.')
  }

  if (row.kind === 'repository') {
    return plain('Another git repository in this project’s folder.')
  }

  return plain(row.at.length > 1 ? 'The same in both places.' : THERE[row.at[0]!.place])
}

// ── what is said of a place above the list ────────────────────────────────────

const TROUBLES: Readonly<Record<string, string>> = {
  missing: 'was not found',
  not_connected: 'did not answer',
  refused: 'is one Athena may not read',
  signed_out: 'needs you to sign in',
  timed_out: 'took too long to answer',
  unreadable: 'may not be opened with your account',
  unresolvable: 'leads nowhere: a link in it is broken',
  unsupported: 'could not be listed: the login node has no perl'
}

const folderIn = ({ label, name, place }: FilePlace): string =>
  `${label ?? shownName(name)} ${place === 'laptop' ? 'on this computer' : `on ${place === 'hpc' ? 'the HPC' : 'Expedition'}`}`

/** What the user must know of a place's list: that it is an old one, or not all. `reached`: whether it can be asked. */
export function placeNotice(place: FilePlace, reached: boolean, now: number): null | string {
  const old = place.listed_at === null ? 'It has not been listed yet.' : `Its files are shown as of ${moment(place.listed_at, now)}.`

  if (!reached) {
    return `${PLACE_WORDS[place.place]} is not connected. ${old}`
  }

  if (place.trouble) {
    return `${folderIn(place)} ${TROUBLES[place.trouble] ?? 'could not be listed'}. ${old}`
  }

  if (place.more) {
    return `${folderIn(place)} ${place.more === 'names' ? 'has more files than Athena lists' : 'took too long to read whole'}. This is the first part: ${many(place.names, 'name')}.`
  }

  return null
}

/** The rules that hold for every project. `main`: where the main copy is, of code that is in two places. */
export const ruleWords = (main: null | Place): readonly string[] => [
  `Code moves through git only.${main ? ` The ${main === 'laptop' ? 'copy on this computer' : `${PLACE_WORDS[main]} copy`} is the main one.` : ''}`,
  'Files over 1 GB stay where they are. Athena sends the work to them.'
]

/** What "Set up git" explains. Athena does none of it by itself. */
export const GIT_STEPS = {
  close: 'Close',
  intro: 'With git, Athena can tell which copy is newer, and code moves without one copy writing over the other. Nothing happens until you, or a chat you ask, do these steps.',
  steps: (folder: string, copies: boolean): readonly string[] => [
    `Look through ${folder} for data about people, passwords and keys. Name them in a file called .gitignore, so that git leaves them out.`,
    'There, run git init, then git add and git commit.',
    'Make an empty repository on your lab’s git server, add its address with git remote add origin, and run git push.',
    ...(copies
      ? ['In the other place, keep the old copy under another name and run git clone with the same address.']
      : []),
    'Come back here and choose Refresh.'
  ],
  title: 'Set up git'
} as const
