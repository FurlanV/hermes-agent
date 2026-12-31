// Athena HPC cluster (F19 slices 29, 30 and 31): the user's jobs in Slurm, as main reads and cancels them.
//
// Each step is one `exec` on main's own channel of the cluster's connection, never the agent's shell: an alias or a
// function of the agent's (`squeue() { …; }`) cannot change what main reads or cancels. The script runs under a
// login bash (`bash -lc`), as the connection test's `sinfo` does, so Slurm is on the PATH the profile gives. Once main
// knows Slurm's own programs on the connection (F39 slice 05, hpc-slurm-programs.ts) it runs in a clean bash instead,
// where their names are these programs, whatever the account's start files say.
//
// - **Whose jobs.** Always the account that is signed in: the script asks `id -un` on the cluster, and every line
//   whose user is another is dropped in main as well as filtered by Slurm (`-u`). No argument names a user.
// - **The lines.** `squeue` and `sacct` print their fields with the ASCII unit separator between them (a job's name
//   may hold a `|`), each line marked with a word made for the run, so what the login profile prints is not read
//   as a job. The name is the last field.
// - **What a job is.** A job of an array is one job, by the array's id, the part before `_` (in
//   `squeue` it is read from `%i`: `%A` is another number for each task that runs): cancelling `1234` cancels every task
//   of it. Its tasks that never started are one line, `1234_[6-300]`, in both (`hpcTaskCount`).
// - **Every line or none.** A read keeps every line, because the ends of jobs are told from them: what shows a list cuts
//   it (`HPC_QUEUE_MAX_JOBS`). Each part's end is marked, so an answer that was cut on its way is no answer.
// - **Where a job runs** (`folders`, F39 slice 22) comes with the same `squeue`: the job's folder, after its name and
//   between two marks, so that a name or a folder that holds a separator or a line break is still read whole. The step
//   then says, with `cd`, where a folder of the caller's or of a job really is: a link to it is the same folder.
// - Text from the cluster (a job's name, a pending reason, an output path) is the user's data: it passes the
//   password scrubber (hpc-scrub.ts) where it leaves main, and is cut to a length here.
// - **A job by the token of its run** (F39 slice 02, `findHpcJobsByToken`): the token is in the job's comment. The queue
//   has the comment; the accounting may keep it, or the line the job was submitted with, or neither, so it is asked
//   which of the two fields it knows.

import { randomBytes } from 'node:crypto'

import type { Client } from 'ssh2'

import { hpcExec, type HpcExecResult, shellQuote } from './hpc-exec'
import { hpcJobArray } from './hpc-job-types'
import { cleanBash, foundHpcSlurm, readyForSlurm, slurmNames } from './hpc-slurm-programs'

/** The field separator of the lines the cluster prints. */
const SEP = '\u001f'

/** The longest field kept. */
const MAX_FIELD = 512

/** The most jobs of each list shown, and cancelled in one step: the newest. */
export const HPC_QUEUE_MAX_JOBS = 200

/** The most job ids one step takes. */
export const HPC_QUEUE_MAX_IDS = 500

/** A Slurm job id, or one task of an array (`1234_5`). */
export const HPC_JOB_ID = /^[1-9]\d{0,9}(?:_\d{1,7})?$/

/** The same in the accounting, which has the tasks of an array that never started in one line (`1234_[6-300]`). */
const ACCOUNTED_ID = /^[1-9]\d{0,9}(?:_(?:\d{1,7}|\[[\d,:%.-]+\]?))?$/

/** How much of the queue and the accounting is read: some 40,000 jobs with their steps. */
const READ_MAX_BYTES = 16 * 1024 * 1024

/** How many tasks a line is: `1234_[6-9%2]` is four. Null: Slurm cut the list (`1234_[1,3,...]`). */
export function hpcTaskCount(id: string): null | number {
  const list = /_\[([^\]]*)\]?$/.exec(id)?.[1]

  if (list === undefined) {
    return 1
  }

  const tasks = hpcJobArray(list.replace(/%\d+$/, ''))

  return tasks && typeof tasks === 'object' ? tasks.tasks : null
}

