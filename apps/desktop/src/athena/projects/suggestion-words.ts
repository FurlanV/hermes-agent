/** F39 slice 08: what the suggestions say, on the Backlog tab, beside a chat and on a ticket. Pure. */

import type { WorkItem, WorkQuote } from './work-types'

const chats = (count: number): string => `${count.toLocaleString('en-US')} chat${count === 1 ? '' : 's'}`

export const SUGGESTION_TEXT = {
  allSorted: 'All sorted.',
  beside: 'Picked up from this chat',
  chats: 'Chats in this project',
  drop: 'Drop',
  gone: 'The chat was deleted, and your words with it.',
  hint: 'Press K to keep, D to drop. Suggestions you ignore for 14 days are dropped, and you can still find them in the chat they came from.',
  keep: 'Keep',
  later: 'No need to answer now. They wait in the backlog when you leave.',
  merge: 'Merge into it',
  none: 'Nothing yet. What you leave for later in this chat shows here.',
  noName: 'Chat without a name',
  openAt: (chat: string) => `Open ${chat} where you said it`,
  open: 'Open suggestions',
  showAll: (count: number) => `Show all ${count > 0 ? `${chats(count)}` : 'chats'}`,
  sort: (count: number) => (count === 1 ? 'Sort one suggested task' : `Sort ${count.toLocaleString('en-US')} suggested tasks`),
  title: 'Suggested by Athena',
  youSaid: 'You said'
} as const

export const saidWords = ({ quote }: WorkQuote): string => `You said: “${quote}”`

export const overlapWords = (title: string): string => `Overlaps with ${title}.`

export const chatName = ({ chat }: WorkQuote): string => chat?.trim() || SUGGESTION_TEXT.noName

/** "5 to sort, from 2 chats" */
export function toSortWords(waiting: readonly WorkItem[]): string {
  const from = new Set(waiting.flatMap(({ quotes }) => quotes.flatMap(({ session_id }) => session_id ?? [])))

  return waiting.length === 0
    ? ''
    : `${waiting.length.toLocaleString('en-US')} to sort${from.size > 0 ? `, from ${chats(from.size)}` : ''}`
}

/** What became of a suggestion the user answered. */
export const answeredWords = ({ merged_into, status }: WorkItem): string =>
  status === 'dropped' ? 'Dropped' : status === 'merged' ? `Merged into ${merged_into?.title ?? 'another ticket'}` : 'In the backlog'
