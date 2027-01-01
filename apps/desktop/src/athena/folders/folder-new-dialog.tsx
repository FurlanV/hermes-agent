/**
 * F37 slice 32: the new-project dialog with the Athena look on. It asks for a name and shows where the project's
 * folder will be.
 *
 * - **The folder follows the name** until the user edits the path or picks a folder with "Browse…". Clearing the field
 *   brings the default back. The folder typed or picked is the project's folder itself, not a place to make one in.
 * - **The backend decides.** Each change asks `folders.check`: the path as it will really be (its rules for names, and
 *   "Epilepsy panel 2" when the name is taken) and the line under the field. The dialog only shows the answer and keeps
 *   "Create project" off while the folder cannot be used; `folders.create` checks again and refuses the same paths.
 *   Nothing is on disk before that, so there is nothing to undo on Cancel.
 * - **A location an administrator locked** shows in a field that cannot be changed. "Browse…" is not there then.
 * - **Folders and repositories (F39 slice 04).** With row F39 on, more folders can be chosen: here, on the HPC and on
 *   Expedition (`NewPlaces`). They are added once the project is made. One that fails is named, and the project stays.
 * - A backend without `folders.check` (older than this dialog) gets the name alone, and the field is not shown.
 */

import { jsonRpcErrorReason } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { selectDesktopPaths } from '@/lib/desktop-fs'
import { isMissingRpcMethod } from '@/lib/gateway-rpc'
import { Lock } from '@/lib/icons'
import { isSubmitEnter } from '@/lib/ime'
import { cn } from '@/lib/utils'
import { notify, notifyError } from '@/store/notifications'
import { $projectDialog, clearNewProjectDropPlacement, closeProjectDialog } from '@/store/projects'

import { $projectWorkOn } from '../projects/gate'
import { LOCATION_TEXT } from '../projects/location-words'
import { addLocation, type NewPlace, openProjectSettings } from '../projects/locations'
import { NewPlaces } from '../projects/project-settings'

import { $adminFoldersLocation } from './location'
import { checkProjectFolder, createFolder, type ProjectFolderCheck } from './store'

export const NEW_PROJECT_TEXT = {
  admin: 'Set by your administrator.',
  browse: 'Browse…',
  cancel: 'Cancel',
  create: 'Create project',
  createFailed: 'Could not make the project',
  folder: 'Project folder',
  name: 'Name',
  pickTitle: 'Choose the project’s folder',
  title: 'New project'
} as const

const CHECK_DELAY_MS = 150
const NAME_ID = 'athena-new-project-name'
const FOLDER_ID = 'athena-new-project-folder'
const LINE_ID = 'athena-new-project-line'

/** The last part of a path, on any system. */
const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? ''

/** What the backend said, and what it was asked. `missing`: it has no `folders.check`. */
interface Answer {
  asked: string
  check: ProjectFolderCheck | null
  missing?: boolean
}

const question = (name: string, path: string): string => JSON.stringify([name, path])

/** The backend's answer for `name` and `path` (empty: the default folder), asked again when they change. The last
 *  answer stays until the next one is there; `current` says whether it is for what is typed now. */
