// Athena's Project section: what a Submit on a ticket sends (F39 slices 01, 05 and 11). A window names a run to repeat, a
// slice to start or a script that Athena offered, each by its id; what these are main looks up here. Nothing of a
// request but its values, and the SHA-256 of a script the user was shown, goes into a job.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import type { HpcSessionValues } from './hpc-agent-session-types'
import { hpcJobMemoryText, hpcJobTimeText } from './hpc-job-types'
import { HPC_WIRE_JOB_FIELDS } from './hpc-jobs'
import { proposedRun } from './project-proposals'
import type { ProjectRun, ProjectRunSubmit, ProjectRunValues } from './project-run-types'
import type { ProjectScriptAsk, ProjectScriptResult, ProjectScriptState } from './project-slice-types'
import type { FoundScript, ProjectSlices, ScriptOffer, SliceWork } from './project-slices'

/** The longest id of a project or a ticket taken from a window. */
const MAX_ID_LENGTH = 128

export const TOKEN = /^[0-9a-f]{16}$/

export const newRunToken = (): string => randomBytes(8).toString('hex')
const SHA256 = /^[0-9a-f]{64}$/

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]+$/.test(value) && value.length <= MAX_ID_LENGTH

const NAMES = ['item', 'offer', 'previous', 'project', 'slice']

/** What a window asks a Submit, or its script, of; null for anything else: another field (a script, a folder) is none. */
export function askOf(input: unknown, others: readonly string[] = []): null | ProjectScriptAsk {
  if (!isRecord(input) || Object.keys(input).some(name => !NAMES.includes(name) && !others.includes(name))) {
    return null
  }

  const { item, offer, previous, project, slice } = input

  const usable =
    isId(item) &&
    isId(project) &&
    (offer === undefined || isId(offer)) &&
    (previous === undefined || (typeof previous === 'string' && TOKEN.test(previous))) &&
    (slice === undefined || isId(slice)) &&
    (previous === undefined) !== (slice === undefined)

  return usable
    ? {
        item,
        ...(offer === undefined ? {} : { offer: offer as string }),
        ...(previous === undefined ? {} : { previous: previous as string }),
        project,
        ...(slice === undefined ? {} : { slice: slice as string })
      }
    : null
}

/** A window's Submit, or null. `fields`: the names of a job's values in its place. */
export function submitOf(input: unknown, fields: readonly string[] = HPC_WIRE_JOB_FIELDS): null | ProjectRunSubmit {
  const asked = askOf(input, ['above', 'scriptSha256', 'values'])

  if (!asked || !isRecord(input)) {
    return null
  }

  const { above, scriptSha256, values } = input
  const confirmed = typeof scriptSha256 === 'string' && SHA256.test(scriptSha256) ? { scriptSha256 } : {}

  return (above === undefined || above === true) &&
    (scriptSha256 === undefined || 'scriptSha256' in confirmed) &&
    isRecord(values) &&
    Object.keys(values).every(name => fields.includes(name))
    ? { ...asked, ...(above === true ? { above: true as const } : {}), ...confirmed, values: values as ProjectRunSubmit['values'] }
    : null
}

/** What a Submit starts from. */
export interface PlannedRun {
  /** The folder the job runs in; null: that of the script's project, or of the session. */
  folder: null | string
  offer: null | ScriptOffer
  /** The run it repeats: also a job that was proposed and did not run (project-proposals.ts). */
  previous: null | ProjectRun
  slice: null | SliceWork
  values: ProjectRunValues
}

/** The values of a slice's first job: the most it may use. */
const firstValues = ({ most }: SliceWork): ProjectRunValues => ({
  account: null,
  array: null,
  array_parallel: null,
  cpus_per_task: Math.max(most.cpus, 1),
  gpus: most.gpus,
  memory: hpcJobMemoryText(Math.max(most.memoryMb, 1)),
  partition: null,
  tasks: 1,
  time: hpcJobTimeText(Math.max(most.minutes, 1) * 60)
})

