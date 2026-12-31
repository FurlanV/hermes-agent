/** F39 slice 16: what "Save to project" under a message says. Pure. */

import { type OverviewPart, OverviewRefusal } from '../folders/overview'
import { OVERVIEW_TEXT } from '../folders/overview-text'

export type SavePart = Exclude<OverviewPart, 'question'>

/** Decided first: it is what a chat settles. */
export const SAVE_PARTS: readonly SavePart[] = ['decided', 'now', 'open']

export const LINE_CHARS = 500

export const SAVE_TEXT = {
  action: 'Save to project',
  hint: 'It is a line of the project’s brief, and yours: Athena never changes it.',
  open: 'Open',
  openOf: (project: string) => `Open the project ${project}`,
  openPage: 'Open the brief',
  part: 'Under',
  save: 'Save',
  saved: (project: string) => `Saved to ${project}`,
  saving: 'Saving…',
  text: 'Line',
  tooLong: (chars: number) => `${chars.toLocaleString('en-US')} of ${LINE_CHARS} characters: make it shorter.`
} as const

/** The project's page can settle it. */
export const isFull = (error: unknown): boolean => error instanceof OverviewRefusal && error.reason === 'overview_too_many'

/** Why nothing was saved, in the gateway's words where it has some. */
export function notSavedWords(error: unknown, part: SavePart): string {
  if (isFull(error)) {
    return `Not saved. ${OVERVIEW_TEXT.label[part]} has 10 lines, which is the most it can have. Take one out first.`
  }

  const why = error instanceof Error ? error.message : String(error)

  return error instanceof OverviewRefusal ? `Not saved. ${why}` : `${OVERVIEW_TEXT.failed}: ${why}`
}

/** Marks at the start of a line of Markdown, and what stands around words in it. */
const MARKS = /^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+|\*\*|__|`/gm
const LINKS = /!?\[([^\]]*)\]\([^)]*\)/g

const SENTENCE_END = /[.!?](?=\s|$)|\n/

/** The first sentence of a message, as a line has it: without Markdown, and no longer than a line may be. */
export function firstSentence(message: string): string {
  const text = message.replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(LINKS, '$1').replace(MARKS, '').trim()
  const end = SENTENCE_END.exec(text)
  const sentence = (end ? text.slice(0, end.index + (end[0] === '\n' ? 0 : 1)) : text).replace(/\s+/g, ' ').trim()

  return sentence.length > LINE_CHARS ? `${sentence.slice(0, LINE_CHARS - 1).trimEnd()}…` : sentence
}
