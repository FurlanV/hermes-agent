/**
 * The last line of a job's output the user has opened (F37 slice 20). Main has no error text of a job that failed:
 * it knows the state and the exit code, and reads an output file only when the user asks. So the job's card shows
 * this line once the user has opened "Full output". It is kept in memory only, and goes to a model only in a message
 * the user sends.
 */

import { map } from 'nanostores'

export const hpcJobKey = (id: string): string => `hpc:${id}`

export const expeditionRunKey = (run: { jobId: string; projectId: string; runId: string }): string =>
  `expedition:${run.projectId}/${run.jobId}/${run.runId}`

const LINE_CHARS = 300

/** By the job's key (above). */
export const $jobLastLines = map<Record<string, string>>({})

export function rememberJobOutput(key: string, text: string): void {
  const line = text.trimEnd().split(/[\r\n]+/).at(-1)?.trim() ?? ''

  if (line) {
    $jobLastLines.setKey(key, line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line)
  }
}
