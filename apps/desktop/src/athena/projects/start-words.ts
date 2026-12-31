/** F39 slice 15: what the page a project opens on once says. Pure. */

import type { ProjectLevel } from '../../../electron/athena/project-rule-types'

import type { BacklogPick } from './backlog-store'
import type { FileDraft, FirstDraft, StartContents } from './start-store'
import type { BacklogGroup } from './work-types'

/** For a model this role does not have any more. */
export const SOME_MODEL = 'a model your administrator chose'

const number = (count: number): string => count.toLocaleString('en-US')

export const START_TEXT = {
  brief: 'Brief',
  briefEdit: 'Edit all',
  briefEditLabel: 'Edit all of the brief',
  connectedAs: (user: string) => `Connected as ${user}`,
  correct: 'See each one and correct it',
  editFirst: 'Save or cancel the brief first.',
  empty: 'Start empty instead',
  filesOffer: (count: number, model: string) =>
    `Athena can also read ${count === 1 ? 'a README or markdown file' : `${number(count)} README and markdown files`} of this project. ${count === 1 ? 'Its' : 'Their'} text is then sent to ${model}. Nothing of a file is sent before you press the button. A file can hold data about a patient, so look at the list first.`,
  filesRead: (count: number, model: string) =>
    `${count === 1 ? 'The file' : `The ${number(count)} files`} Athena read, sent to ${model}`,
  filesSee: (count: number) => (count === 1 ? 'See the file' : `See the ${number(count)} files`),
  filesSend: (count: number, model: string) =>
    `Send the text of ${count === 1 ? '1 file' : `${number(count)} files`} to ${model}`,
  filesSending: (count: number, model: string) =>
    `Athena sent the text of ${count === 1 ? '1 file' : `${number(count)} files`} to ${model}, and waits for the answer.`,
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
  model: 'Athena started to read this project, and the model did not answer.'
}

const FILES_FAILED: Readonly<Record<string, string>> = {
  changed: 'The files or the model are not those you agreed to any more, so nothing was sent.',
  folder: 'Athena could not open the project’s folder, so no file was sent.',
  model: 'The model got the text of the files, or part of it, and gave no answer Athena can use.',
  places: 'Athena could not tell which files came from the HPC or Expedition, so it sent none.',
  refused: 'The model got the text of the files and refused to answer.'
}

export const filesFailed = ({ why }: Pick<FileDraft, 'why'>): string =>
  FILES_FAILED[why] ?? 'Athena could not read the files.'

/** A model by its id, in words. */
type Named = (id: string) => string

const inWords = (ids: Iterable<string>, named: Named): string => [...new Set([...ids].map(named))].join(' and to ')

function sentTo({ chats, file_draft, files, models = [] }: FirstDraft, named: Named): string {
  const ids = new Set([...(chats > 0 ? models : []), ...(files.length > 0 && file_draft?.model ? [file_draft.model] : [])])

  return ids.size > 0 ? ` The text was sent to ${inWords(ids, named)}.` : ''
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

/** The sentence under the title. `lines`: how many the brief has now. `named`: a model by its id, in words. */
export function briefWords(draft: FirstDraft | null, lines: number, all: StartContents, named: Named): string {
  switch (briefState(draft, lines)) {
    case 'failed':
      return `${FAILED[draft!.why] ?? 'Athena could not read this project.'} Try again, or go on: ${lines > 0 ? 'click any line to correct it' : 'click a line to write it yourself'}.`

    case 'filled':
      return `${readWords(draft!, all)} and filled this in.${sentTo(draft!, named)} Click any line to correct it. ${EVERY_CHAT}`

    case 'no_model':
      return `Your administrator chose no model to read projects, so the brief is empty. ${TYPE}`

    case 'nothing':
      return draft!.chats + draft!.files.length > 0
        ? `${readWords(draft!, all)} and found nothing to put here.${sentTo(draft!, named)} ${TYPE}`
        : `Athena read nothing of this project so far. ${TYPE}`

    case 'paused':
      return `Athena does not read this project, because its updates are paused. ${TYPE}`

    case 'reading':
      return `Athena sends text of the newest chats of this project to ${draft!.models?.length ? inWords(draft!.models, named) : SOME_MODEL}, and fills this in as it goes. You can leave and come back.`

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
