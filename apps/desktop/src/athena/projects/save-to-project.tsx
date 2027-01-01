/**
 * "Save to project" under a message of a project's chat (F39 slice 16, from F38's slice 06): the user keeps what was said
 * as a line of the project's brief. Two clicks: the button, and Save. The line is what they marked in the message, or
 * its first sentence, and can be changed before it is saved. No model is asked.
 *
 * It needs the brief (row F37d) and row F39b. A message that Athena is still writing has no button.
 */

import { useAuiState, useMessageRuntime } from '@assistant-ui/react'
import { useStore } from '@nanostores/react'
import { type KeyboardEvent, useId, useRef, useState } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { messageContentText } from '@/components/assistant-ui/thread/content'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Textarea } from '@/components/ui/textarea'
import { Tip } from '@/components/ui/tooltip'
import { Bookmark } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { requestRoute } from '@/store/recovery-requests'

import { useChatProject } from '../folders/chat-project-item'
import { $overviewOn, addLine, type OverviewLine } from '../folders/overview'
import { OVERVIEW_TEXT } from '../folders/overview-text'
import { $managedFolders } from '../folders/store'

import { projectPagePath } from './address'
import { $suggestionsOn } from './gate'
import { firstSentence, isFull, LINE_CHARS, notSavedWords, SAVE_PARTS, SAVE_TEXT, type SavePart } from './save-words'

interface Message {
  role: 'assistant' | 'user'
  /** Null for a message that was written since the chat was opened: it is found by its words. */
  rowId: null | number
  text: string
}

const MESSAGE = '[data-slot="aui_assistant-message-root"], [data-slot="aui_user-message-root"]'
/** Enough words to tell a message from the others. */
const STARTS_CHARS = 200

/** What the user marked in the message the button is under; empty when that is elsewhere. */
function marked(button: Element): string {
  const selection = window.getSelection()
  const root = button.closest(MESSAGE)

  return selection && root && !selection.isCollapsed && root.contains(selection.anchorNode) && root.contains(selection.focusNode)
    ? selection.toString().replace(/\s+/g, ' ').trim()
    : ''
}

