/**
 * F37 slice 28: in the question before a chat is deleted, a checkbox that also removes what Athena wrote from that chat
 * in a project's overview. Upstream's questions mount it and otherwise stay as they are.
 *
 * The question opens at once: the checkbox comes when the backend says there are such lines, and not at all when there
 * are none, when the call fails or with row F37d off. It is never ticked from the start.
 */

import { useStore } from '@nanostores/react'
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import type { ConfirmDialog } from '@/components/ui/confirm-dialog'

import { $overviewOn, forgetChatLines, type OverviewChat } from './overview'
import { OVERVIEW_TEXT } from './overview-text'

interface Choice {
  /** The checkbox, for inside the question. */
  children: ReactNode
  /** Before the chat is deleted. Null when the user did not ask for it, so that a delete goes as it always did. */
  forget: () => null | Promise<void>
}

async function removeLines(chat: OverviewChat): Promise<void> {
  try {
    await forgetChatLines(chat, true)
  } catch (error) {
    // With the chat gone, nobody could ask for it again.
    throw new Error(OVERVIEW_TEXT.notForgotten, { cause: error })
  }
}

/** The choice for a question that a function asks (`confirm`). */
export function forgetChat(chat: OverviewChat): Choice {
  let ticked = false

  return {
    children: <ForgetChoice chat={chat} onTick={value => void (ticked = value)} />,
    forget: () => (ticked ? removeLines(chat) : null)
  }
}

/** The choice for a question that a component shows: what its `ConfirmDialog` gets. `chat`: null while none is asked. */
export function useForgetChat(
  chat: null | OverviewChat,
  onDelete: () => void
): Pick<ComponentProps<typeof ConfirmDialog>, 'children' | 'onConfirm'> {
  const ticked = useRef(false)

  return {
    children: chat && <ForgetChoice chat={chat} key={chat.id} onTick={value => void (ticked.current = value)} />,
    onConfirm: () => (chat && ticked.current ? removeLines(chat).then(onDelete) : onDelete())
  }
}

function ForgetChoice({ chat: { id, profile }, onTick }: { chat: OverviewChat; onTick: (ticked: boolean) => void }) {
  const on = useStore($overviewOn)
  const [lines, setLines] = useState(0)
  const [ticked, setTicked] = useState(false)
  const shown = on && lines > 0

  useEffect(() => {
    let asked = true

    if (on) {
      forgetChatLines({ id, profile }, false).then(
        count => asked && setLines(count),
        () => undefined
      )
    }

    return () => {
      asked = false
    }
  }, [id, on, profile])

  // What is on the screen is what counts: a question that is opened again starts unticked.
  useEffect(() => onTick(shown && ticked), [onTick, shown, ticked])

  if (!shown) {
    return null
  }

  const text = OVERVIEW_TEXT.forget(lines)

  return (
    // The question takes Space for its answer, wherever the focus is. Here it is for the checkbox.
    <label
      className="flex items-start gap-2 text-body text-foreground"
      data-testid="athena-overview-forget"
      onKeyDown={event => event.key === ' ' && event.stopPropagation()}
    >
      <Checkbox
        aria-label={text}
        checked={ticked}
        className="mt-0.5"
        onCheckedChange={value => setTicked(value === true)}
      />
      <span>{text}</span>
    </label>
  )
}
