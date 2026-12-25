/**
 * F18, project folders: the instructions field on the folder page (slice 11).
 *
 * The user writes what every new chat in the folder should follow. Saving stores the text in the project store and
 * the backend writes it into the folder's context file; empty text removes it. A chat that is already open keeps what
 * it started with. Text that hermes would refuse in a context file (it then drops the whole file, the file list too)
 * is not saved, and the line to change is shown here instead. Nothing while Athena's folders are off.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

import { useAthenaFolders } from './gate'
import {
  $folderInstructions,
  InstructionsRefusal,
  loadFolderInstructions,
  MAX_INSTRUCTIONS_CHARS,
  saveFolderInstructions
} from './instructions'

export const INSTRUCTIONS_TEXT = {
  add: 'Add',
  addLabel: 'Add instructions',
  blocked: (line: string) =>
    line
      ? `Not saved. The agent would get no project information at all with this line, so change it: "${line}"`
      : 'Not saved. The agent would get no project information at all with these instructions. Change their wording.',
  cancel: 'Cancel',
  edit: 'Edit',
  editLabel: 'Edit instructions',
  failed: 'The instructions could not be saved',
  hint: 'Every new chat in this project follows these. Chats that are already open keep what they started with.',
  label: 'Instructions',
  none: 'No instructions yet',
  noneHint:
    'What Athena should always do in this project, such as the reference genome to use. Every new chat follows it.',
  placeholder: 'For example: answer in French, and give page numbers for every quote.',
  save: 'Save',
  saved: 'Saved. New chats in this project will follow them.',
  storedRefused:
    'The agent does not get these instructions: this version of Athena refuses some of their wording. Change and save them again.',
  tooLong: `Not saved. Instructions can be up to ${MAX_INSTRUCTIONS_CHARS} characters.`
} as const

function refusalText(error: unknown): string {
  if (error instanceof InstructionsRefusal) {
    return error.reason === 'instructions_too_long' ? INSTRUCTIONS_TEXT.tooLong : INSTRUCTIONS_TEXT.blocked(error.line)
  }

  return `${INSTRUCTIONS_TEXT.failed}: ${error instanceof Error ? error.message : String(error)}`
}

/** The field with Save. `onDone`: it is there only while the user edits; it is called after a save and by Cancel. */
export function FolderInstructions({ onDone, projectId }: { onDone?: (saved: boolean) => void; projectId: string }) {
  const on = useAthenaFolders()
  const stored = useStore($folderInstructions)[projectId]
  const [text, setText] = useState<null | string>(null)
  const [status, setStatus] = useState<{ kind: 'error' | 'saved'; message: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (on && projectId) {
      setText(null)
      setStatus(null)
      void loadFolderInstructions(projectId).catch(() => undefined)
    }
  }, [on, projectId])

  if (!on) {
    return null
  }

  const value = text ?? stored?.instructions ?? ''
  const changed = stored ? value.trim() !== stored.instructions : value.trim() !== ''

  const save = async () => {
    setBusy(true)

    try {
      const view = await saveFolderInstructions(projectId, value)

      setText(view.instructions)
      setStatus({ kind: 'saved', message: INSTRUCTIONS_TEXT.saved })
      onDone?.(true)
    } catch (error) {
      setStatus({ kind: 'error', message: refusalText(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="grid gap-2" data-testid="athena-folder-instructions">
      <label className="text-section text-foreground" htmlFor={`athena-instructions-${projectId}`}>
        {INSTRUCTIONS_TEXT.label}
      </label>
      <p className="text-label text-(--ui-text-tertiary)">{INSTRUCTIONS_TEXT.hint}</p>
      <Textarea
        // Edit was clicked for the field.
        autoFocus={onDone !== undefined}
        className="min-h-28"
        disabled={!stored}
        id={`athena-instructions-${projectId}`}
        maxLength={MAX_INSTRUCTIONS_CHARS}
        onChange={event => {
          setText(event.target.value)
          setStatus(null)
        }}
        placeholder={INSTRUCTIONS_TEXT.placeholder}
        spellCheck
        value={value}
      />
      {stored && stored.refused.length > 0 && text === null ? (
        <p className="text-label text-(--ui-text-secondary)" role="alert">
          {INSTRUCTIONS_TEXT.storedRefused}
        </p>
      ) : null}
      {status ? (
        <p
          className="text-label text-(--ui-text-secondary)"
          data-testid="athena-folder-instructions-status"
          role={status.kind === 'error' ? 'alert' : 'status'}
        >
          {status.message}
        </p>
      ) : null}
      <div className={onDone && 'flex gap-1.5'}>
        <Button disabled={busy || !changed || !stored} onClick={() => void save()} size="sm" variant="outline">
          {INSTRUCTIONS_TEXT.save}
        </Button>
        {onDone ? (
          <Button onClick={() => onDone(false)} size="sm" variant="ghost">
            {INSTRUCTIONS_TEXT.cancel}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
