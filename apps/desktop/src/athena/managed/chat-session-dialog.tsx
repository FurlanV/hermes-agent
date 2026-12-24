/**
 * A chat's HPC session and Expedition session, opened from the chat's menu (F37 slice 21, row F37c,
 * chat-session-items.tsx).
 *
 * With the row on, the chip and the label by the message box are not drawn. The HPC dialog has everything the chip's
 * popover has (it is the same component): the session's values, the running command with Stop, the chat's jobs, Edit
 * session, End session, Pause or Resume agent and Open HPC. The Expedition dialog names the project, as the label
 * does, with End session and Open Expedition, which are on the Expedition page too.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

import { $chatSessionDialog, CHAT_SESSION } from './chat-session-items'
import { openExpeditionPage } from './expedition-page'
import { $expeditionChatSessions } from './expedition-session'
import { EXPEDITION_LABEL } from './expedition-session-label'
import { endExpeditionChatOrSay, EXPEDITION_SESSIONS } from './expedition-sessions-section'
import { $hpcConnection } from './hpc-connection'
import { ChipPopover, HPC_CHIP, hpcChipState, HpcSessionEndConfirm } from './hpc-session-chip'
import { useHpcChatSession } from './hpc-view'

const close = () => $chatSessionDialog.set(null)

function HpcSession({ chat }: { chat: string }) {
  const connection = useStore($hpcConnection)
  const session = useHpcChatSession(chat)
  const [ending, setEnding] = useState(false)

  // Ended from elsewhere: there is nothing left to show.
  useEffect(() => {
    if (!session && !ending) {
      close()
    }
  }, [ending, session])

  return (
    <>
      {session && !ending ? (
        <Dialog onOpenChange={open => !open && close()} open>
          <DialogContent className="max-w-md" data-testid="athena-chat-hpc-session">
            <DialogHeader>
              <DialogTitle>{CHAT_SESSION.hpcTitle}</DialogTitle>
              <DialogDescription className="sr-only">{HPC_CHIP.title}</DialogDescription>
            </DialogHeader>
            <ChipPopover
              chat={chat}
              close={close}
              connection={connection}
              onEnd={() => setEnding(true)}
              session={session}
              state={hpcChipState(session, connection)}
            />
          </DialogContent>
        </Dialog>
      ) : null}
      <HpcSessionEndConfirm chat={chat} onClose={close} open={ending} session={session} />
    </>
  )
}

function ExpeditionSession({ chat }: { chat: string }) {
  const session = useStore($expeditionChatSessions).find(entry => entry.chat === chat)
  const [ending, setEnding] = useState(false)

  useEffect(() => {
    if (!session && !ending) {
      close()
    }
  }, [ending, session])

  return (
    <>
      {session && !ending ? (
        <Dialog onOpenChange={open => !open && close()} open>
          <DialogContent className="max-w-md" data-testid="athena-chat-expedition-session">
            <DialogHeader>
              <DialogTitle>{CHAT_SESSION.expeditionTitle}</DialogTitle>
              <DialogDescription>{EXPEDITION_LABEL.tip(session.projectName)}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap justify-end gap-1.5">
              <Button onClick={() => setEnding(true)} size="sm" variant="outline">
                {EXPEDITION_SESSIONS.endConfirm}
              </Button>
              <Button
                onClick={() => {
                  close()
                  openExpeditionPage()
                }}
                size="sm"
                variant="outline"
              >
                {CHAT_SESSION.openExpedition}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      <ConfirmDialog
        busyLabel={EXPEDITION_SESSIONS.ending}
        cancelLabel={EXPEDITION_SESSIONS.endKeep}
        confirmLabel={EXPEDITION_SESSIONS.endConfirm}
        description={EXPEDITION_SESSIONS.endDescription}
        destructive
        doneLabel={EXPEDITION_SESSIONS.endDone}
        onClose={close}
        onConfirm={() => endExpeditionChatOrSay(chat)}
        open={ending}
        title={EXPEDITION_SESSIONS.endTitle}
      />
    </>
  )
}

/** The dialog the menu's items open, one for the window (wiring.tsx): the menu itself is gone by then. */
export function AthenaChatSessionDialog() {
  const asked = useStore($chatSessionDialog)

  if (!asked) {
    return null
  }

  return asked.where === 'hpc' ? (
    <HpcSession chat={asked.chat} key={asked.chat} />
  ) : (
    <ExpeditionSession chat={asked.chat} key={asked.chat} />
  )
}
