// Athena's Project section (F39 slice 02): a switch for development that makes a submission wait at one step, so a person
// can quit or kill the app there and see what the next start makes of it.
//
//   ATHENA_RUN_STOP=<step>     beside ATHENA_DEV_OVERRIDES=1 and its overrides file (dev/hpc-standin.ts writes one)
//
//   before_write   the run is not in the record yet, and nothing was submitted
//   after_write    the run is in the record, and nothing was submitted
//   before_id      `sbatch` answered, on the cluster, and the receipt has no id yet
//   after_sbatch   the answer is here, and the record does not have it yet
//
// It is honoured only while the client config's dev overrides are active (client-config.ts), which a managed release
// never does: there the variable changes nothing.

import type { ClientConfigSnapshot } from './client-config-types'

export const RUN_STOP_ENV = 'ATHENA_RUN_STOP'

/** How long a submission waits at the step. */
export const RUN_STOP_SECONDS = 20

export const RUN_STOP_STEPS = ['before_write', 'after_write', 'before_id', 'after_sbatch'] as const

export type RunStopStep = (typeof RUN_STOP_STEPS)[number]

/** Asked at each step of a submission. */
export interface RunStop {
  /** Resolves when the submission may go on. */
  at: (step: Exclude<RunStopStep, 'before_id'>) => Promise<void>
  /** How long the command on the cluster waits before it writes the id; 0: not at all. */
  secondsBeforeId: () => number
}

export const NO_RUN_STOP: RunStop = { at: async () => {}, secondsBeforeId: () => 0 }

export function runStopFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  snapshot: () => null | Pick<ClientConfigSnapshot, 'devOverridesActive'>,
  log: (line: string) => void,
  seconds: number = RUN_STOP_SECONDS
): RunStop {
  const stopsAt = (step: RunStopStep): boolean => {
    const stops = env[RUN_STOP_ENV]?.trim() === step && snapshot()?.devOverridesActive === true

    if (stops) {
      log(`[athena] project runs: ${RUN_STOP_ENV}=${step}: waiting ${seconds} s, quit the app now`)
    }

    return stops
  }

  return {
    at: async step => {
      if (stopsAt(step)) {
        await new Promise(resolve => setTimeout(resolve, seconds * 1000))
      }
    },
    secondsBeforeId: () => (stopsAt('before_id') ? seconds : 0)
  }
}
