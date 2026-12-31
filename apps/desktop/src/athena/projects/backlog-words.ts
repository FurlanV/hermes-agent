/** F39 slice 07: what the Backlog tab, its review and a ticket's text say. Pure. */

import type { BacklogFile, FileSays } from './backlog-store'
import { WorkRefusal } from './store'
import { TICKET_TEXT } from './words'
import type { BacklogGroup, WorkItem } from './work-types'

/** In the order they are shown. */
export const BACKLOG_GROUPS: readonly BacklogGroup[] = ['ready', 'blocked', 'later', 'decided_against', 'done']

export const GROUP_NAMES: Readonly<Record<BacklogGroup, string>> = {
  blocked: 'Blocked',
  decided_against: 'Decided against',
  done: 'Done',
  later: 'Later',
  ready: 'Ready to start'
}

export const GROUP_NOTES: Readonly<Partial<Record<BacklogGroup, string>>> = {
  blocked: 'Move up by themselves once unblocked',
  decided_against: 'Athena won’t suggest these again'
}

const files = (count: number): string => `${count.toLocaleString('en-US')} file${count === 1 ? '' : 's'}`
const tickets = (count: number): string => `${count.toLocaleString('en-US')} ticket${count === 1 ? '' : 's'}`

export const BACKLOG_TEXT = {
  add: 'Add a ticket',
  empty: 'No tickets yet',
  emptyHint: (folder: string) =>
    `Put notes about what there is to do in a folder named “${folder}” in this project, one file for each, and Athena offers to bring them in. Or add a ticket yourself.`,
  failed: (message: string) => `The backlog could not be read: ${message}`,
  fileNews: 'The file says something new',
  imported: (made: number) => (made > 0 ? `${tickets(made)} made. Your files are as they were.` : 'No ticket was made.'),
  inWork: 'In work',
  left: (path: string, why: string) => `${path} was left: ${LEFT[why] ?? 'it could not be read.'}`,
  look: 'Look at them',
  noDate: 'No date',
  noneReady: 'Nothing is ready to start.',
  notRead: (count: number) => (count === 1 ? 'One file was not read' : `${files(count)} were not read`),
  notTickets: (count: number, folder: string) =>
    count === 1 ? `One file in ${folder}/ is not a ticket yet` : `${files(count)} in ${folder}/ are not tickets yet`,
  off: 'Tickets are not available: the part of Athena that keeps them did not start. Quit Athena and open it again.',
  tryAgain: 'Try again'
} as const

export const REVIEW_TEXT = {
  all: 'All files',
  cancel: 'Not now',
  group: (title: string) => `Group of ${title}`,
  hint: 'See where each would go and why. Correct what is wrong, take the tick from what you do not want, then import. Athena reads these files and never changes them.',
  import: (count: number) => (count > 0 ? `Import ${tickets(count)}` : 'Import'),
  importing: 'Importing…',
  more: (most: number) => `There are more files than Athena reads: these are the first ${most.toLocaleString('en-US')}.`,
  title: (count: number, folder: string) => `Athena found ${files(count)} in ${folder}/`,
  waitsFor: 'What does it wait for?',
  waitsForHint: 'Such as access to the records.',
  youChose: 'You chose this'
} as const

/** Why a file was left at the import. */
const LEFT: Readonly<Record<string, string>> = {
  changed: 'it changed while you looked. Look at it again.',
  gone: 'it is not there any more.',
  there: 'it is a ticket already.'
}

const NOT_READ: Readonly<Record<string, string>> = {
  gone: 'Not there any more',
  link: 'A link: Athena follows none out of the project',
  no_plan: 'A folder without a plan.md or README.md in it',
  not_markdown: 'Not a Markdown file',
  not_text: 'Not text',
  too_large: 'Larger than 1 MB',
  unreadable: 'Cannot be opened'
}

/** Why a file of the folder is not a row. */
export const notReadWords = (why: string): string => NOT_READ[why] ?? NOT_READ.unreadable!

const PLACES: Readonly<Partial<Record<BacklogFile['where'], string>>> = {
  name: 'Its file name says',
  readme: 'The README says',
  status: 'It says',
  title: 'Its title says'
}

/** Why a file is in its group, with the words that decided. */
export function guessWords({ sentence, where, words }: BacklogFile): string {
  switch (where) {
    case 'nothing':
      return 'It says nothing about its state'

    case 'unread':
      return `No rule reads this: “${sentence}”`

    case 'waits':
      return `Waits for ${sentence}`

    default:
      return `${PLACES[where]} “${sentence || words}”`
  }
}

/** "P3 The dashboard" */
export const named = ({ ref, title }: { ref: null | string; title: string }): string => (ref ? `${ref} ${title}` : title)

const MOST_NAMED = 3

/** "Waits for the first, the second and 2 more" */
export function waitsForWords({ waits_for }: Pick<WorkItem, 'waits_for'>): string {
  const names = waits_for.map(({ text }) => text)
  const shown = names.length > MOST_NAMED ? [...names.slice(0, MOST_NAMED - 1), `${names.length - MOST_NAMED + 1} more`] : names

  return `Waits for ${shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]}`
}

