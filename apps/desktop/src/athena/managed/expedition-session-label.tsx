/**
 * The Expedition label of a chat (F28 slice 22, decision 12): a small label by the chat input that names the
 * environment and the project of a chat that has an accepted Expedition session.
 *
 * - It is a contribution to `composer.actions` (`installExpeditionSessionLabel`, from boot.ts), as the HPC session chip
 *   is (hpc-session-chip.tsx), there only while row F28 is on in the Athena build. It reads the chat's stored id from
 *   `useComposerSession()` and shows only when main lists that chat as having a session (`$expeditionChatSessions`,
 *   expedition-session.ts). In every other chat it renders nothing.
 * - It only names: "Expedition" and the project. No popover, no button and no action: the chip's popover and its acts
 *   are left for a later release (plan design F). A chat with an HPC session and an Expedition session shows both.
 * - With row F37c on (F37 slice 21) it is not drawn: the chat's menu names the project (chat-session-dialog.tsx).
 * - It goes when the session ends (the key removed, row F28 off, or a later slice's End), as main tells the windows.
 * - The project's name may be long: the label truncates, and a tip (`Tip`, never a native `title=`) gives it whole.
 */

import { useStore } from '@nanostores/react'

import { COMPOSER_AREAS } from '@/app/chat/composer/contrib'
import { useComposerSession } from '@/app/chat/composer/scope'
import { Tip } from '@/components/ui/tooltip'
import { registry } from '@/contrib/registry'

import { $expeditionOn } from './expedition'
import { $expeditionChatSessions, connectExpeditionChatSessions } from './expedition-session'
import { $jobCardsOn } from './job-cards-row'

/** The id of the label's contribution to `composer.actions`. */
export const EXPEDITION_SESSION_LABEL_ID = 'athena-expedition-session-label'

export const EXPEDITION_LABEL = {
  name: 'Expedition',
  tip: (project: string) => `This chat works on the workbench in the project ${project}.`
} as const

/** The label of the composer it is in. Nothing while the row is off, in a chat not stored yet, or one with no session. */
export function ExpeditionSessionLabel() {
  const menu = useStore($jobCardsOn)
  const on = useStore($expeditionOn) && !menu
  const sessions = useStore($expeditionChatSessions)
  const { storedSessionId } = useComposerSession()
  const session = on && storedSessionId ? sessions.find(entry => entry.chat === storedSessionId) : undefined

  if (!session) {
    return null
  }

  return (
    <Tip label={EXPEDITION_LABEL.tip(session.projectName)}>
      <span
        aria-label={`${EXPEDITION_LABEL.name}: ${session.projectName}`}
        className="inline-flex h-6 min-w-0 max-w-48 shrink items-center gap-1.5 rounded-md border border-(--ui-stroke-tertiary) px-2 text-small-print text-(--ui-text-secondary)"
        data-testid="athena-expedition-label"
        role="note"
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-(--status-success)" />
        <span aria-hidden className="shrink-0 font-medium text-foreground">
          {EXPEDITION_LABEL.name}
        </span>
        <span aria-hidden className="truncate">
          {session.projectName}
        </span>
      </span>
    </Tip>
  )
}

/**
 * Follow main's list of the chats that have a session, and put the label in the composer while row F28 is on; take it
 * out when the row goes off. Called once at boot. Returns the removal.
 */
export function installExpeditionSessionLabel(): () => void {
  let remove: (() => void) | null = null
  const disconnect = connectExpeditionChatSessions()

  const off = $expeditionOn.subscribe(on => {
    if (on && !remove) {
      remove = registry.register({
        area: COMPOSER_AREAS.actions,
        id: EXPEDITION_SESSION_LABEL_ID,
        render: () => <ExpeditionSessionLabel />,
        source: 'athena'
      })
    } else if (!on && remove) {
      remove()
      remove = null
    }
  })

  return () => {
    off()
    disconnect()
    remove?.()
    remove = null
  }
}