function SaveBox({
  chat,
  first,
  message,
  onClose,
  project
}: {
  chat: string
  /** The line to start with. */
  first: string
  message: Message
  onClose: () => void
  project: { id: string; label: string }
}) {
  const id = useId()
  const [part, setPart] = useState<SavePart>('decided')
  const [text, setText] = useState(first)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [saved, setSaved] = useState<null | Pick<OverviewLine, 'places'>>(null)
  const line = text.replace(/\s+/g, ' ').trim()
  const tooLong = line.length > LINE_CHARS

  const open = () => {
    onClose()
    requestRoute(projectPagePath(project.id))
  }

  const save = async () => {
    if (busy || !line || tooLong) {
      return
    }

    setBusy(true)
    setFailure(null)

    try {
      const overview = await addLine(project.id, {
        section: part,
        session_id: chat,
        text: line,
        ...(message.rowId === null
          ? { newest_role: message.role, starts: message.text.trim().slice(0, STARTS_CHARS) }
          : { row_id: message.rowId })
      })

      setSaved({ places: overview[part].at(-1)?.places ?? [] })
    } catch (error) {
      setFailure(error)
    }

    setBusy(false)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void save()
    }
  }

  return (
    <>
      {saved ? null : (
        <form
          className="grid gap-2.5"
          onSubmit={event => {
            event.preventDefault()
            void save()
          }}
        >
          <div aria-label={SAVE_TEXT.part} role="group">
            <SegmentedControl
              disabled={busy}
              onChange={next => {
                setPart(next)
                setFailure(null)
              }}
              options={SAVE_PARTS.map(one => ({ id: one, label: OVERVIEW_TEXT.label[one] }))}
              value={part}
            />
          </div>
          <Textarea
            aria-describedby={`${id}-hint`}
            aria-invalid={tooLong}
            aria-label={SAVE_TEXT.text}
            autoFocus
            className="field-sizing-content max-h-48 min-h-9 resize-none"
            disabled={busy}
            onChange={event => {
              setText(event.target.value)
              setFailure(null)
            }}
            onKeyDown={onKeyDown}
            rows={2}
            spellCheck
            value={text}
          />
          <p
            className={cn('text-label', tooLong ? 'text-(--status-danger)' : 'text-(--ui-text-tertiary)')}
            id={`${id}-hint`}
          >
            {tooLong ? SAVE_TEXT.tooLong(line.length) : SAVE_TEXT.hint}
          </p>
          {failure ? (
            <p className="text-label break-words text-(--status-danger)" role="alert">
              {notSavedWords(failure, part)}
            </p>
          ) : null}
          <div className="flex gap-1.5">
            <Button disabled={busy || !line || tooLong} size="sm" type="submit">
              {busy ? SAVE_TEXT.saving : SAVE_TEXT.save}
            </Button>
            {isFull(failure) ? (
              <Button onClick={open} size="sm" type="button" variant="ghost">
                {SAVE_TEXT.openPage}
              </Button>
            ) : null}
          </div>
        </form>
      )}
      {/* Always there, so that what appears in it is read aloud. */}
      <div className="flex flex-wrap items-center gap-x-1.5 empty:hidden">
        <p className={saved ? 'min-w-0 text-body break-words text-foreground' : 'sr-only'} role="status">
          {saved ? SAVE_TEXT.saved(project.label) : null}
        </p>
        {saved ? (
          <>
            <span aria-hidden className="text-(--ui-text-tertiary)">
              ·
            </span>
            <Button
              aria-label={SAVE_TEXT.openOf(project.label)}
              autoFocus
              className="-mx-2 text-body font-normal text-primary hover:text-primary"
              onClick={open}
              size="xs"
              type="button"
              variant="ghost"
            >
              {SAVE_TEXT.open}
            </Button>
            {saved.places.length > 0 ? (
              <p className="basis-full pt-1 text-label text-(--ui-text-tertiary)">{OVERVIEW_TEXT.placeHint(saved.places)}</p>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  )
}

/** Under an answer it shows with the row of actions it is beside; the row of the user's own message has it in it. */
const SHOWN: Readonly<Record<Message['role'], string>> = {
  assistant: 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100',
  user: ''
}

/** The button of a message, in the row of its other actions. */
function SaveButton({
  chat,
  project,
  role
}: {
  chat: string
  project: { id: string; label: string }
  role: Message['role']
}) {
  const runtime = useMessageRuntime()
  const [message, setMessage] = useState<(Message & { first: string }) | null>(null)
  /** What was marked when the button was pressed: the click may take the mark away. */
  const mark = useRef('')

  const open = (button: Element) => {
    const { content, metadata } = runtime.getState()
    const text = messageContentText(content)
    const { rowId } = (metadata?.custom ?? {}) as { rowId?: number }

    setMessage({ first: mark.current || marked(button) || firstSentence(text), role, rowId: rowId ?? null, text })
    mark.current = ''
  }

  return (
    <Popover onOpenChange={next => !next && setMessage(null)} open={message !== null}>
      <Tip label={SAVE_TEXT.action}>
        <PopoverTrigger asChild>
          <Button
            aria-label={SAVE_TEXT.action}
            className={cn('pointer-events-auto', SHOWN[role])}
            data-slot="athena-save-to-project"
            onClick={event => {
              event.preventDefault()
              event.stopPropagation()
              message ? setMessage(null) : open(event.currentTarget)
            }}
            onPointerDown={event => {
              // The bubble under it opens its editor on a press.
              event.stopPropagation()
              mark.current = marked(event.currentTarget)
            }}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <Bookmark className="size-3.5" />
          </Button>
        </PopoverTrigger>
      </Tip>
      {message ? (
        <PopoverContent align="end" aria-label={SAVE_TEXT.action} className="w-90 max-w-[calc(100vw-1rem)] p-3">
          <SaveBox chat={chat} first={message.first} message={message} onClose={() => setMessage(null)} project={project} />
        </PopoverContent>
      ) : null}
    </Popover>
  )
}

function InProject({ role }: { role: Message['role'] }) {
  const chat = useStore(useSessionView().$storedId)
  const project = useChatProject(chat)
  const managed = useStore($managedFolders)

  const written = useAuiState(
    ({ message }) => message.status?.type !== 'running' && messageContentText(message.content).trim() !== ''
  )

  return chat && project && managed.has(project.id) && written ? (
    <SaveButton chat={chat} project={project} role={role} />
  ) : null
}

export function SaveToProject({ role }: { role: Message['role'] }) {
  const on = useStore($suggestionsOn)
  const brief = useStore($overviewOn)

  return on && brief ? <InProject role={role} /> : null
}