const day = (seconds: number): string =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** The line under a ticket's title in its group; null when there is nothing to say. */
export function groupLine(item: WorkItem): null | string {
  switch (item.group) {
    case 'blocked':
      return waitsForWords(item)

    case 'decided_against':
      return item.reason

    case 'later':
      return item.due_at ? day(item.due_at) : BACKLOG_TEXT.noDate

    case 'ready':
      return item.unblocked ? unblockedWords(item.unblocked.why) : null

    default:
      return null
  }
}

export const unblockedWords = (why: string): string => `Unblocked: ${why}`

export const FILE_TEXT = {
  keep: 'Keep the ticket as it is',
  take: 'Take it over',
  title: BACKLOG_TEXT.fileNews
} as const

/** One thing a file says anew. */
export function saysWords({ now, sentence, what }: FileSays): string {
  switch (what) {
    case 'checks':
      return `One more line for “Done when”: ${now}`

    case 'cleared':
      return `It does not wait for ${now} any more`

    case 'file':
      return `The file is now ${now}`

    case 'group':
      return `${GROUP_NAMES[now as BacklogGroup]}${sentence ? `: “${sentence}”` : ''}`

    case 'title':
      return `The title is now “${now}”`

    case 'waits_for':
      return `It waits for ${now}`
  }
}

/** The state of a ticket's file, where it cannot be read. */
export const fileStateWords = (state: string): null | string =>
  state === 'same' || state === 'new' ? null : `${notReadWords(state)}. The ticket stays as it is.`

export const CONNECTED_TEXT = {
  addWait: 'Add what it waits for',
  addWaitTitle: 'What does this ticket wait for?',
  clear: 'Not in the way any more',
  clearOf: (name: string) => `Not in the way any more: ${name}`,
  file: 'File',
  from: 'Came from',
  fromChat: 'The chat of its job',
  fromFiles: 'Your backlog files',
  fromUser: 'You added it',
  title: 'Connected to',
  unblocks: 'Unblocks',
  waitsFor: 'Waits for'
} as const

export const DECIDE_TEXT = {
  decide: 'Decide',
  decided: 'Decided',
  deciding: 'Saving…',
  hint: 'What you choose is kept on this ticket, and the ticket is done.',
  legend: 'Your answers',
  title: 'Your decision'
} as const

export const FORM_TEXT = {
  add: 'Add ticket',
  addTitle: 'Add a ticket',
  answers: 'Answers to choose from',
  answersHint: 'One on each line, two or more.',
  answersProblem: 'Write two different answers or more, one on each line.',
  cancel: 'Cancel',
  checks: TICKET_TEXT.doneWhen,
  checksHint: 'One on each line. You tick them on the ticket.',
  due: 'Due on',
  dueHint: 'Such as 2027-03-31. A ticket that is due soon comes first.',
  dueProblem: 'Write the date as year-month-day, such as 2027-03-31.',
  editTitle: 'Edit ticket',
  goal: TICKET_TEXT.goal,
  goalHint: 'Empty: what the file says.',
  kind: 'What it is',
  later: 'For later',
  minutes: 'About how many minutes it takes you',
  minutesHint: 'It decides what fits the time you have.',
  minutesProblem: (most: number) => `Write a whole number of minutes, from 1 to ${most.toLocaleString('en-US')}.`,
  none: 'Nothing',
  question: 'Question',
  questionProblem: 'Write the question.',
  save: 'Save',
  onlyMe: 'Only I can do this',
  onlyMeHint: 'It is then in your list on the Overview.',
  something: 'Something else…',
  task: 'Title',
  titleProblem: 'Give it a title.',
  waitsFor: CONNECTED_TEXT.waitsFor,
  waitsForOutside: 'What it waits for',
  waitsForProblem: 'Write what it waits for.'
} as const

export const KINDS = [
  { id: 'task', label: 'Something to do' },
  { id: 'question', label: 'A question to decide' }
] as const

export const MOVE_TEXT = {
  actions: 'More for this ticket',
  against: 'Decide against it…',
  againstConfirm: 'Decide against it',
  againstReason: 'Why',
  againstReasonHint: 'It is shown with the ticket, for when it comes up again.',
  againstReasonProblem: 'Say why, in a few words.',
  againstTitle: (title: string) => `Decide against “${title}”?`,
  board: 'Add to board',
  done: 'Mark as done',
  edit: 'Edit…',
  later: 'Move to Later',
  open: 'Open it again',
  ready: 'Move to Ready to start',
  toDo: 'Move to To do'
} as const

/** Why a change did not happen, in the plugin's words where it has some. */
export const refusalWords = (error: unknown): string =>
  error instanceof WorkRefusal
    ? error.code === 'stale'
      ? 'This ticket changed meanwhile. It is up to date now: look again.'
      : error.message
    : TICKET_TEXT.failed(error instanceof Error ? error.message : String(error))
