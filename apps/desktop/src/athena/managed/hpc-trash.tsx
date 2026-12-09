/**
 * The trash of the agent's deletes on the cluster, as the window shows it: the words, a size in plain units, and
 * "Empty trash", which asks once more before main removes the trash for good (`athena:hpc:trash`, hpc-trash.ts in
 * main).
 *
 * "Empty trash" is one button, in two places: the Trash row of Settings › HPC cluster (F19 slice 23,
 * hpc-settings.tsx) and the Trash section of the HPC page (F20 slice 11, hpc-trash-section.tsx).
 */

import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'

import type { HpcTrashResult } from '../../../electron/athena/hpc-cluster-types'

import { hpcClusterTrash } from './hpc-cluster'

/** A size on the cluster in plain words, from kilobytes. */
export function hpcTrashSize(kilobytes: number): string {
  if (kilobytes < 1024) {
    return `${kilobytes} KB`
  }

  const megabytes = kilobytes / 1024

  return megabytes < 1024 ? `${Math.round(megabytes)} MB` : `${(megabytes / 1024).toFixed(1)} GB`
}

export const HPC_TRASH = {
  emptyTrash: 'Empty trash',
  emptyTrashCancel: 'Keep',
  emptyTrashConfirm: 'Delete for good',
  trash: 'Trash',
  trashEmpty: 'The trash is empty.',
  trashFailed: 'Athena could not look at the trash. Try again.',
  trashHint:
    'Files the agent deletes on the cluster go to a trash folder (.athena/trash) and can be restored. They count against your quota until you empty the trash.',
  trashSignIn: 'Test the connection to see the trash.',
  trashSize: (kilobytes: number) => `The trash holds ${hpcTrashSize(kilobytes)}.`
} as const

export interface HpcEmptyTrashProps {
  /** Nothing to empty, or the trash is being looked at: the button does not take a press. */
  disabled: boolean
  /** Told what main answered once it was asked to empty the trash; null when main did not answer. */
  onAnswer: (result: HpcTrashResult | null) => void
  /** Whether main is signed in to the cluster; while it is not the question is taken back. */
  signedIn: boolean
}

/** "Empty trash": the first press only asks, and "Delete for good" has main empty the trash. */
export function HpcEmptyTrash({ disabled, onAnswer, signedIn }: HpcEmptyTrashProps) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (!signedIn) {
      setConfirming(false)
    }
  }, [signedIn])

  const empty = async () => {
    setBusy(true)
    const result = await hpcClusterTrash('empty')
    setBusy(false)
    setConfirming(false)
    onAnswer(result)
  }

  return confirming ? (
    <span className="flex items-center gap-2">
      <Button disabled={busy} onClick={() => setConfirming(false)} size="sm" type="button" variant="ghost">
        {HPC_TRASH.emptyTrashCancel}
      </Button>
      <Button
        data-testid="athena-hpc-trash-confirm"
        disabled={busy}
        onClick={() => void empty()}
        size="sm"
        type="button"
        variant="destructive"
      >
        {HPC_TRASH.emptyTrashConfirm}
      </Button>
    </span>
  ) : (
    <Button
      data-testid="athena-hpc-trash-empty"
      disabled={busy || disabled || !signedIn}
      onClick={() => setConfirming(true)}
      size="sm"
      type="button"
      variant="outline"
    >
      {HPC_TRASH.emptyTrash}
    </Button>
  )
}