/** A job in the queue (`squeue`). */
export interface HpcQueuedJob {
  /** The array's id, or the job's: what cancels it. */
  jobId: string
  /** As Slurm lists it: `1234`, `1234_5`, or `1234_[6-9]` for tasks still waiting. */
  id: string
  state: string
  partition: string
  /** How long it has run. */
  elapsed: string
  timeLimit: string
  cpus: string
  memory: string
  /** Why it waits, or the nodes it runs on. */
  reason: string
  /** The job's comment: the Athena tag for a job Athena submitted. */
  comment: string
  name: string
  /** The Slurm account it is charged to. Only when the read asked for `detail`. */
  account?: string
  /** How many nodes it has, or asked for. Only when the read asked for `detail`. */
  nodes?: string
  /** The folder it runs in, as Slurm has it. Only when the read asked for `folders`; empty when it is no full path. */
  folder?: string
  /** When it was submitted, in milliseconds, by the clock of this computer. Only with `folders`, and when it is known. */
  submittedAt?: number
}

/** A job in the accounting (`sacct`): one line per job, or per task of an array. */
export interface HpcAccountedJob {
  jobId: string
  /** `1234`, or `1234_5` for a task of an array; `1234_[6-300]` for its tasks that never started. */
  id: string
  /** The first word: `CANCELLED by 123` is `CANCELLED`. */
  state: string
  exitCode: string
  elapsed: string
  timeLimit: string
  cpus: string
  /** The memory it asked for. */
  memory: string
  /** The most memory one of its steps used, as Slurm writes it (`1.2G`); empty when no step said. */
  maxMemory: string
  /** The CPU time its steps used. */
  cpuTime: string
  partition: string
  start: string
  end: string
  name: string
  /** The Slurm account it was charged to. Only when the read asked for `detail`. */
  account?: string
  /** How many nodes it had. Only when the read asked for `detail`. */
  nodes?: string
}

export interface HpcJobsRead {
  /** The account that is signed in, as the cluster names it. */
  user: string
  /** Every line. Null: `squeue` did not answer. */
  queue: HpcQueuedJob[] | null
  /** Every line, the newest first. Null: `sacct` did not answer, its answer was cut, or it was not asked. */
  accounting: HpcAccountedJob[] | null
  /**
   * What makes a time of the cluster's (`HpcAccountedJob.end`, read as if it were UTC) one of this computer's, in
   * milliseconds: the clock of the cluster, and its zone, may be others. Absent when the cluster did not say the time.
   */
  clock?: number
  /** Where a folder really is, once its links are followed: the caller's `folders`, and those of the jobs. */
  resolved?: ReadonlyMap<string, string>
}

/** When a job ended, by the clock of this computer: the latest end of its lines. Null when one of them has none. */
export function hpcEndedAt(read: Pick<HpcJobsRead, 'accounting' | 'clock'>, jobId: string): null | number {
  const ends = (read.accounting ?? []).filter(line => line.jobId === jobId).map(line => clusterTime(line.end))

  return read.clock === undefined || ends.length === 0 || ends.some(end => end === null)
    ? null
    : Math.max(...ends.map(Number)) + read.clock
}

/** `2026-12-31T08:15:00`, in milliseconds, as if it were UTC. */
const clusterTime = (text: string): null | number =>
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(text) ? Date.parse(`${text}Z`) : null

export type HpcQueueFailure = 'failed' | 'unreachable'

export interface HpcJobsAsk {
  /** Read the accounting too: of the last `days` days, or of these job ids. */
  accounting?: { days: number } | { jobIds: readonly string[] }
  /**
   * Read each job's account and number of nodes too (the HPC page's list, F20). Two more fields, before the name,
   * which stays the last one.
   */
  detail?: boolean
  /** Read each job's folder and the time it was submitted, and follow the links of these folders and of the jobs'. */
  folders?: readonly string[]
  /** An accounting that does not answer in time is null, as one that is down: the queue is the answer. */
  queueAlone?: boolean
  timeoutMs: number
}

const field = (value: string | undefined): string => (value ?? '').trim().slice(0, MAX_FIELD)

