/** The ways between a ticket and the chat it is settled in (F39 slice 16), where the ticket is shown. Row F39b. */

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'

import { openSource } from '../folders/open-source'

import { TALK_TEXT } from './decision-words'
import { $suggestionsOn } from './gate'
import { talkThrough } from './talk'
import type { WorkItem } from './work-types'

const LINK = 'max-w-full min-w-0 text-label font-normal text-primary hover:text-primary'

/** "Talk it through", beside the answers to a question. Whether a ticket moves is no question a chat settles. */
export function TalkThrough({ item }: { item: WorkItem }) {
  return useStore($suggestionsOn) && item.ask?.kind === 'decide' ? (
    <Button
      aria-label={TALK_TEXT.startOf(item.title)}
      className={LINK}
      onClick={() => void talkThrough(item)}
      size="sm"
      type="button"
      variant="ghost"
    >
      {TALK_TEXT.start}
    </Button>
  ) : null
}

/** The chat a question was decided in, at the message. */
export function DecidedIn({ item: { decision } }: { item: WorkItem }) {
  const on = useStore($suggestionsOn)

  if (!on || !decision || decision.undone) {
    return null
  }

  const name = decision.chat?.trim() || TALK_TEXT.noName

  return (
    <div className="-ml-2 flex min-w-0">
      <Button
        aria-label={TALK_TEXT.openAt(name)}
        className={LINK}
        onClick={() => void openSource(decision.session_id, decision.message)}
        size="xs"
        type="button"
        variant="ghost"
      >
        <span className="truncate">{TALK_TEXT.inChat(name)}</span>
      </Button>
    </div>
  )
}
