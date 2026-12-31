/**
 * What a session dialog says of the project its chat is in (F39 slice 05), on the HPC and on Expedition. Main worked the
 * project out (electron/athena/project-chats.ts), and Accept ties the session to it: moved to another project, the chat
 * needs a new one. Nothing in a chat of no project.
 */

import type { ChatProjectShown } from '../../../electron/athena/project-rule-types'

export const SESSION_PROJECT = {
  before: (name: string) => `The chat was in “${name}” when you accepted its last session.`,
  folder: 'The working directory comes from its folders.',
  is: (name: string) => `This chat is in your Athena project “${name}”. What you accept is for that project.`,
  unknown: 'Athena could not find out which project this chat is in, so it asks before each job.'
} as const

export function SessionProjectNote({ request, testId }: { request: ChatProjectShown; testId: string }) {
  const { project, projectBefore, projectFolder, projectUnknown } = request

  const words = [
    project ? SESSION_PROJECT.is(project) : projectUnknown ? SESSION_PROJECT.unknown : '',
    project && projectFolder ? SESSION_PROJECT.folder : '',
    projectBefore ? SESSION_PROJECT.before(projectBefore) : ''
  ].filter(Boolean)

  return words.length > 0 ? (
    <span className="mt-1 block text-foreground" data-testid={testId}>
      {words.join(' ')}
    </span>
  ) : null
}
