/** Test fixture for F39 slice 16: the open chat of a project, with the real thread around its messages. */

import type { ThreadMessage } from '@assistant-ui/react'
import { MemoryRouter } from 'react-router'

import { createdAt, ThreadRuntime } from '@/components/assistant-ui/test-utils'
import { Thread } from '@/components/assistant-ui/thread'
import { $projects, $projectTree } from '@/store/projects'
import { $selectedStoredSessionId, $sessions } from '@/store/session'
import { makeSessionInfo } from '@/test/session-info'

export const CHAT = 's1'

/** The chat `s1` is open, in the project. The answer puts all of it back. */
export function openProjectChat(): () => void {
  const path = $projects.get()[0]!.primary_path!

  $sessions.set([
    makeSessionInfo({ cwd: path, id: CHAT, message_count: 2, title: 'Where the table comes from' }),
    makeSessionInfo({ cwd: '/Users/someone', id: 'free', message_count: 2, title: 'Free' })
  ])
  $projectTree.set([
    { ...$projectTree.get()[0]!, sessionCount: 1, sessionIds: [CHAT] },
    { id: '__no_project__', isNoProject: true, label: 'Home', path: null, repos: [], sessionCount: 1, sessionIds: ['free'] }
  ])
  $selectedStoredSessionId.set(CHAT)

  return () => {
    $sessions.set([])
    $projectTree.set([])
    $selectedStoredSessionId.set(null)
  }
}

interface Said {
  parts?: unknown[]
  role: 'assistant' | 'user'
  /** Null: written since the chat was opened. */
  row?: null | number
  running?: boolean
  text?: string
}

let count = 0

export function said({ parts = [], role, row = null, running = false, text = '' }: Said): ThreadMessage {
  return {
    attachments: [],
    content: [...parts, ...(text ? [{ text, type: 'text' }] : [])],
    createdAt,
    id: `${role}-${++count}`,
    metadata: {
      custom: row === null ? {} : { rowId: row },
      steps: [],
      unstable_annotations: [],
      unstable_data: [],
      unstable_state: null
    },
    role,
    ...(role === 'assistant' ? { status: running ? { type: 'running' } : { reason: 'stop', type: 'complete' } } : {})
  } as unknown as ThreadMessage
}

export const Chat = ({ messages }: { messages: ThreadMessage[] }) => (
  <MemoryRouter>
    <ThreadRuntime messages={messages}>
      <Thread />
    </ThreadRuntime>
  </MemoryRouter>
)
