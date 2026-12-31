/**
 * Which chat a dialog of the agent's is for, and the project it is in (F39 slice 05): the agent can name another chat than
 * its own, so the user sees which one it named. Main looked both up (electron/athena/project-rules.ts `shown`). Nothing
 * with row F39 off.
 */

import type { ChatShown } from '../../../electron/athena/project-rule-types'

export const DIALOG_CHAT = {
  asked: (title: null | string) => (title ? `Asked in the chat “${title}”` : 'Asked in a chat that has no name yet'),
  project: (name: string) => `, which is in your project “${name}”.`,
  unknown: 'Athena does not know the chat that asks for this. Decline it if you do not expect it.'
} as const

export const dialogChatWords = ({ chat, chatProject }: ChatShown): null | string =>
  chat
    ? chat.known
      ? `${DIALOG_CHAT.asked(chat.title)}${chatProject ? DIALOG_CHAT.project(chatProject) : '.'}`
      : DIALOG_CHAT.unknown
    : null

export function DialogChat({ request }: { request: ChatShown }) {
  const words = dialogChatWords(request)

  return words ? (
    <span className="mt-1 block text-foreground" data-testid="athena-dialog-chat">
      {words}
    </span>
  ) : null
}
