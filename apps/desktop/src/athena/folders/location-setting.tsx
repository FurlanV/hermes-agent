/**
 * F18, project folders: the setting "Where project folders are kept" (slice 07), in Settings › Sessions beside upstream's
 * default project directory. It applies to folders made afterwards; folders already made stay where they are.
 *
 * The backend makes a folder's directory, so the backend holds the setting (`athena.folders.location` in the
 * Profile's `config.yaml`) and answers what is in force (`folders.location`, `folders.set_location`). This control
 * only shows and changes it. A location an administrator locked for the role (slice 29: the signed config's
 * `folders.location_locked`, which athena's applier pins in hermes managed scope) shows with "Set by your
 * administrator" and cannot be changed here; the backend refuses a change too. An unlocked admin location is the
 * default the backend answers.
 *
 * Shown only while `useFoldersLocationSetting()`: the Athena build with row F18 on, and its control entry allowed.
 */

import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useState } from 'react'

import { ListRow, SectionHeading } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { selectDesktopPaths } from '@/lib/desktop-fs'
import { FolderOpen, Lock } from '@/lib/icons'
import { notify, notifyError } from '@/store/notifications'
import { $connection } from '@/store/session'

import { FOLDERS_LOCATION_CONTROL } from '../../../electron/athena/project-folders-types'
import { useFeatureEntry } from '../managed/features'

import { useAthenaFolders } from './gate'
import { $adminFoldersLocation, $foldersLocation, loadFoldersLocation, setFoldersLocation } from './location'

export const LOCATION_TEXT = {
  admin: 'Set by your administrator',
  change: 'Change',
  changed: 'New projects will be kept here. Projects you already have stay where they are.',
  failed: 'Could not change where project folders are kept',
  intro: 'Each new project gets a folder here. Changing this does not move the projects you already have.',
  reset: 'Use the default',
  title: 'Where project folders are kept'
} as const

/** Whether Settings shows "Where project folders are kept". */
export function useFoldersLocationSetting(): boolean {
  const on = useAthenaFolders()
  const allowed = useFeatureEntry(FOLDERS_LOCATION_CONTROL)

  return on && allowed
}

export function FoldersLocationSetting() {
  return useFoldersLocationSetting() ? <LocationRow /> : null
}

function LocationRow() {
  const profile = useStore($connection)?.profile ?? ''
  const current = useStore($foldersLocation)
  const admin = useStore($adminFoldersLocation)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void loadFoldersLocation().catch(() => undefined)
  }, [profile])

  // The backend's answer wins. Until it knows of the admin's lock (the applier has not run yet), the signed config's
  // lock shows already, so the user is never offered a change the backend is about to refuse (slice 29).
  const locked = Boolean(current?.locked || admin.locked)
  const shown = admin.locked && !current?.locked ? admin.location : current?.location

  const choose = useCallback(async () => {
    setBusy(true)

    try {
      const [picked] = await selectDesktopPaths({ defaultPath: current?.path || undefined, directories: true })

      if (!picked) {
        return
      }

      await setFoldersLocation(picked)
      notify({ durationMs: 4_000, kind: 'success', message: LOCATION_TEXT.changed })
    } catch (err) {
      notifyError(err, LOCATION_TEXT.failed)
    } finally {
      setBusy(false)
    }
  }, [current?.path])

  const reset = useCallback(async () => {
    setBusy(true)

    try {
      await setFoldersLocation(null)
    } catch (err) {
      notifyError(err, LOCATION_TEXT.failed)
    } finally {
      setBusy(false)
    }
  }, [])

  return (
    <div className="mb-6" data-athena-folders-location="">
      <SectionHeading icon={FolderOpen} title={LOCATION_TEXT.title} />
      <p className="mb-2 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">
        {LOCATION_TEXT.intro}
      </p>
      <ListRow
        action={
          locked ? (
            <span
              className="inline-flex items-center gap-1 text-[0.75rem] text-(--ui-text-tertiary)"
              data-slot="athena-folders-location-locked"
            >
              <Lock className="size-3" /> {LOCATION_TEXT.admin}
            </span>
          ) : (
            <div className="flex items-center gap-3">
              <Button disabled={busy || !current} onClick={() => void choose()} size="sm" type="button" variant="textStrong">
                <FolderOpen className="size-3.5" />
                <span>{LOCATION_TEXT.change}</span>
              </Button>
              {current?.source === 'user' && (
                <Button disabled={busy} onClick={() => void reset()} size="sm" type="button" variant="text">
                  {LOCATION_TEXT.reset}
                </Button>
              )}
            </div>
          )
        }
        description={current && !locked && current.source === 'user' ? `${LOCATION_TEXT.reset}: ${current.default}` : undefined}
        title={shown ?? '…'}
      />
    </div>
  )
}
