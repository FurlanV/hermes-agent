/**
 * What a session dialog says of the project its chat is in (F39 slice 05), on the HPC and on Expedition. Main worked the
 * project out (electron/athena/project-chats.ts), and Accept ties the session to it: moved to another project, the chat
 * needs a new one. A project's name is in a row of its own, never in a sentence (dialog-chat.tsx). Nothing in a chat of no
 * project.
 */

import type { ChatProjectShown } from '../../../electron/athena/project-rule-types'

import { NameRow } from './dialog-chat'

export const SESSION_PROJECT = {
  accept: 'What you accept is for that project.',
  before: 'At its last session it was in',
  folder: 'The working directory comes from its folders.',
  is: 'This chat is in your project',
  more: 'Athena may do more here than it may there. Accept only if you moved the chat yourself.',
  unknown: 'Athena could not find out which project this chat is in, so the strictest level of your projects counts.'
} as const

export function SessionProjectNote({ request, testId }: { request: ChatProjectShown; testId: string }) {
  const { project, projectBefore, projectFolder, projectMore, projectUnknown } = request

  const words = [
    project ? SESSION_PROJECT.accept : projectUnknown ? SESSION_PROJECT.unknown : '',
    project && projectFolder ? SESSION_PROJECT.folder : '',
    projectMore ? SESSION_PROJECT.more : ''
  ].filter(Boolean)

  return project || projectBefore || words.length > 0 ? (
    <span className="mt-1 block text-foreground" data-testid={testId}>
      {project ? <NameRow label={SESSION_PROJECT.is} name={project} /> : null}
      {projectBefore ? <NameRow label={SESSION_PROJECT.before} name={projectBefore} /> : null}
      {words.join(' ')}
    </span>
  ) : null
}
