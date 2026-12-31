/** F39 slice 15: what the page a project opens on once says. Pure. */

import type { ProjectLevel } from '../../../electron/athena/project-rule-types'

import type { BacklogPick } from './backlog-store'
import type { FirstDraft, StartContents } from './start-store'
import type { BacklogGroup } from './work-types'

export const START_TEXT = {
  brief: 'Brief',
  briefEdit: 'Edit all',
  briefEditLabel: 'Edit all of the brief',
  connectedAs: (user: string) => `Connected as ${user}`,
  correct: 'See each one and correct it',
  editFirst: 'Save or cancel the brief first.',
  empty: 'Start empty instead',
  filesRead: (count: number) => (count === 1 ? 'The file Athena read' : `The ${count} files Athena read`),
  from: 'From',
  fromChat: 'From the chat',
  fromFile: 'From the file',
  level: 'How far may Athena go alone?',
  /** In place of what a level means, where it cannot be chosen. */
  levelOff: {
    admin: 'Your administrator does not allow this level.',
    not_yet: 'Not yet: this version of Athena does not start jobs without asking.'
  },
  noFiles: 'No file in it can become a ticket.',
  noFolder: 'Athena finds tickets in a folder named “backlog”, and this project has none. You can add them on the Backlog tab.',
  notDone: (why: string) => `The project could not be opened: ${why}`,
  open: 'Looks right, open project',
  opening: 'Opening…',
  resume: 'Resume',
  taken: (count: number) => `${count} already ${count === 1 ? 'is a ticket' : 'are tickets'}.`,
  textStays: 'The text stays in these files. Status, order and links between tickets are saved in the project database.',
  tickets: 'Tickets found in your backlog files',
  title: (name: string) => `Is this ${name}?`,
  titleEmpty: (name: string) => `Set up ${name}`,
  tryAgain: 'Try again',
  where: 'Where work can run',
  yours: 'Yours: Athena does not change it'
} as const

/** What each level means, under its name. */
export const LEVEL_NOTES: Readonly<Record<ProjectLevel, string>> = {
  asks: 'Writes the plan and the job script. You press run.',
  small: 'Starts jobs of up to 2 hours without a GPU. Asks for the rest.',
  suggests: 'You move tickets and start every job.'
}

const number = (count: number): string => count.toLocaleString('en-US')

/** "4 chats", "3 of its 12 chats", "none of its 12 chats". */
function part(read: number, all: number, word: string, more = false): string {
  if (read >= all && !more) {
    return `${number(all)} ${word}${all === 1 ? '' : 's'}`
  }

  return `${read === 0 ? 'none' : number(read)} of its ${more ? 'more than ' : ''}${number(all)} ${word}${all === 1 ? '' : 's'}`
}

/** "Athena read this project (4 chats, 9 of its 63 files)". What there is none of is not named. */
export function readWords(draft: Pick<FirstDraft, 'chats' | 'files'>, all: StartContents): string {
  const parts = [
    ...(all.chats > 0 ? [part(draft.chats, all.chats, 'chat')] : []),
    ...(all.files > 0 ? [part(draft.files.length, all.files, 'file', all.more_files)] : [])
  ]

  return `Athena read this project (${parts.join(', ')})`
}

const EVERY_CHAT = 'Every later chat starts from here.'
const TYPE = `Click a line to write it yourself. ${EVERY_CHAT}`

const FAILED: Readonly<Record<string, string>> = {
  folder: 'Athena could not open the project’s folder.',
  model: 'Athena started to read this project, and the model did not answer.',
  places: 'Athena could not tell which files came from the HPC or Expedition, so it read none.',
  refused: 'The model refused what the project’s files say.'
}

/** How the brief came to be what the page shows; null before the first answer. */
export type BriefState = 'failed' | 'filled' | 'no_model' | 'nothing' | 'paused' | 'reading' | 'waiting' | null

const NO_MODEL = { off: 'no_model', on: 'failed', paused: 'paused', waiting: 'waiting' } as const

/** `lines`: how many the brief has now. */
export function briefState(draft: FirstDraft | null, lines: number): BriefState {
  return draft === null
    ? null
    : draft.state === 'reading'
      ? 'reading'
      : draft.state === 'done'
        ? lines > 0
          ? 'filled'
          : 'nothing'
        : NO_MODEL[draft.model]
}

/** The sentence under the title. `lines`: how many the brief has now. */
export function briefWords(draft: FirstDraft | null, lines: number, all: StartContents): string {
  switch (briefState(draft, lines)) {
    case 'failed':
      return `${FAILED[draft!.why] ?? 'Athena could not read this project.'} Try again, or go on: ${lines > 0 ? 'click any line to correct it' : 'click a line to write it yourself'}.`

    case 'filled':
      return `${readWords(draft!, all)} and filled this in. Click any line to correct it. ${EVERY_CHAT}`

    case 'no_model':
      return `Your administrator chose no model to read projects, so the brief is empty. ${TYPE}`

    case 'nothing':
      return `${readWords(draft!, all)} and found nothing to put here. ${TYPE}`

    case 'paused':
      return `Athena does not read this project, because its updates are paused. ${TYPE}`

    case 'reading':
      return 'Athena is reading this project, and fills this in as it goes. You can leave and come back.'

    case 'waiting':
      return `Athena fills this in once the HPC is connected. ${TYPE}`

    default:
      return ''
  }
}

const TO_BACKLOG: readonly BacklogGroup[] = ['ready', 'blocked', 'later']

/** What the import makes of the files: "8 go to the backlog. 2 are kept as decided against, …" */
export function ticketWords(rows: readonly Pick<BacklogPick, 'group'>[], left: number): string {
  const count = (groups: readonly BacklogGroup[]) => rows.filter(({ group }) => groups.includes(group)).length
  const say = (many: number, one: string, more: string) => (many === 0 ? [] : [`${number(many)} ${many === 1 ? one : more}`])

  return [
    ...say(count(TO_BACKLOG), 'goes to the backlog.', 'go to the backlog.'),
    ...say(
      count(['decided_against']),
      'is kept as decided against, so nobody suggests it again.',
      'are kept as decided against, so nobody suggests them again.'
    ),
    ...say(count(['done']), 'is done.', 'are done.'),
    ...say(left, 'stays a file only.', 'stay files only.')
  ].join(' ')
}