/** The lines a run printed under its mark, without the mark. */
export function marked(result: HpcExecResult, mark: string): string[] {
  return result.stdout
    .split('\n')
    .map(line => line.replace(/\r$/, ''))
    .filter(line => line.startsWith(`${mark}:`))
    .map(line => line.slice(mark.length + 1))
}

/**
 * Run a script under a login bash (or a clean one, see above) with these arguments (`$1`…), each a job id, a word of ours or empty. The script
 * travels as base64, as the shell's driver does (hpc-shell-driver.ts): no quoting rule of the user's login shell
 * (bash, zsh or tcsh) can change it.
 */
export async function runScript(
  client: Client,
  script: string,
  args: readonly string[],
  timeoutMs: number,
  maxBytes = 2 * 1024 * 1024
): Promise<HpcExecResult | null> {
  const encoded = Buffer.from(script, 'utf8').toString('base64')
  const words = args.map(arg => (arg === '' ? "''" : arg))
  const slurm = await foundHpcSlurm(client)

  const line = slurm
    ? cleanBash(slurm.environment, `${slurmNames(slurm)}\n${script}`, words)
    : [`bash -lc 'eval "$(echo ${encoded} | base64 -d)"' athena`, ...words].join(' ')

  try {
    return await hpcExec(client, line, { maxBytes, timeoutMs })
  } catch {
    // The command could not be started: the connection went.
    return null
  }
}

const QUEUE_FIELDS = ['%A', '%i', '%u', '%T', '%P', '%M', '%l', '%C', '%m', '%R', '%k']

/** The most folders of each kind whose links are followed, and the longest one. */
const MAX_RESOLVED = 200
const MAX_FOLDER = 4096

/** What more is read of each job, before its name. */
interface QueueMore {
  detail: boolean
  folders: boolean
}

const queueFormat = ({ detail, folders }: QueueMore, mark: string): string =>
  [
    ...QUEUE_FIELDS,
    ...(detail ? ['%a', '%D'] : []),
    ...(folders ? ['%V'] : []),
    `%j${folders ? `${mark}:in:%Z${mark}:end` : ''}`
  ].join(SEP)

/** The jobs' lines. With folders a job goes on until its end mark: its name and its folder may hold a line break. */
function queueRecords(lines: readonly string[], folders: boolean, mark: string): string[] {
  return folders ? lines.join('\n').split(new RegExp(`${mark}:end(?:\\n|$)`)).slice(0, -1) : [...lines]
}

/**
 * Says where these folders and the jobs' really are. The shell does it itself, and starts no program for a folder. One
 * whose path holds a line break is left as it is written.
 */
const followLinks = (folders: readonly string[], mark: string): string[] => [
  `at() { case $1 in /*) builtin cd -P -- "$1" 2>/dev/null || return ;; *) return ;; esac`,
  `  case $1$PWD in *$'\\n'*) ;; *) printf '%s\\n' "${mark}:of:$1" "${mark}:is:$PWD" ;; esac; }`,
  ...folders
    .filter(folder => folder.length <= MAX_FOLDER)
    .slice(0, MAX_RESOLVED)
    .map(folder => `at ${shellQuote(folder)}`),
  `printf '%s\\n' "$q" | LC_ALL=C sed -n 's/^.*${mark}:in:\\(.*\\)${mark}:end$/\\1/p' | LC_ALL=C sort -u |`,
  `  head -n ${MAX_RESOLVED} | while IFS= read -r f; do at "$f"; done`
]

const ACCOUNTING_BASE = 'JobID,User,State,ExitCode,Elapsed,Timelimit,ReqCPUS,ReqMem,MaxRSS,TotalCPU,Partition,Start,End'
const ACCOUNTING_FIELDS = `${ACCOUNTING_BASE},JobName`
const ACCOUNTING_FIELDS_DETAIL = `${ACCOUNTING_BASE},Account,NNodes,JobName`

/** `1.5G` and the like, in bytes; 0 when it is not one. */
export function hpcMemoryBytes(text: string): number {
  const match = /^(\d+(?:\.\d+)?)([KMGTP]?)/i.exec(text.trim())

  if (!match) {
    return 0
  }

  const power = ' KMGTP'.indexOf((match[2] || ' ').toUpperCase())

  return Number(match[1]) * 1024 ** Math.max(power, 0)
}

