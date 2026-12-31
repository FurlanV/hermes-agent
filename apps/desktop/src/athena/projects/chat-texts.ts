/**
 * What the window writes into the message box of a chat about a ticket or a slice of its plan (F39). All of these texts
 * are made here, by one rule, and the calls that open a chat (talk.ts, slice-chats.ts) take no other (`ChatText`).
 *
 * The rule is the plugin's (athena, access.py): words of a ticket or a plan with a label, their titles too, go only to a
 * chat that main marked for the same places, because only such a chat stays on the models that are allowed there. A new
 * chat has no mark and is on the user's usual model. So with a label the text names no title. The plugin gives the chat
 * its ticket or its slice, once it may have it.
 */

import type { Plan, PlanSlice } from './plan-store'
import type { WorkItem } from './work-types'

declare const made: unique symbol

/** A text of this file. */
export type ChatText = string & { readonly [made]: true }

const text = (words: string): ChatText => words as ChatText

/** `words` of a ticket, or of its plan, unless one of the two has a label or has none that is known. */
const unlabelled = (words: null | string, { places }: Pick<WorkItem, 'places'>, plan?: Pick<Plan, 'places'>): null | string =>
  places?.length === 0 && (!plan || plan.places.length === 0) ? words : null

const NEW_SCRIPT = 'as a new file beside the old one, and offer it on the ticket. What to change: '

export const doSlice = (item: WorkItem, plan: Plan, { position, title }: PlanSlice): ChatText => {
  const said = unlabelled(title, item, plan)

  return text(said === null ? `Do slice ${position} of the plan.` : `Do slice ${position} of the plan: ${said}`)
}

export const editSliceText = (item: WorkItem, plan: Plan, { position, title }: PlanSlice): ChatText => {
  const said = unlabelled(title, item, plan)

  return text(`Write a changed job script for slice ${position} of the plan, ${said === null ? '' : `${said}, `}${NEW_SCRIPT}`)
}

/** For a ticket whose job stopped. */
export const editScriptText = (item: WorkItem): ChatText => {
  const [title, what] = [unlabelled(item.title, item), unlabelled(item.happened?.words ?? null, item)]

  return text(
    `The job of ${title === null ? 'this ticket' : `the ticket “${title}”`} stopped${what ? `: ${what}` : ''}. Write a changed job script ${NEW_SCRIPT}`
  )
}
