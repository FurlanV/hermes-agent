/** The words of a project's overview (F37 slice 28). */

import type { OverviewUpdate } from './overview'

const chats = (count: number) => `${count} ${count === 1 ? 'chat' : 'chats'}`

export const OVERVIEW_TEXT = {
  accept: 'Accept',
  acceptLabel: (line: string) => `Accept what Athena suggests for “${line}”`,
  buildAsk: (count: number) =>
    `Athena reads ${count === 1 ? 'the 1 earlier chat' : `the ${count} earlier chats`} of this project and writes what it learns in the overview. The lines you wrote stay as they are.`,
  buildTitle: 'Build the overview from earlier chats?',
  buildYes: 'Build it',
  cancel: 'Cancel',
  changed: 'changed',
  deletedChat: 'a deleted chat',
  dismiss: 'Dismiss',
  dismissLabel: (line: string) => `Dismiss what Athena suggests for “${line}”`,
  edit: 'Edit',
  editLabel: 'Edit the overview',
  empty: {
    decided: 'What is settled, so that no chat asks again',
    now: 'Where the work stands',
    open: 'What still needs an answer',
    question: 'What you want to find out'
  },
  /** In the question before a chat is deleted. The number stays with its word. */
  forget: (lines: number) =>
    `Also remove what Athena wrote from it in the project’s overview (${lines}\u00a0${lines === 1 ? 'line' : 'lines'})`,
  failed: 'The overview could not be saved',
  hideChanges: 'Hide what changed',
  hint: 'One point on each line. A chat that is open reads the change with your next message.',
  keeps: 'Athena keeps this up to date',
  label: { decided: 'Decided', now: 'Now', open: 'Open', question: 'Question' },
  leftOut: (count: number) =>
    `${chats(count)} used the HPC or Expedition, and no model chosen for overviews may read ${count === 1 ? 'it' : 'them'}.`,
  menuBuild: 'Build the overview from earlier chats…',
  menuPause: 'Pause overview updates',
  menuResume: 'Resume overview updates',
  moreSources: (count: number) => `+${count} ${count === 1 ? 'source' : 'sources'}`,
  note: 'Every chat in this project reads it',
  notDone: 'That did not work',
  notForgotten:
    'The chat was not deleted, because the lines in the overview could not be removed. Try again, or clear the checkbox.',
  notLast: 'Not undone: Athena has changed the overview again. Look at it, then undo.',
  openChat: (title: string) => `Open the chat ${title}`,
  openPage: (name: string) => `Open ${name} in the browser`,
  paused: 'Updates are paused',
  place: { expedition: 'Expedition', hpc: 'HPC' },
  placeHint: (places: readonly ('expedition' | 'hpc')[]) =>
    `Only chats that used ${places.map(place => (place === 'hpc' ? 'the HPC' : 'Expedition')).join(' and ')} are told this line.`,
  refused: {
    overview_too_long: (part: string) => `Not saved. A line in ${part} is over 500 characters: make it shorter.`,
    overview_too_many: (part: string) => `Not saved. ${part} has more than 10 lines: this is a summary.`
  } as Record<string, (part: string) => string>,
  /** What is asked for a line that Athena would take away: a question is answered, anything else is old. */
  remove: {
    decided: 'Athena thinks this is out of date. Remove it?',
    now: 'Athena thinks this is out of date. Remove it?',
    open: 'Athena thinks this is answered. Remove it?',
    question: 'Athena thinks this is answered. Remove it?'
  },
  removed: 'Removed',
  resume: 'Resume',
  save: 'Save',
  showChanges: 'Show what changed',
  showFile: (name: string) => `Show ${name} in its folder`,
  suggests: 'Athena suggests:',
  title: 'Overview',
  undo: 'Undo',
  undoLabel: 'Undo Athena’s last update',
  untitled: 'a chat',
  waiting: 'Athena updates it when the HPC is connected',
  working: 'Athena is reading the project’s chats…',
  write: (part: string) => `Write ${part}`,
  you: 'you',
  yours: 'A line you write or change is yours: Athena never changes it.'
} as const

const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

/** "today", "yesterday", "on Dec 18", or with its year when that is another one. */
export function dayWords(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000)
  // Rounded: a day the clocks change on is not 24 hours long.
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000)

  if (days <= 0) {
    return 'today'
  }

  if (days === 1) {
    return 'yesterday'
  }

  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric'

  return `on ${date.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year })}`
}

/** "Athena updated it today, 2 changes". */
export function updatedWords({ at, changes }: Pick<OverviewUpdate, 'at' | 'changes'>, now?: Date): string {
  return `Athena updated it ${dayWords(at, now)}, ${changes} ${changes === 1 ? 'change' : 'changes'}`
}
