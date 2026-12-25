/**
 * The state of a job or a run, told by an icon, its word, and a colour (F36 slice 17): one mark for the HPC page, the
 * HPC item's popover and the Expedition page. The icon and the word say it without the colour. Each place keeps its
 * own words; a word no look is known for is plain text.
 */

import type { ComponentType, CSSProperties } from 'react'

import { AlertTriangle, Check, CheckCircle2, Clock, Play, X } from '@/lib/icons'
import { cn } from '@/lib/utils'

export type JobLook = 'cancelled' | 'completed' | 'failed' | 'running' | 'waiting'

const ICONS: Readonly<Record<JobLook, ComponentType<{ 'aria-hidden'?: boolean; className?: string }>>> = {
  cancelled: X,
  completed: CheckCircle2,
  failed: AlertTriangle,
  running: Play,
  waiting: Clock
}

/** The status colour of each look, from status-colors.css. */
export const JOB_LOOK_STATUS: Readonly<Record<JobLook, 'danger' | 'info' | 'neutral' | 'success' | 'warning'>> = {
  cancelled: 'neutral',
  completed: 'success',
  failed: 'danger',
  running: 'info',
  waiting: 'warning'
}

const SLURM_LOOKS: Readonly<Record<string, JobLook>> = {
  BOOT_FAIL: 'failed',
  CANCELLED: 'cancelled',
  COMPLETED: 'completed',
  COMPLETING: 'running',
  CONFIGURING: 'running',
  DEADLINE: 'failed',
  FAILED: 'failed',
  LAUNCH_FAILED: 'failed',
  NODE_FAIL: 'failed',
  OUT_OF_MEMORY: 'failed',
  PENDING: 'waiting',
  PREEMPTED: 'failed',
  RECONFIG_FAIL: 'failed',
  REQUEUED: 'waiting',
  REQUEUE_FED: 'waiting',
  REQUEUE_HOLD: 'waiting',
  RESIZING: 'running',
  RESV_DEL_HOLD: 'waiting',
  REVOKED: 'cancelled',
  RUNNING: 'running',
  SIGNALING: 'running',
  SPECIAL_EXIT: 'failed',
  STAGE_OUT: 'running',
  STOPPED: 'waiting',
  SUSPENDED: 'waiting',
  TIMEOUT: 'failed'
}

/** Slurm's words in plain ones; the rest are its own word in lower case ("OUT_OF_MEMORY": "Out of memory"). */
const SLURM_WORDS: Readonly<Record<string, string>> = {
  BOOT_FAIL: 'node did not start',
  COMPLETED: 'finished',
  COMPLETING: 'finishing',
  CONFIGURING: 'starting',
  DEADLINE: 'past its deadline',
  LAUNCH_FAILED: 'did not start',
  NODE_FAIL: 'node failed',
  PENDING: 'waiting',
  RECONFIG_FAIL: 'node failed',
  REQUEUE_FED: 'requeued',
  REQUEUE_HOLD: 'on hold',
  RESV_DEL_HOLD: 'on hold',
  SIGNALING: 'running',
  SPECIAL_EXIT: 'failed',
  STAGE_OUT: 'finishing',
  TIMEOUT: 'timed out'
}

/** The look of an array whose tasks differ: the first of these that one of its tasks has. */
const ARRAY_ORDER: readonly JobLook[] = ['failed', 'running', 'waiting', 'cancelled', 'completed']

/** The look of Slurm's word, or of an array's count by state ("2 FAILED, 3 COMPLETED"); null for an unknown word. */
export function slurmJobLook(state: string): JobLook | null {
  const looks = state.split(', ').map(part => {
    const word = part.replace(/^\d+ /, '')

    return Object.hasOwn(SLURM_LOOKS, word) ? SLURM_LOOKS[word]! : null
  })

  // A task in a state this list does not know leaves only a failure certain.
  return looks.includes(null)
    ? looks.includes('failed')
      ? 'failed'
      : null
    : (ARRAY_ORDER.find(look => looks.includes(look)) ?? null)
}

/** Slurm's word as people write it: "Running", "2 failed, 3 finished" for an array; an unknown word as it comes. */
export function slurmJobWord(state: string): string {
  const words = state.split(', ').map(part => {
    const [, count = '', word = ''] = /^(\d+ )?(.*)$/.exec(part)!

    return Object.hasOwn(SLURM_LOOKS, word)
      ? `${count}${SLURM_WORDS[word] ?? word.toLowerCase().replaceAll('_', ' ')}`
      : part
  })

  const known = Object.hasOwn(SLURM_LOOKS, state)

  return known ? words[0]!.charAt(0).toUpperCase() + words[0]!.slice(1) : words.join(', ')
}

export function JobStateMark({ look, text }: { look: JobLook | null; text: string }) {
  if (!look) {
    return <span>{text}</span>
  }

  const Icon = ICONS[look]

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 align-middle whitespace-nowrap text-(--job-look)',
        look === 'failed' && 'font-medium'
      )}
      data-job-look={look}
      style={{ '--job-look': `var(--status-${JOB_LOOK_STATUS[look]})` } as CSSProperties}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      {text}
    </span>
  )
}

/**
 * The same state on a soft tag (F37 slice 09), for the job tables of the new look and the job card. `title` keeps
 * the cluster's own word. An unknown state is a grey tag with its word and no icon.
 */
export function JobStateTag({ look, text, title }: { look: JobLook | null; text: string; title?: string }) {
  const Icon = look === 'completed' ? Check : look ? ICONS[look] : null
  const status = look ? JOB_LOOK_STATUS[look] : 'neutral'

  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.25 rounded-lg bg-(--job-look-soft) py-0.5 pr-2 align-middle text-label font-medium text-(--job-look)',
        Icon ? 'pl-1.5' : 'pl-2'
      )}
      data-job-look={look ?? undefined}
      data-slot="athena-job-tag"
      style={
        { '--job-look': `var(--status-${status})`, '--job-look-soft': `var(--status-${status}-soft)` } as CSSProperties
      }
      title={title}
    >
      {Icon ? <Icon aria-hidden className="size-3.5 shrink-0" /> : null}
      {text}
    </span>
  )
}
