/** F39 slice 16: what a decision made in a chat says, on its card, above the chat and where it starts. Pure. */

import { named } from './backlog-words'
import { asSaid, names } from './day-words'
import type { WorkDecision, WorkItem } from './work-types'

export const TALK_TEXT = {
  failed: 'Athena could not connect this chat with its ticket. Choose “Talk it through” again.',
  inChat: (name: string) => `Decided in ${name}`,
  noName: 'a chat without a name',
  openAt: (name: string) => `Open ${name} where you said it`,
  openTicket: 'Open the ticket',
  showOnBoard: 'Show it on the board',
  start: 'Talk it through',
  startOf: (title: string) => `Talk it through: ${title}`,
  /** Under the chat's name. The ticket is named when the chat has another name. */
  working: (ticket: null | string) => (ticket ? `Working on the ticket “${ticket}”.` : 'Working on a ticket.')
} as const

export const DECISION_TEXT = {
  asks: (label: string) => `Is this decided: ${asSaid(label)}?`,
  asksWhy: 'Athena took this from what you wrote. Nothing is saved until you press “Save as decided”. If it is wrong, leave it and write on.',
  brief: 'Open the brief',
  gone: 'The ticket of this decision is not there any more.',
  open: 'The question is open again.',
  other: (label: null | string) => (label ? `The ticket now says: ${label}.` : 'The ticket has moved on since.'),
  otherTitle: 'This decision does not count any more',
  reopened: 'Decision reopened',
  save: 'Save as decided',
  saved: (label: string) => `Decision saved: ${asSaid(label)}`,
  saving: 'Saving…'
} as const

const NUMBERS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

const sentence = (parts: readonly string[]): string => {
  const words = parts.length > 2 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts.join(' and ')

  return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`
}

/** "The ticket is done, the brief is updated, and the first and the second are unblocked." */
export function savedWords({ brief, unblocked }: WorkDecision): string {
  const all = sentence([
    'the ticket is done',
    ...(brief === 'added' || brief === 'there' ? ['the brief is updated'] : []),
    ...(unblocked.length > 0
      ? [`${names(unblocked.map(named))} ${unblocked.length === 1 ? 'is' : 'are'} unblocked`]
      : [])
  ])

  return brief === 'full' ? `${all} The brief was not changed: its part Decided has no room for another line.` : all
}

/** "The ticket is back in Needs you, and the two tickets behind it wait again." */
export function reopenedWords({ unblocked }: WorkDecision, { status }: Pick<WorkItem, 'status'>): string {
  const count = unblocked.length
  const back = status === 'needs_you' ? 'The ticket is back in Needs you' : 'The ticket is open again'

  return count === 0
    ? `${back}.`
    : count === 1
      ? `${back}, and the ticket behind it waits again.`
      : `${back}, and the ${NUMBERS[count - 2] ?? count.toLocaleString('en-US')} tickets behind it wait again.`
}
