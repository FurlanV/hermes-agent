/**
 * F18, project folders: the create dialog of the Athena build (slice 05). With the Athena look on it is
 * `NewProjectDialog` (F37 slice 32), which also has a field for the project's folder. With the look off it asks only
 * for a name; the backend makes the project's folder under "Where project folders are kept". "Use an existing folder"
 * is the second option and opens upstream's project dialog, which picks a folder on disk as today.
 *
 * `ProjectDialog` (upstream's `project-dialog.tsx`) renders this instead of its own dialog while
 * `useAthenaFolderCreate()` is true: row F18 on in the Athena build, a create dialog open, and the user has not
 * chosen an existing folder for it.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { isSubmitEnter } from '@/lib/ime'
import { notifyError } from '@/store/notifications'
import { $projectDialog, clearNewProjectDropPlacement, closeProjectDialog } from '@/store/projects'

import { useAthenaLook } from '../look/look'

import { NewProjectDialog } from './folder-new-dialog'
import { useAthenaFolders } from './gate'
import { $existingFolderChoice, chooseExistingFolder, createFolder } from './store'

export const FOLDER_TEXT = {
  cancel: 'Cancel',
  create: 'Create',
  createFailed: 'Could not make the project',
  description: 'Type a name. Athena makes a folder for the project’s files.',
  existing: 'Use an existing folder',
  namePlaceholder: 'Project name',
  title: 'New project'
} as const

/** Whether the open project dialog is Athena's name-only create dialog. */
export function useAthenaFolderCreate(): boolean {
  const on = useAthenaFolders()
  const state = useStore($projectDialog)
  const existing = useStore($existingFolderChoice)

  return on && state?.mode === 'create' && existing !== state
}

export function FolderCreateDialog() {
  return useAthenaLook() ? <NewProjectDialog /> : <NameOnlyDialog />
}

function NameOnlyDialog() {
  const state = useStore($projectDialog)
  const open = state !== null
  const [name, setName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setName(state?.name ?? '')
      setSubmitting(false)
      window.setTimeout(() => nameRef.current?.select(), 0)
    } else {
      clearNewProjectDropPlacement()
    }
  }, [open, state?.name])

  const close = () => closeProjectDialog()

  const submit = async () => {
    const trimmed = name.trim()

    if (!trimmed || submitting) {
      return
    }

    setSubmitting(true)

    try {
      await createFolder(trimmed)
      clearNewProjectDropPlacement()
      closeProjectDialog()
    } catch (err) {
      notifyError(err, FOLDER_TEXT.createFailed)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog onOpenChange={next => !next && close()} open={open}>
      <DialogContent className="max-w-md" onInteractOutside={event => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{FOLDER_TEXT.title}</DialogTitle>
          <DialogDescription>{FOLDER_TEXT.description}</DialogDescription>
        </DialogHeader>

        <Input
          autoFocus
          disabled={submitting}
          onChange={event => setName(event.target.value)}
          onKeyDown={event => {
            if (isSubmitEnter(event)) {
              event.preventDefault()
              void submit()
            } else if (event.key === 'Escape') {
              close()
            }
          }}
          placeholder={FOLDER_TEXT.namePlaceholder}
          ref={nameRef}
          value={name}
        />

        <DialogFooter className="sm:justify-between">
          <Button
            disabled={submitting}
            onClick={() => chooseExistingFolder(name)}
            size="sm"
            type="button"
            variant="text"
          >
            {FOLDER_TEXT.existing}
          </Button>
          <div className="flex gap-2">
            <Button disabled={submitting} onClick={close} type="button" variant="ghost">
              {FOLDER_TEXT.cancel}
            </Button>
            <Button disabled={submitting || !name.trim()} onClick={() => void submit()} type="button">
              {FOLDER_TEXT.create}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
