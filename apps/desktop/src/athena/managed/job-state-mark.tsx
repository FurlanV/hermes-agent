/**
 * The state of a job or a run, told by an icon, its word, and a colour (F36 slice 17): one mark for the HPC page, the
 * HPC item's popover and the Expedition page. The icon and the word say it without the colour. Each place keeps its
 * own words; a word no look is known for is plain text.
 */

import type { ComponentType, CSSProperties } from 'react'

import { AlertTriangle, CheckCircle2, Clock, Play, X } from '@/lib/icons'
import { cn } from '@/lib/utils'

export type JobLook = 'cancelled' | 'completed' | 'failed' | 'running' | 'waiting'

const ICONS: Readonly<Record<JobLook, ComponentType<{ 'aria-hidden'?: boolean; className?: string }>>> = {
  cancelled: X,
  completed: CheckCircle2,
  failed: AlertTriangle,
  running: Play,
  waiting: Clock
}

/** At least 4.5:1 on the theme's surfaces (job-state-mark.test.tsx). */
export const JOB_LOOK_COLORS: Readonly<Record<JobLook, { dark: string; light: string }>> = {
  cancelled: { dark: '#b3c1cf', light: '#4a5a6b' },
  completed: { dark: '#6fd394', light: '#1b6e3c' },
  failed: { dark: '#ff9c94', light: '#b42318' },
  running: { dark: '#5cc8f5', light: '#005ba8' },
  waiting: { dark: '#f0b858', light: '#8a5300' }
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

export function JobStateMark({ look, text }: { look: JobLook | null; text: string }) {
  if (!look) {
    return <span>{text}</span>
  }

  const Icon = ICONS[look]
  const { dark, light } = JOB_LOOK_COLORS[look]

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 align-middle whitespace-nowrap text-(--job-look) dark:text-(--job-look-dark)',
        look === 'failed' && 'font-medium'
      )}
      data-job-look={look}
      style={{ '--job-look': light, '--job-look-dark': dark } as CSSProperties}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      {text}
    </span>
  )
}