/** What a request names, of the record and of the plan; `unknown_run` when that is not one job of this ticket. */
export function plannedRun(
  { item, offer: offerId, previous: token, project, slice: sliceId }: ProjectScriptAsk,
  runs: readonly ProjectRun[],
  athenaDir: string,
  slices?: Pick<ProjectSlices, 'of' | 'offer'>
): PlannedRun | { status: 'unknown_run' } {
  const none = { status: 'unknown_run' } as const
  // F39 slice 05: or a job Athena proposed and did not start (project-proposals.ts).
  const previous = token === undefined ? null : (runs.find(run => run.token === token) ?? proposedRun(athenaDir, token))

  // A chat's job names no ticket yet; another ticket's run is not this one's to repeat.
  if (previous === undefined || (previous && ((previous.item ?? item) !== item || (previous.project ?? project) !== project))) {
    return none
  }

  try {
    const named = sliceId ?? previous?.slice ?? null
    const slice = named === null ? null : (slices?.of(named) ?? null)
    const offer = offerId === undefined ? null : (slices?.offer(offerId) ?? null)

    if (
      (named !== null && (!slice || slice.item !== item || slice.project !== project)) ||
      (offerId !== undefined &&
        (!offer || offer.item !== item || offer.previous !== (previous?.token ?? null) || offer.slice !== named))
    ) {
      return none
    }

    return {
      folder: previous?.folder ?? null,
      offer,
      previous,
      slice,
      values: previous?.values ?? firstValues(slice!)
    }
  } catch {
    // The file of the plans cannot be read now: nothing is taken for granted.
    return none
  }
}

/** The script a Submit sends, before it is sent. `expected`: the SHA-256 it must have; empty: the user confirms it first. */
export type SentScript =
  | Exclude<FoundScript, { sha256: string }>
  | { status: 'chat' }
  | { expected: null | string; found: Extract<FoundScript, { sha256: string }> | null; script: string }

/** The SHA-256 the user approved, as main can confirm it; empty: they confirm the script first. */
export const approvedHash = ({ confirmed, script }: Pick<SliceWork, 'confirmed' | 'script'>): string => (confirmed && script?.sha256) || ''

/** How the user knows the script that is there now. `expected`: of the run it repeats. */
export function scriptState({ offer, previous, slice }: PlannedRun, expected: null | string, sha256: string): ProjectScriptState {
  if (offer) {
    return 'new'
  }

  if (previous) {
    return expected === null || expected === sha256 ? 'ran' : 'changed'
  }

  const planned = slice?.script?.sha256 ?? null

  return planned === null
    ? 'new'
    : planned !== sha256
      ? 'changed'
      : slice!.plan === 'in_review'
        ? 'planned'
        : slice!.confirmed
          ? 'approved'
          : 'unconfirmed'
}

/**
 * Where the script of a run is. One of a run that is repeated is where it was, and what is in it is compared as it is
 * submitted; the script of a plan, and one that is `read` for the user, is looked at now.
 */
export async function sentScript(
  client: Client,
  { offer, previous, slice }: PlannedRun,
  slices: Pick<ProjectSlices, 'findScript' | 'readScript'> | undefined,
  read: boolean
): Promise<SentScript> {
  const file = offer?.script ?? previous?.script

  if (file === undefined) {
    if (!slice?.script || !slices) {
      return { status: 'chat' }
    }

    const found = await slices.findScript(client, slice)

    return 'sha256' in found ? { expected: approvedHash(slice), found, script: found.script } : found
  }

  const expected = offer ? '' : previous!.scriptSha256

  if (!read || !slices) {
    return { expected, found: null, script: file }
  }

  const found = await slices.readScript(client, file)

  return found === 'missing'
    ? { problem: 'gone', script: file, status: 'slice_script' }
    : 'sha256' in found
      ? { expected, found, script: file }
      : found
}

/** What the user is shown before a Submit: the script, and the values the form starts with. */
export async function shownScript(
  client: Client,
  planned: PlannedRun,
  { expected, found, script }: Extract<SentScript, { expected: unknown }>,
  slices: Pick<ProjectSlices, 'readScript'>,
  session: Pick<HpcSessionValues, 'account' | 'partition'>
): Promise<ProjectScriptResult> {
  const { offer, previous, slice, values } = planned
  // The lines that differ from the script it takes the place of, while that one is as it was.
  const earlier = offer && previous ? await slices.readScript(client, previous.script) : null
  const before = earlier && typeof earlier === 'object' && 'text' in earlier && earlier.script !== found!.script ? earlier.text : undefined

  return {
    ...(before === undefined ? {} : { before }),
    ...(found!.copy ? { copiesTo: found!.copy.folder } : {}),
    ...(slice ? { most: slice.most } : {}),
    script,
    sha256: found!.sha256,
    state: scriptState(planned, expected, found!.sha256),
    status: 'ok',
    text: found!.text,
    values: previous ? values : { ...values, account: session.account, partition: session.partition }
  }
}
