/**
 * Which chat a dialog of the agent's is for, and the project it is in (F39 slice 05): the agent can name another chat than
 * its own, so the user sees which one it named. Main looked both up (electron/athena/project-rules.ts `shown`). Each name
 * is in a row of its own, never in a sentence: whoever wrote the name could write the rest of the sentence too. Nothing
 * with row F39 off.
 */

import type { ChatShown } from '../../../electron/athena/project-rule-types'

export const DIALOG_CHAT = {
  chat: 'Asked in the chat',
  project: 'In your project',
  unknown: 'Athena does not know the chat that asks for this. Decline it if you do not expect it.',
  unnamed: 'Asked in a chat that has no name yet.'
} as const

/** A name somebody gave, beside what it is. */
export const NameRow = ({ label, name }: { label: string; name: string }) => (
  <span className="flex gap-x-2">
    <span className="shrink-0 text-(--ui-text-tertiary)">{label}</span>
    <span className="min-w-0 break-words">{name}</span>
  </span>
)

export function DialogChat({ request: { chat, chatProject } }: { request: ChatShown }) {
  return chat ? (
    <span className="mt-1 block text-foreground" data-testid="athena-dialog-chat">
      {!chat.known ? DIALOG_CHAT.unknown : chat.title ? <NameRow label={DIALOG_CHAT.chat} name={chat.title} /> : DIALOG_CHAT.unnamed}
      {chat.known && chatProject ? <NameRow label={DIALOG_CHAT.project} name={chatProject} /> : null}
    </span>
  ) : null
}
