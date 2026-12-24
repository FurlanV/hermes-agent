/**
 * The job a tool call started (F37 slice 20), read from the call's result: `hpc_submit` and `expedition_submit`
 * answer with the job's id once the user agreed and the job was accepted. Any other answer (declined, refused, still
 * asking) is no job, and the call is drawn as before. Pure.
 */

import { effectiveToolCall } from '@/lib/tool-media-renderers'

import { hpcJobArray } from '../../../electron/athena/hpc-job-types'

import { expeditionRunKey, hpcJobKey } from './job-output-seen'
import { slurmSeconds } from './job-time'

export interface JobCall {
  /** The job's id where it runs. */
  id: string
  /** One key for a job, everywhere it is shown. */
  key: string
  /** The time limit the user agreed to, in seconds; null for none. */
  limit: null | number
  /** The memory the user agreed to, as Slurm writes it (`8G`); '' when the call does not say. */
  memory: string
  /** The job's name, or its script's until the job has been read. */
  name: string
  /** An Expedition run: what main is asked with. */
  run: { jobId: string; projectId: string; runId: string } | null
  /** How many tasks the array has; null for a job that is not an array. */
  tasks: null | number
  where: 'expedition' | 'hpc'
}

const TOOLS = new Set(['expedition_submit', 'hpc_submit', 'tool_call'])

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {}

const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? `${value}` : '')

const fileName = (script: string): string => script.split('/').at(-1) || script

function hpcCall(result: Fields): JobCall | null {
  const id = text(result.job_id)

  if (result.status !== 'submitted' || !id) {
    return null
  }

  const values = fields(result.values)
  const array = hpcJobArray(values.array)

  return {
    id,
    key: hpcJobKey(id),
    limit: slurmSeconds(text(values.time)),
    memory: text(values.memory),
    name: fileName(text(result.script)) || id,
    run: null,
    tasks: array && typeof array === 'object' ? array.tasks : null,
    where: 'hpc'
  }
}

function expeditionCall(result: Fields): JobCall | null {
  const run = { jobId: text(result.job_id), projectId: text(result.project_id), runId: text(result.run_id) }

  if ((result.status !== 'submitted' && result.status !== 'run_started') || !run.jobId || !run.projectId || !run.runId) {
    return null
  }

  const values = fields(result.values)

  return {
    id: run.jobId,
    key: expeditionRunKey(run),
    limit: typeof values.timeout === 'number' ? values.timeout * 60 : null,
    memory: '',
    name: text(values.name) || fileName(text(result.script)) || run.jobId,
    run,
    tasks: null,
    where: 'expedition'
  }
}

/** Results already read: a thread asks again at each step of a reply. */
const read = new Map<string, JobCall | null>()
const READ_MAX = 500

function callOf(toolName: string, result: unknown): JobCall | null {
  const answer = fields(result)

  return toolName === 'hpc_submit' ? hpcCall(answer) : expeditionCall(answer)
}

/** The job this call started, or null. */
export function jobCallOf(part: { args?: unknown; result?: unknown; toolName: string }): JobCall | null {
  if (!TOOLS.has(part.toolName) || part.result === undefined || part.result === null) {
    return null
  }

  // Loaded again from the store, a call through the gateway's `tool_call` keeps that name.
  const { toolName } = effectiveToolCall(part)

  if (toolName !== 'hpc_submit' && toolName !== 'expedition_submit') {
    return null
  }

  if (typeof part.result !== 'string') {
    return callOf(toolName, part.result)
  }

  const key = `${toolName} ${part.result}`
  const known = read.get(key)

  if (known !== undefined) {
    return known
  }

  let answer: unknown = null

  try {
    answer = JSON.parse(part.result)
  } catch {
    // Not an answer of these tools: no job.
  }

  const call = callOf(toolName, answer)

  if (read.size >= READ_MAX) {
    read.clear()
  }

  read.set(key, call)

  return call
}