function queueLine(
  line: string,
  user: string,
  { clock, detail, folders, mark }: { clock?: number; mark: string } & QueueMore
): HpcQueuedJob | null {
  const parts = line.split(SEP)
  // Where the name starts: after the account, the nodes and the time when they were asked for.
  const nameAt = QUEUE_FIELDS.length + (detail ? 2 : 0) + (folders ? 1 : 0)
  const jobId = /^[1-9]\d*/.exec(parts[1] ?? '')?.[0]

  if (parts.length < nameAt + 1 || parts[2] !== user || !jobId) {
    return null
  }

  const [, id, , state, partition, elapsed, timeLimit, cpus, memory, reason, comment] = parts
  const last = parts.slice(nameAt).join(SEP)
  const nameEnds = folders ? last.lastIndexOf(`${mark}:in:`) : -1
  const folder = nameEnds < 0 ? '' : last.slice(nameEnds + mark.length + 4)
  const submitted = folders ? clusterTime(field(parts[nameAt - 1])) : null

  return {
    comment: field(comment) === '(null)' ? '' : field(comment),
    cpus: field(cpus),
    elapsed: field(elapsed),
    id: field(id),
    jobId,
    memory: field(memory),
    name: field(nameEnds < 0 ? last : last.slice(0, nameEnds)),
    ...(detail ? { account: field(parts[11]), nodes: field(parts[12]) } : {}),
    // Whole, and as it is: a folder's name may end in a space.
    ...(folders ? { folder: folder.startsWith('/') && folder.length <= MAX_FOLDER ? folder : '' } : {}),
    ...(submitted === null || clock === undefined ? {} : { submittedAt: submitted + clock }),
    partition: field(partition),
    reason: field(reason),
    state: field(state),
    timeLimit: field(timeLimit)
  }
}

/** What `followLinks` said: each folder's line, and after it where that is. */
function resolvedFolders(lines: readonly string[]): ReadonlyMap<string, string> {
  return new Map(
    lines.flatMap((line, at) =>
      line.startsWith('of:') && lines[at + 1]?.startsWith('is:') ? [[line.slice(3), lines[at + 1]!.slice(3)] as const] : []
    )
  )
}

/** The accounting's lines, a job and its steps, as one entry per job (or task), newest first. */
function accountingLines(lines: readonly string[], user: string, detail: boolean): HpcAccountedJob[] {
  const jobs = new Map<string, HpcAccountedJob>()
  const steps: [string, string][] = []
  const nameAt = detail ? 15 : 13

  for (const line of lines) {
    const parts = line.split(SEP)

    if (parts.length < nameAt + 1) {
      continue
    }

    const [
      id = '',
      owner,
      state,
      exitCode,
      elapsed,
      timeLimit,
      cpus,
      memory,
      maxMemory,
      cpuTime,
      partition,
      start,
      end
    ] = parts

    // The tasks that never started have no steps; their list may have dots, where Slurm cut it.
    const dot = id.includes('[') ? -1 : id.indexOf('.')

    if (dot > 0) {
      // A step (`1234.batch`): its user is empty; what it used is the job's.
      steps.push([id.slice(0, dot), field(maxMemory)])

      continue
    }

    if (owner !== user || !ACCOUNTED_ID.test(id)) {
      continue
    }

    jobs.set(id, {
      cpuTime: field(cpuTime),
      cpus: field(cpus),
      elapsed: field(elapsed),
      end: field(end),
      exitCode: field(exitCode),
      id,
      jobId: id.split('_')[0]!,
      maxMemory: field(maxMemory),
      memory: field(memory),
      name: field(parts.slice(nameAt).join(SEP)),
      ...(detail ? { account: field(parts[13]), nodes: field(parts[14]) } : {}),
      partition: field(partition),
      start: field(start),
      state: field(state).split(' ')[0] ?? '',
      timeLimit: field(timeLimit)
    })
  }

  for (const [id, used] of steps) {
    const job = jobs.get(id)

    if (job && hpcMemoryBytes(used) > hpcMemoryBytes(job.maxMemory)) {
      job.maxMemory = used
    }
  }

  return [...jobs.values()].reverse()
}

