/**
 * Start a chat in a project with its first message (F37 slice 23), from a place that is not a chat.
 *
 * `startProjectChat(path, text)` opens a new chat in the project's folder, as "New chat" does, and sends the text in
 * it as the chat's own message box would. `useProjectChatStart` does the work: the app's wiring calls it once, as only
 * the wiring can open a chat and send.
 *
 * The answer is false when no chat was opened: the caller still has the words. Once the chat is open the answer is
 * true, and words that could not be sent are in the message box of that chat.
 */

import { randomUuid } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

import { isNewChatRoute } from '@/app/routes'
import type { SubmitTextOptions } from '@/app/session/hooks/use-prompt-actions/utils'
import {
  type ComposerAttachment,
  freshDraftScope,
  requestComposerDraftSync,
  stashSessionDraft,
  takeSessionDraft
} from '@/store/composer'
import { draftRetry, writeDraftRetry } from '@/store/composer-draft-retry'

import { folderGone } from './folder-gone'

interface ProjectChatStart {
  attachments: ComposerAttachment[]
  path: string
  /** What makes a send that is tried again the same message, not a second one. */
  submissionId: string
  text: string
}

interface Pending extends ProjectChatStart {
  done: (opened: boolean) => void
}

const $pending = atom<null | Pending>(null)

/** Open a chat in the project's folder and send `text` in it. See the top of the file for the answer. */
export async function startProjectChat(
  path: string,
  text: string,
  {
    attachments = [],
    submissionId = randomUuid()
  }: Partial<Pick<ProjectChatStart, 'attachments' | 'submissionId'>> = {}
): Promise<boolean> {
  if ($pending.get() || (await folderGone(path)) || $pending.get()) {
    return false
  }

  return new Promise(done => $pending.set({ attachments, done, path, submissionId, text }))
}

/** Put words that were not sent in the message box of the chat, after what the user typed there meanwhile. */
function giveBack(scope: string, { attachments, submissionId, text }: ProjectChatStart): void {
  requestComposerDraftSync('flush', 'main')

  const typed = takeSessionDraft(scope)
  const words = [typed.text, text].filter(part => part.trim()).join('\n\n')

  stashSessionDraft(scope, words, [...typed.attachments, ...attachments])

  if (words === text && typed.attachments.length === 0) {
    writeDraftRetry(scope, draftRetry(submissionId, text, attachments))
  }

  requestComposerDraftSync('reload', 'main')
}

interface Wiring {
  startSessionInWorkspace: (path: string) => void
  submitText: (text: string, options?: SubmitTextOptions) => Promise<unknown>
}

async function send(pending: Pending, submitText: Wiring['submitText']): Promise<void> {
  // The chat's message box, until the chat has an id.
  let scope = freshDraftScope()

  const sent = await Promise.resolve()
    .then(() =>
      submitText(pending.text, {
        attachments: pending.attachments,
        onComposerScopeAssigned: chat => {
          scope = chat
        },
        submission_id: pending.submissionId
      })
    )
    .catch(() => false)

  if (sent === false) {
    giveBack(scope, pending)
  }

  pending.done(true)
}

export function useProjectChatStart({ startSessionInWorkspace, submitText }: Wiring): void {
  const { pathname } = useLocation()
  const pending = useStore($pending)
  const asked = useRef<{ from: string; pending: Pending } | null>(null)

  // eslint-disable-next-line no-restricted-syntax -- what was asked for once, not a mirrored atom
  useEffect(() => {
    if (!pending) {
      return
    }

    if (asked.current?.pending !== pending) {
      asked.current = { from: pathname, pending }
      startSessionInWorkspace(pending.path)
    }

    // The app takes a send that began on another page for one the user walked away from: wait for the new chat's.
    if (isNewChatRoute(pathname)) {
      $pending.set(null)
      void send(pending, submitText)
    } else if (pathname !== asked.current.from) {
      $pending.set(null)
      pending.done(false)
    }
  }, [pathname, pending, startSessionInWorkspace, submitText])
}
