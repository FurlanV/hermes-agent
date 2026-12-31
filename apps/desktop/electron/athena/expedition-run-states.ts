// Athena's Project section (F39 slice 18): what the workbench says of a job's run, as the record of the projects' runs
// keeps it (project-runs.ts). A state the workbench calls unknown changes nothing: the next look says more.

import { EXPEDITION_FINISHED_STATES, type ExpeditionWireRun } from './expedition-jobs'
import type { ProjectRun } from './project-run-types'

/** A finished run's state in the words of the record (`ProjectRunEnd`). */
function endState({ failure, state }: ExpeditionWireRun): string {
  switch (state) {
    case 'skipped':
      return 'SKIPPED'

    case 'stopped':
      return 'CANCELLED'

    case 'succeeded':
      return 'COMPLETED'

    case 'timed_out':
      return 'TIMEOUT'

    default:
      return failure?.kind === 'out_of_memory'
        ? 'OUT_OF_MEMORY'
        : failure?.kind === 'quota'
          ? 'QUOTA'
          : failure?.kind === 'runtime_not_found'
            ? 'NO_RUNTIME'
            : 'FAILED'
  }
}

const timeOf = (text: null | string): null | number => {
  const time = text === null ? NaN : Date.parse(text)

  return Number.isNaN(time) ? null : time
}

/** The run ended as `state`, seen now. */
export const endedAs = (run: ProjectRun, state: string, now: number, reason?: string): ProjectRun => ({
  ...run,
  end: { at: new Date(now).toISOString(), exitCode: '', ...(reason ? { reason } : {}), state },
  state: 'ended',
  usage: null
})

/** The run as the workbench says it is now; the same object when that is nothing new. */
export function followedRun(run: ProjectRun, its: ExpeditionWireRun, now: number): ProjectRun {
  const on = run.expedition!.runId === its.id ? run : { ...run, expedition: { ...run.expedition!, runId: its.id } }

  if (!EXPEDITION_FINISHED_STATES.includes(its.state)) {
    const state = its.state === 'running' || its.state === 'stopping' ? 'running' : its.state === 'unknown' ? on.state : 'submitted'

    return state === on.state ? on : { ...on, state }
  }

  const [started, ended] = [timeOf(its.started_at), timeOf(its.ended_at)]
  const over = endedAs(on, endState(its), now, its.failure?.kind === 'other' ? its.failure.reason : undefined)

  return {
    ...over,
    end: { ...over.end!, ...(ended === null ? {} : { endedAt: new Date(ended).toISOString() }) },
    usage:
      started === null || ended === null || ended < started
        ? null
        : { elapsedSeconds: Math.round((ended - started) / 1000), maxRssMb: null }
  }
}