/**
 * The signed-in user's jobs in the queue and, when asked, in the accounting. Never another user's: the cluster
 * names the user (`id -un`), Slurm filters by it, and main drops any line of another.
 */
export async function readHpcJobs(client: Client, ask: HpcJobsAsk): Promise<HpcJobsRead | HpcQueueFailure> {
  const mark = `athena-${randomBytes(8).toString('hex')}`
  const accounting = ask.accounting
  const more = { detail: ask.detail === true, folders: ask.folders !== undefined }
  const { detail } = more
  const ids = accounting && 'jobIds' in accounting ? accounting.jobIds.filter(id => HPC_JOB_ID.test(id)) : []

  if (ids.length > HPC_QUEUE_MAX_IDS) {
    return 'failed'
  }

  // `$1` is the accounting's window (`now-7days`) or empty; the job ids follow.
  const script = [
    `S=$(printf '\\037')`,
    `me=$(id -un) || exit 0`,
    `echo "${mark}:me:$me"`,
    ...(accounting || ask.folders ? [`echo "${mark}:now:$(date +%Y-%m-%dT%H:%M:%S)"`] : []),
    `if q=$(squeue -h -u "$me" -o ${shellQuote(queueFormat(more, mark))} 2>/dev/null); then`,
    `  echo ${mark}:queue:up; [ -z "$q" ] || printf '%s\\n' "$q" | sed 's/^/${mark}:q:/'; echo ${mark}:queue:end`,
    `else echo ${mark}:queue:down; fi`,
    ...(accounting
      ? [
          `w=$1; shift`,
          `if [ -n "$w" ]; then set -- -S "$w"; else j=$(printf '%s,' "$@"); set -- -j "\${j%,}"; fi`,
          // The list of an array's tasks is not cut.
          `if a=$(SLURM_BITSTR_LEN=0 sacct -n -P --delimiter="$S" -u "$me" "$@" -o ${detail ? ACCOUNTING_FIELDS_DETAIL : ACCOUNTING_FIELDS} 2>/dev/null); then`,
          `  echo ${mark}:acct:up; [ -z "$a" ] || printf '%s\\n' "$a" | sed 's/^/${mark}:a:/'; echo ${mark}:acct:end`,
          `else echo ${mark}:acct:down; fi`
        ]
      : []),
    ...(ask.folders ? [`echo ${mark}:read`, ...followLinks(ask.folders, mark)] : [])
  ].join('\n')

  const args = accounting ? ('days' in accounting ? [`now-${Math.round(accounting.days)}days`] : ['', ...ids]) : []

  if (accounting && 'jobIds' in accounting && ids.length === 0) {
    // Nothing to ask the accounting about: the queue only.
    return readHpcJobs(client, { detail, folders: ask.folders, timeoutMs: ask.timeoutMs }).then(read =>
      typeof read === 'string' ? read : { ...read, accounting: [] }
    )
  }

  // Before the read, so a job never seems to have ended later than it did.
  const before = Date.now()
  const result = await runScript(client, script, args, ask.timeoutMs, READ_MAX_BYTES)

  if (!result) {
    return 'unreachable'
  }

  const lines = marked(result, mark)
  const now = clusterTime(lines.find(line => line.startsWith('now:'))?.slice(4) ?? '')
  const user = lines.find(line => line.startsWith('me:'))?.slice(3) ?? ''

  // What was read is an answer when only a folder's file system hangs.
  const enough = lines.includes('read') || (ask.queueAlone && lines.includes('queue:end'))

  // Part of the queue is worse than none: a job that is not in it would be over.
  if (user === '' || (result.timedOut && !enough) || (lines.includes('queue:up') && !lines.includes('queue:end'))) {
    return 'failed'
  }

  const clock = now === null ? {} : { clock: before - now }
  const queued = lines.filter(line => line.startsWith('q:')).map(line => line.slice(2))

  const queue = lines.includes('queue:up')
    ? queueRecords(queued, more.folders, mark)
        .map(line => queueLine(line, user, { ...clock, ...more, mark }))
        .filter((job): job is HpcQueuedJob => job !== null)
    : null

  const accounted =
    accounting && lines.includes('acct:end')
      ? accountingLines(
          lines.filter(line => line.startsWith('a:')).map(line => line.slice(2)),
          user,
          detail
        )
      : null

  return { accounting: accounted, ...clock, queue, ...(ask.folders ? { resolved: resolvedFolders(lines) } : {}), user }
}