function useFolderCheck(open: boolean, name: string, path: string) {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const asked = question(name, path)

  useEffect(() => {
    if (!open) {
      setAnswer(null)

      return
    }

    let stale = false

    const timer = window.setTimeout(() => {
      checkProjectFolder(name, path).then(
        check => !stale && setAnswer({ asked, check }),
        (error: unknown) =>
          !stale &&
          setAnswer(last =>
            isMissingRpcMethod(error)
              ? { asked, check: null, missing: true }
              : // Not an answer about the folder (no connection, say): it is told, and `folders.create` decides.
                { asked, check: { ...errorCheck(last?.check ?? null, path, error), ok: true } }
          )
      )
    }, CHECK_DELAY_MS)

    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [asked, name, open, path])

  /** Show why `folders.create` refused what is typed now. */
  const refuse = (error: unknown) => setAnswer(last => ({ asked, check: errorCheck(last?.check ?? null, path, error) }))

  return { check: answer?.check ?? null, current: answer?.asked === asked, missing: answer?.missing === true, refuse }
}

/** An answer that says `error` for `path`. */
function errorCheck(last: null | ProjectFolderCheck, path: string, error: unknown): ProjectFolderCheck {
  return {
    line: error instanceof Error ? error.message : String(error),
    location: last?.location ?? '',
    location_path: last?.location_path ?? '',
    locked: last?.locked ?? false,
    ok: false,
    path: path || (last?.path ?? ''),
    state: 'error'
  }
}

/** Add the chosen folders to the project that was just made, and say which could not be. */
async function addPlaces(project: { id: string; name: string }, places: readonly NewPlace[]): Promise<void> {
  const failed: { path: string; why: string }[] = []

  for (const place of places) {
    await addLocation(project.id, place).catch((error: unknown) =>
      failed.push({ path: place.label ?? place.path, why: error instanceof Error ? error.message : String(error) })
    )
  }

  if (failed.length > 0) {
    notify({
      action: { label: LOCATION_TEXT.openSettings, onClick: () => openProjectSettings(project.id) },
      durationMs: 0,
      kind: 'warning',
      message: LOCATION_TEXT.notAdded(failed),
      title: LOCATION_TEXT.notAddedTitle(project.name, failed.length)
    })
  }
}

export function NewProjectDialog() {
  const state = useStore($projectDialog)
  const adminLocked = useStore($adminFoldersLocation).locked
  const open = state !== null
  const [name, setName] = useState('')
  /** The folder the user typed or picked; null while it follows the name, empty once cleared. */
  const [typed, setTyped] = useState<null | string>(null)
  const [submitting, setSubmitting] = useState(false)
  const withPlaces = useStore($projectWorkOn)
  const [places, setPlaces] = useState<readonly NewPlace[]>([])
  /** A folder is being chosen for `places`. */
  const [choosing, setChoosing] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  const path = typed?.trim() ? typed : ''
  const { check, current, missing, refuse } = useFolderCheck(open, name.trim(), path)
  const locked = Boolean(check?.locked || adminLocked)
  const refused = current && check !== null && !check.ok && check.state !== 'no_name'

  // A folder of the user's own waits for the answer. The default needs none: the backend chooses it.
  const ready = Boolean(name.trim()) && !submitting && !choosing && !refused && (!path || current)

  useEffect(() => {
    if (open) {
      setName(state?.name ?? '')
      setTyped(null)
      setSubmitting(false)
      setPlaces([])
      setChoosing(false)
      window.setTimeout(() => nameRef.current?.select(), 0)
    } else {
      clearNewProjectDropPlacement()
    }
  }, [open, state?.name])

  const close = () => {
    if (!submitting) {
      closeProjectDialog()
    }
  }

  const submit = async () => {
    if (!ready) {
      return
    }

    setSubmitting(true)

    try {
      const created = await createFolder(name.trim(), locked ? undefined : path || undefined)

      if (created && withPlaces) {
        await addPlaces(created, places)
      }

      clearNewProjectDropPlacement()
      closeProjectDialog()
    } catch (error) {
      if (/^(path|location)_/.test(String(jsonRpcErrorReason(error) ?? ''))) {
        refuse(error) // the folder changed since the check
      } else {
        notifyError(error, NEW_PROJECT_TEXT.createFailed)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const browse = async () => {
    try {
      const [picked] = await selectDesktopPaths({
        defaultPath: check?.location_path || undefined,
        directories: true,
        multiple: false,
        title: NEW_PROJECT_TEXT.pickTitle
      })

      if (picked) {
        setTyped(picked)
        setName(last => (last.trim() ? last : folderName(picked)))
      }
    } catch (error) {
      notifyError(error, NEW_PROJECT_TEXT.createFailed)
    }
  }

  const submitOnEnter = (event: React.KeyboardEvent) => {
    if (isSubmitEnter(event)) {
      event.preventDefault()
      void submit()
    }
  }

  return (
    <Dialog onOpenChange={next => !next && close()} open={open}>
      <DialogContent
        aria-describedby={undefined}
        bodyClassName="gap-0"
        className="max-w-[30rem]"
        // Escape leaves the choice of a folder first (location-add.tsx), then the dialog.
        onEscapeKeyDown={event => choosing && event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{NEW_PROJECT_TEXT.title}</DialogTitle>
        </DialogHeader>

        <div className="mt-3.5 grid gap-[0.3125rem]">
          <label className="text-body text-(--ui-text-secondary)" htmlFor={NAME_ID}>
            {NEW_PROJECT_TEXT.name}
          </label>
          <Input
            autoFocus
            disabled={submitting}
            id={NAME_ID}
            onChange={event => setName(event.target.value)}
            onKeyDown={submitOnEnter}
            ref={nameRef}
            size="lg"
            value={name}
          />
        </div>

        {missing ? null : (
          <div className="mt-4 grid gap-[0.3125rem]">
            <label className="text-body text-(--ui-text-secondary)" htmlFor={FOLDER_ID}>
              {NEW_PROJECT_TEXT.folder}
            </label>
            <div className="flex items-center gap-2">
              <Input
                aria-describedby={LINE_ID}
                aria-invalid={refused || undefined}
                className="flex-1"
                disabled={submitting}
                id={FOLDER_ID}
                onBlur={() => setTyped(last => (last?.trim() ? last : null))}
                onChange={event => setTyped(event.target.value)}
                onKeyDown={submitOnEnter}
                placeholder={check?.path || check?.location}
                readOnly={locked}
                size="lg"
                value={typed !== null && !locked ? typed : (check?.path ?? '')}
              />
              {locked ? null : (
                <Button disabled={submitting} onClick={() => void browse()} size="lg" type="button" variant="secondary">
                  {NEW_PROJECT_TEXT.browse}
                </Button>
              )}
            </div>
            <p
              className={cn(
                'mt-px min-h-4.75 text-label',
                refused ? 'text-(--status-danger)' : 'text-(--ui-text-tertiary)'
              )}
              id={LINE_ID}
              role="status"
            >
              {locked ? (
                <>
                  <Lock aria-hidden className="mr-1 inline size-3 align-[-0.125em]" />
                  {NEW_PROJECT_TEXT.admin}{' '}
                </>
              ) : null}
              {check?.line}
            </p>
          </div>
        )}

        {withPlaces ? (
          <NewPlaces leave={closeProjectDialog} onAdding={setChoosing} onChange={setPlaces} places={places} />
        ) : null}

        <DialogFooter className="mt-5">
          <Button disabled={submitting} onClick={close} size="lg" type="button" variant="secondary">
            {NEW_PROJECT_TEXT.cancel}
          </Button>
          <Button disabled={!ready} onClick={() => void submit()} size="lg" type="button">
            {NEW_PROJECT_TEXT.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