/** The jobs of the runs that were asked for, by the token of the run. Null: that part of Slurm did not answer. */
export interface HpcTokenJobs {
  accounting: null | ReadonlyMap<string, string>
  queue: null | ReadonlyMap<string, string>
}

/**
 * The signed-in user's jobs whose comment or submit line has one of these tokens (16 hex characters each), in the queue
 * and in the accounting of the last `days` days. For an array it is the array's id. An accounting that hangs does not take
 * the queue's answer with it, and one that was cut is none.
 */
export async function findHpcJobsByToken(
  client: Client,
  tokens: readonly string[],
  ask: { days: number; timeoutMs: number }
): Promise<HpcQueueFailure | HpcTokenJobs> {
  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    `S=$(printf '\\037')`,
    `me=$(id -un) || exit 0`,
    `echo ${mark}:me`,
    `w=$1; shift`,
    // One line of each: the tasks of an array have its token too.
    `each() { for t; do printf '%s\\n' "$rows" | grep -F -m 1 -- "$t" | sed "s/^/${mark}:$from:$t:/"; done; echo ${mark}:$from:end; }`,
    `if rows=$(squeue -h -u "$me" -o "%i$S%k" 2>/dev/null); then from=q; each "$@"; fi`,
    `known=$(sacct --helpformat 2>/dev/null); fields=JobID`,
    `for f in Comment SubmitLine; do case $known in *"$f"*) fields=$fields,$f ;; esac; done`,
    `if rows=$(sacct -n -X -P --delimiter="$S" -u "$me" -S "$w" -o "$fields" 2>/dev/null); then`,
    `  from=a; each "$@"; fi`
  ].join('\n')

  const result = await runScript(client, script, [`now-${Math.round(ask.days)}days`, ...tokens], ask.timeoutMs)

  if (!result) {
    return 'unreachable'
  }

  const lines = marked(result, mark)

  const found = (from: 'a' | 'q'): null | ReadonlyMap<string, string> =>
    lines.includes(`${from}:end`)
      ? new Map(
          lines
            .map(line => new RegExp(`^${from}:([0-9a-f]+):([1-9]\\d*)(?:_[^${SEP}]*)?${SEP}`).exec(line))
            .filter(match => match !== null)
            .map(match => [match[1]!, match[2]!])
        )
      : null

  return lines.includes('me') ? { accounting: found('a'), queue: found('q') } : 'failed'
}

/** How one cancel went. */
export type HpcCancelOutcome =
  | { outcome: 'cancelled' }
  /** Slurm refused: its words. */
  | { message: string; outcome: 'failed' }
  /** No longer in the queue: it ended, in this state (empty when the accounting did not say). */
  | { outcome: 'ended'; state: string }
  /** Neither in the queue nor in the accounting. */
  | { outcome: 'not_found' }
  /** The job is another user's. Nothing was done. */
  | { outcome: 'other_user' }
  | { outcome: 'slurm_unavailable' }

/**
 * Cancel one job of the signed-in user's: `scancel` runs only when every line the queue has for the id is the
 * user's. A job that is no longer queued is looked up in the accounting, to say whose it was and how it ended.
 */
export async function cancelHpcJob(
  client: Client,
  jobId: string,
  timeoutMs: number
): Promise<HpcCancelOutcome | HpcQueueFailure> {
  if (!HPC_JOB_ID.test(jobId)) {
    return 'failed'
  }

  if (!(await readyForSlurm(client))) {
    return 'unreachable'
  }

  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    `S=$(printf '\\037')`,
    `me=$(id -un) || exit 0`,
    `echo ${mark}:me`,
    `command -v squeue >/dev/null 2>&1 || { echo ${mark}:down; exit 0; }`,
    `q=$(squeue -h -j "$1" -o "%u" 2>/dev/null)`,
    `if [ -n "$q" ]; then`,
    `  if printf '%s\\n' "$q" | grep -qvxF -- "$me"; then echo ${mark}:other; exit 0; fi`,
    `  if out=$(scancel -- "$1" 2>&1); then echo ${mark}:cancelled; else echo ${mark}:failed`,
    `    printf '%s\\n' "$out" | sed 's/^/${mark}:said:/'; fi`,
    `  exit 0`,
    `fi`,
    `a=$(sacct -n -X -P --delimiter="$S" -j "$1" -o User,State 2>/dev/null | head -n 1)`,
    `[ -n "$a" ] || { echo ${mark}:unknown; exit 0; }`,
    `[ "\${a%%"$S"*}" = "$me" ] || { echo ${mark}:other; exit 0; }`,
    `echo "${mark}:ended:\${a#*"$S"}"`
  ].join('\n')

  const result = await runScript(client, script, [jobId], timeoutMs)

  if (!result) {
    return 'unreachable'
  }

  const lines = marked(result, mark)

  if (!lines.includes('me') || result.timedOut) {
    return 'failed'
  }

  if (lines.includes('down')) {
    return { outcome: 'slurm_unavailable' }
  }

  if (lines.includes('other')) {
    return { outcome: 'other_user' }
  }

  if (lines.includes('cancelled')) {
    return { outcome: 'cancelled' }
  }

  if (lines.includes('failed')) {
    const said = lines
      .filter(line => line.startsWith('said:'))
      .map(line => line.slice(5))
      .join('\n')
      .trim()

    return { message: said.slice(0, 2000), outcome: 'failed' }
  }

  const ended = lines.find(line => line.startsWith('ended:'))

  if (ended !== undefined) {
    return { outcome: 'ended', state: field(ended.slice(6)).split(' ')[0] ?? '' }
  }

  return lines.includes('unknown') ? { outcome: 'not_found' } : 'failed'
}

/**
 * Cancel these jobs of the signed-in user's, each as `cancelHpcJob` would, in one step: answers the ids Slurm
 * cancelled. An id whose queue lines are not all the user's is not cancelled.
 */
export async function cancelHpcJobs(
  client: Client,
  jobIds: readonly string[],
  timeoutMs: number
): Promise<HpcQueueFailure | { cancelled: string[]; failed: string[] }> {
  const ids = [...new Set(jobIds)].filter(id => HPC_JOB_ID.test(id))

  if (ids.length === 0) {
    return { cancelled: [], failed: [] }
  }

  if (ids.length > HPC_QUEUE_MAX_IDS) {
    return 'failed'
  }

  if (!(await readyForSlurm(client))) {
    return 'unreachable'
  }

  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    `me=$(id -un) || exit 0`,
    `echo ${mark}:me`,
    `for id; do`,
    `  q=$(squeue -h -j "$id" -o "%u" 2>/dev/null)`,
    `  if [ -z "$q" ] || printf '%s\\n' "$q" | grep -qvxF -- "$me"; then echo "${mark}:fail:$id"; continue; fi`,
    `  if scancel -- "$id" >/dev/null 2>&1; then echo "${mark}:ok:$id"; else echo "${mark}:fail:$id"; fi`,
    `done`
  ].join('\n')

  const result = await runScript(client, script, ids, timeoutMs)

  if (!result) {
    return 'unreachable'
  }

  const lines = marked(result, mark)

  if (!lines.includes('me')) {
    return 'failed'
  }

  const cancelled = lines.filter(line => line.startsWith('ok:')).map(line => line.slice(3))

  return { cancelled, failed: ids.filter(id => !cancelled.includes(id)) }
}

/** The path one line of `scontrol show job -o` gives a name (`StdOut`); null when it gives no full path. */
function pathOf(line: string | undefined, name: 'StdOut' | 'WorkDir'): null | string {
  // The value runs to the next ` Name=` of the one-line form, so a path with a space is read whole.
  const match = line ? new RegExp(` ${name}=(.+?)(?= [A-Za-z]+=|$)`).exec(` ${line}`) : null
  const value = match?.[1]?.trim() ?? ''

  return value.startsWith('/') && value.length <= 4096 ? value : null
}

/** Where a job works, as Slurm says it; null for what it did not say. */
export interface HpcJobPlaces {
  /** The folder the job runs in (`WorkDir`): the one `sbatch` was run from, unless the script names another. */
  folder: null | string
  /** The file it writes its output to (`StdOut`). */
  output: null | string
}

/** The folder a job runs in and the file it writes to, in one step (`scontrol show job`). */
export async function hpcJobPlaces(client: Client, jobId: string, timeoutMs: number): Promise<HpcJobPlaces> {
  if (!HPC_JOB_ID.test(jobId)) {
    return { folder: null, output: null }
  }

  const mark = `athena-${randomBytes(8).toString('hex')}`
  const script = `o=$(scontrol show job -o "$1" 2>/dev/null) && printf '%s\\n' "$o" | sed 's/^/${mark}:/'`
  const result = await runScript(client, script, [jobId], timeoutMs)

  const line = result ? marked(result, mark)[0] : undefined

  return { folder: pathOf(line, 'WorkDir'), output: pathOf(line, 'StdOut') }
}

/** Whose a job is, as the cluster says it. */
export type HpcJobOwner =
  /** The signed-in user's. `output`: the file Slurm names for its output while it knows the job, else null. */
  | { output: null | string; owner: 'user' }
  /** Another user's. */
  | { owner: 'other_user' }
  /** Neither in the queue nor in the accounting. */
  | { owner: 'not_found' }
  | { owner: 'slurm_unavailable' }

/**
 * Whether a job is the signed-in user's, checked on the cluster as `cancelHpcJob` checks it: every line the queue
 * has for the id is the user's, or the accounting says the job was. Nothing is changed. For a job of the user's
 * that Slurm still knows, the same step reads where its output goes (F20 slice 07).
 */
export async function hpcJobOwner(
  client: Client,
  jobId: string,
  timeoutMs: number
): Promise<HpcJobOwner | HpcQueueFailure> {
  if (!HPC_JOB_ID.test(jobId)) {
    return 'failed'
  }

  const mark = `athena-${randomBytes(8).toString('hex')}`

  const script = [
    `S=$(printf '\\037')`,
    `me=$(id -un) || exit 0`,
    `echo ${mark}:me`,
    `command -v squeue >/dev/null 2>&1 || { echo ${mark}:down; exit 0; }`,
    `q=$(squeue -h -j "$1" -o "%u" 2>/dev/null)`,
    `if [ -n "$q" ]; then`,
    `  if printf '%s\\n' "$q" | grep -qvxF -- "$me"; then echo ${mark}:other; exit 0; fi`,
    `  echo ${mark}:mine`,
    `  o=$(scontrol show job -o "$1" 2>/dev/null) && printf '%s\\n' "$o" | head -n 1 | sed 's/^/${mark}:job:/'`,
    `  exit 0`,
    `fi`,
    `a=$(sacct -n -X -P --delimiter="$S" -j "$1" -o User,State 2>/dev/null | head -n 1)`,
    `[ -n "$a" ] || { echo ${mark}:unknown; exit 0; }`,
    `[ "\${a%%"$S"*}" = "$me" ] || { echo ${mark}:other; exit 0; }`,
    `echo ${mark}:mine`
  ].join('\n')

  const result = await runScript(client, script, [jobId], timeoutMs)

  if (!result) {
    return 'unreachable'
  }

  const lines = marked(result, mark)

  if (!lines.includes('me') || result.timedOut) {
    return 'failed'
  }

  if (lines.includes('down')) {
    return { owner: 'slurm_unavailable' }
  }

  if (lines.includes('other')) {
    return { owner: 'other_user' }
  }

  if (lines.includes('mine')) {
    return { output: pathOf(lines.find(line => line.startsWith('job:'))?.slice(4), 'StdOut'), owner: 'user' }
  }

  return lines.includes('unknown') ? { owner: 'not_found' } : 'failed'
}
