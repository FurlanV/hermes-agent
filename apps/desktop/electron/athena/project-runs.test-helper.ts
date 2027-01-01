// Test helper (F39 slices 01 and 02): the whole of main's HPC side as it is installed (hpc-socket.ts), on a login node that
// runs real commands in a throwaway home (hpc-shell.test-helper.ts) with a small stand-in Slurm on its PATH:
//
// - `sbatch` puts a job in the queue with its comment, `scancel` takes it out, and the test says how one ends (`end`);
// - `restart` kills the app and starts the next one on the same node: the one that was killed reaches nothing more, and
//   the next one finds its files as they were at that moment.
//
// Nothing here leaves 127.0.0.1. POSIX only.

import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import type { HpcSessionField } from './hpc-agent-session-types'
import { acceptSession, fakeAthenaWindow } from './hpc-agent-session.test-helper'
import type { HpcCluster } from './hpc-cluster'
import type { HpcCredentialCipher } from './hpc-credential'
import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import { type HpcJobsTimings, type HpcKeptJob, keepHpcJob } from './hpc-jobs'
import { saveHpcSession } from './hpc-saved-sessions'
import {
  launchShellCluster,
  realHomeTouched,
  SHELL_PASSWORD,
  SHELL_USER,
  type ShellHarness,
  startShellHarness
} from './hpc-shell.test-helper'
import type { HpcSlurmTrust } from './hpc-slurm-programs'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'
import { PROJECT_NOTE_KEY_FILE } from './project-note'
import type { RunStop } from './project-run-dev'
import {
  PROJECT_RUN_CHANNELS,
  type ProjectRun,
  type ProjectRunCancelResult,
  type ProjectRunCandidatesResult,
  type ProjectRunLogResult,
  type ProjectRunSettle,
  type ProjectRunSettleResult,
  type ProjectRunSubmitResult,
  type ProjectRunView
} from './project-run-types'
import { type ProjectRunTimings, readProjectRuns } from './project-runs'

export const posix = process.platform !== 'win32'
export const ME = userInfo().username
export const S = '\u001f'
export const DAY = 86_400_000
export const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

/** Each program reads its settings where the variable says, as Slurm's do, and does nothing when no file is there. */
const SETTINGS = String.raw`if [ -n "$SLURM_CONF" ] && [ ! -e "$SLURM_CONF" ]; then
  echo "${"$"}{0##*/}: error: s_p_parse_file: unable to status file $SLURM_CONF: No such file or directory" >&2; exit 1
fi
`

/**
 * `sbatch`: each call is a block of `sbatch.log`, the folder it ran in and its arguments. A job of 999 GB is refused by
 * `--test-only`; `sbatch.fail` makes the real one fail, `sbatch.odd` makes it say no id, and `sbatch.slow` makes it slow.
 * `sbatch.timeout`: the job is in the queue, and `sbatch` says that Slurm did not answer in time. `sbatch.dies` ends the
 * shell that called it, with nothing it could write down any more, once the job is in the queue; with `before` in the
 * file, before that. `env.<id>` is the environment the job gets, as `--export-file` or `sbatch` has it. `sbatch.says`: its words when it fails. `sbatch.waits`: it tries until that is gone.
 *
 * As Slurm's, it reads the script it is given by its path, or else its input: `script.<id>` has those bytes, and `name.<id>` what
 * the job is called: by `--job-name`, by the script itself, by the script's file name, or `sbatch`.
 *
 * `--test-only` says what the job would get, as Slurm's does: its processors, or those of `sbatch.procs`, in its partition.
 * With `sbatch.mute` it says nothing.
 *
 * With `user_defaults` in `slurm.plugins` it takes more options from `.slurm/defaults`, as Slurm's plugin does: in the home of the
 * user's id, whatever `HOME` says.
 */
export const SBATCH = String.raw`#!/bin/bash
home=${"$"}{0%/bin/*}
if grep -qs user_defaults "$home/slurm.plugins"; then
  while IFS=: read -r _ _ option; do set -- "--$option" "$@"; done < <(cat "$home/.slurm/defaults" 2>/dev/null)
fi
# Written at once: two chats may ask at the same time.
${SETTINGS}cat <<< "$(printf '%s\n' "--- $PWD" "$@")" >> "$HOME/sbatch.log"
comment='(null)'
dies() { [ -n "$file" ] || kill -9 "$above"; kill -9 "$PPID"; exit 1; }
for a in "$@"; do case $a in --test-only) test=1 ;; --export-file=*) from=${"$"}{a#--export-file=} ;; --mem=999G) big=1 ;; --cpus-per-task=*) cpus=${"$"}{a#*=} ;; --ntasks=*) tasks=${"$"}{a#*=} ;; --partition=*) part=${"$"}{a#*=} ;; --comment=*) comment=${"$"}{a#--comment=} ;; --job-name=*) name=${"$"}{a#--job-name=} ;; -*) ;; *) file=$a ;; esac; done
if [ -n "$big" ]; then echo "sbatch: error: Memory specification can not be satisfied" >&2; exit 1; fi
if [ -n "$test" ]; then
  [ -e "$HOME/sbatch.mute" ] || echo "sbatch: Job 99 to start at 2030-01-01T08:00:00 using $(cat "$HOME/sbatch.procs" 2>/dev/null || echo $(( ${"$"}{cpus:-1} * ${"$"}{tasks:-1} ))) processors on nodes n1 in partition ${"$"}{part:-short}" >&2
  exit 0
fi
# The shell that submits is one further up when it hands the script over.
[ -n "$file" ] || above=$(ps -o ppid= -p "$PPID")
got=$(mktemp "$HOME/script.XXXXXX"); cat -- "${"$"}{file:--}" > "$got"
[ -n "$name" ] || name=$(sed -nE 's/^#SBATCH (-J *|--job-name[= ])([^ ]*).*/\2/p' "$got" | tail -n 1)
[ -n "$name" ] || name=${"$"}{file##*/}
[ -e "$HOME/sbatch.slow" ] && sleep 1
while [ -e "$HOME/sbatch.waits" ]; do sleep 0.05; done
if [ -e "$HOME/sbatch.fail" ]; then cat "$HOME/sbatch.says" 2>/dev/null || echo "sbatch: error: Invalid account"; exit 1; fi >&2
if [ -e "$HOME/sbatch.odd" ]; then echo "submitted, I think"; exit 0; fi
if grep -qs before "$HOME/sbatch.dies"; then dies; fi
until mkdir "$HOME/sbatch.lock" 2>/dev/null; do sleep 0.01; done
n=$(( $(cat "$HOME/sbatch.n" 2>/dev/null || echo 1000) + 1 ))
echo "$n" > "$HOME/sbatch.n"; rmdir "$HOME/sbatch.lock"; pwd -P > "$HOME/workdir.$n"
mv "$got" "$HOME/script.$n"; echo "${"$"}{name:-sbatch}" > "$HOME/name.$n"
date +%Y-%m-%dT%H:%M:%S > "$HOME/submitted.$n"
if [ -n "$from" ]; then cat <&"$from"; else env -0; fi > "$HOME/env.$n"
S=$(printf '\037')
echo "$n$S$n$S$(id -un)$S""PENDING$S""short$S""0:00$S""1:00:00$S""1$S""1G$S(None)$S$comment$S""lab_a$S""1$S""job" >> "$HOME/squeue.txt"
if [ -e "$HOME/sbatch.dies" ]; then dies; fi
if [ -e "$HOME/sbatch.timeout" ]; then
  { cat "$HOME/sbatch.says" 2>/dev/null || echo "sbatch: error: Batch job submission failed: Socket timed out on send/recv operation"; } >&2; exit 1
fi
echo "$n"
`

/**
 * `squeue`: the lines of `squeue.txt`, filtered by `-u` and `-j`; without the account and the nodes unless asked; the id
 * and the comment alone when only they are. A job's folder and when it was submitted are those of `workdir.<id>` and
 * `submitted.<id>`; `\\n` in its name is a line break. It does not answer while `squeue.down` is there, or `squeue.hangs`.
 */
export const SQUEUE = String.raw`#!/bin/bash
${SETTINGS}echo "squeue $*" >> "$HOME/slurm.log"
[ -e "$HOME/squeue.down" ] && exit 1
[ -e "$HOME/squeue.hangs" ] && exec sleep 5
u=; j=; f=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) f=$2; shift ;; esac; shift; done
[ -f "$HOME/squeue.txt" ] || exit 0
awk -F "$(printf '\037')" -v OFS="$(printf '\037')" -v u="$u" -v j="$j" -v f="$f" '
  { base = $2; sub(/_.*/, "", base) }
  (u != "" && $3 != u) || (j != "" && base != j) { next }
  f == "%u" { print $3; next }
  f ~ /^%i.%k$/ { print $2, $11; next }
  f ~ /%Z/ {
    split(f, literal, /%[jZ]/); at = ""; when = "N/A"; gsub(/\\n/, "\n", $14)
    while ((getline line < (ENVIRON["HOME"] "/workdir." base)) > 0) at = at (at == "" ? "" : "\n") line
    getline when < (ENVIRON["HOME"] "/submitted." base)
    print $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, when, $14 literal[2] at literal[3]; next
  }
  f !~ /%a/ { print $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $14; next }
  { print }' "$HOME/squeue.txt"
`

/**
 * `sacct`: the lines of `sacct.txt`, a job's steps with it, as `squeue` above. `--helpformat` says the fields of
 * `sacct.fields`; the comments and the submit lines are the file `sacct.lines`. It does not answer while `sacct.down` or
 * `sacct.hangs` is there.
 */
export const SACCT = String.raw`#!/bin/bash
${SETTINGS}echo "sacct $*" >> "$HOME/slurm.log"
[ -e "$HOME/sacct.down" ] && exit 1
[ -e "$HOME/sacct.hangs" ] && exec sleep 5
if [ "$1" = --helpformat ]; then echo "JobID User State"; cat "$HOME/sacct.fields" 2>/dev/null; exit 0; fi
j=; o=
while [ $# -gt 0 ]; do case $1 in -u|-S) shift ;; -j) j=$2; shift ;; -o) o=$2; shift ;; esac; shift; done
case $o in JobID | JobID,Comment* | JobID,SubmitLine) cat "$HOME/sacct.lines" 2>/dev/null; exit 0 ;; esac
[ -f "$HOME/sacct.txt" ] || exit 0
awk -F "$(printf '\037')" -v OFS="$(printf '\037')" -v j=",$j," -v o="$o" '
  { id = $1; sub(/[._].*/, "", id) }
  j != ",," && index(j, "," id ",") == 0 { next }
  o == "User,State" { print $2, $3; next }
  o !~ /Account/ { print $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $16; next }
  { print }' "$HOME/sacct.txt"
`

export const SCANCEL = String.raw`#!/bin/bash
${SETTINGS}echo "scancel $*" >> "$HOME/slurm.log"
[ -e "$HOME/scancel.fail" ] && exit 1
for id; do :; done
awk -F "$(printf '\037')" -v id="$id" '{ base = $2; sub(/_.*/, "", base) } $1 != id && base != id' "$HOME/squeue.txt" > "$HOME/squeue.new"; mv "$HOME/squeue.new" "$HOME/squeue.txt"
`

/**
 * `scontrol show job -o <id>`: where the job runs, which `sbatch` wrote down, and its output there. `show config`: the
 * plugins of `sbatch`, by `slurm.plugins`; an old Slurm (`slurm.old`) has no such line. It does not answer while
 * `scontrol.down` is there.
 */
export const SCONTROL = String.raw`#!/bin/bash
${SETTINGS}if [ "$*" = "show config" ]; then
  echo "scontrol $*" >> "$HOME/slurm.log"
  [ -e "$HOME/scontrol.down" ] && { echo "slurm_load_ctl_conf error: Unable to contact slurm controller (connect failure)" >&2; exit 1; }
  echo "Configuration data as of 2030-01-01T08:00:00"
  [ -e "$HOME/slurm.old" ] || echo "CliFilterPlugins        = $(cat "$HOME/slurm.plugins" 2>/dev/null || echo '(null)')"
  echo "ClusterName             = standin"; exit 0
fi
d=$(cat "$HOME/workdir.$4") || exit 1
echo "JobId=$4 JobName=job WorkDir=$d StdErr=$d/slurm-$4.out StdIn=/dev/null StdOut=$d/slurm-$4.out Power="
`

const closers: (() => unknown)[] = []

/** Closes what a test started, and checks that no test wrote into the real home. */
export function runsHooks(): void {
  let touchedBefore = false

  beforeAll(() => {
    touchedBefore = realHomeTouched()
  })

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) {
      await close()
    }

    setMainPolicySeams(null)
  })

  afterAll(() => {
    expect(realHomeTouched()).toBe(touchedBefore)
  })
}

/** A login node with the stand-in Slurm. */
export async function node(signedIn = true): Promise<ShellHarness> {
  const h = await startShellHarness({ profile: 'export PATH="$HOME/bin:$PATH"\n' })

  closers.push(() => h.close())
  mkdirSync(path.join(h.clusterHome, 'bin'))

  for (const [name, text] of Object.entries({ sacct: SACCT, sbatch: SBATCH, scancel: SCANCEL, scontrol: SCONTROL, squeue: SQUEUE })) {
    writeFileSync(path.join(h.clusterHome, 'bin', name), text)
    chmodSync(path.join(h.clusterHome, 'bin', name), 0o755)
  }

  if (signedIn) {
    h.setUp()
  } else {
    // Set up, with nothing to sign in with.
    h.cluster.save({ projectFolder: h.project, username: SHELL_USER })
  }

  return h
}

/** The folder of the stand-in Slurm. */
export const slurmFolder = (h: ShellHarness): string => path.join(realpathSync(h.clusterHome), 'bin')

/** The environment a job got. */
export const jobEnvironment = (h: ShellHarness, id: string): Record<string, string> =>
  Object.fromEntries(
    readFileSync(path.join(h.clusterHome, `env.${id}`), 'utf8')
      .split('\0')
      .filter(Boolean)
      .map(entry => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)])
  )

/** What Slurm was given as a job's script, and what it calls the job. */
export const jobScript = (h: ShellHarness, id: string): { bytes: Buffer; name: string } => ({
  bytes: readFileSync(path.join(h.clusterHome, `script.${id}`)),
  name: readFileSync(path.join(h.clusterHome, `name.${id}`), 'utf8').trimEnd()
})

/** The stand-in Slurm as a cluster's own: its folder is whoever's runs the tests, and its profile is not the user's. */
export function slurmTrust(h: ShellHarness): HpcSlurmTrust {
  const profile = path.join(h.home, 'cluster', 'profile')

  writeFileSync(profile, `export PATH="${slurmFolder(h)}:$PATH"\n`)

  return { owner: process.getuid!(), profile, top: slurmFolder(h) }
}

export const flag = (h: ShellHarness, name: string, on = true): void =>
  on ? writeFileSync(path.join(h.clusterHome, name), '') : rmSync(path.join(h.clusterHome, name))

/** The jobs `sbatch` was asked for, without those of `--test-only`. */
export function submissions(h: ShellHarness): { args: string[]; folder: string }[] {
  const file = path.join(h.clusterHome, 'sbatch.log')

  return (existsSync(file) ? readFileSync(file, 'utf8') : '')
    .split('--- ')
    .filter(Boolean)
    .map(block => {
      const [folder = '', ...args] = block.trimEnd().split('\n')

      return { args, folder }
    })
    .filter(({ args }) => !args.includes('--test-only'))
}

export const slurmCalls = (h: ShellHarness, program: string): string[] => {
  const file = path.join(h.clusterHome, 'slurm.log')

  return (existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []).filter(line => line.startsWith(program))
}

export const queueFile = (h: ShellHarness) => path.join(h.clusterHome, 'squeue.txt')

/** The job starts. */
export const start = (h: ShellHarness, id: string): void =>
  writeFileSync(
    queueFile(h),
    readFileSync(queueFile(h), 'utf8')
      .split('\n')
      .map(line => (line.startsWith(`${id}${S}`) ? line.replace('PENDING', 'RUNNING') : line))
      .join('\n')
  )

/** The job leaves the queue, and the accounting says how; `ended`: when, by the clock of the cluster. */
export function end(
  h: ShellHarness,
  id: string,
  state: string,
  used: { elapsed?: string; ended?: string; exit?: string; memory?: string } = {}
): void {
  const line = (job: string, user: string, memory: string) =>
    [job, user, state, used.exit ?? '0:0', used.elapsed ?? '00:04:00', '01:00:00', '1', '1G', memory, '00:03:00', 'short', 'a', used.ended ?? 'b', 'lab_a', '1', 'job']
      .join(S)
      .concat('\n')

  writeFileSync(
    queueFile(h),
    readFileSync(queueFile(h), 'utf8')
      .split('\n')
      .filter(entry => !entry.startsWith(`${id}${S}`))
      .join('\n')
  )
  appendFileSync(path.join(h.clusterHome, 'sacct.txt'), line(id, ME, '') + line(`${id}.batch`, '', used.memory ?? '900M'))
}

/** A job in the queue that was not submitted from here, in this folder of the cluster. */
export function byHand(
  h: ShellHarness,
  id: string,
  folder: string,
  more: { comment?: string; ids?: string[]; name?: string; state?: string; submitted?: Date | null; user?: string } = {}
): void {
  const { submitted = new Date() } = more
  const local = submitted && new Date(submitted.getTime() - submitted.getTimezoneOffset() * 60_000)

  writeFileSync(path.join(h.clusterHome, `workdir.${id}`), folder)
  writeFileSync(path.join(h.clusterHome, `submitted.${id}`), local ? local.toISOString().slice(0, 19) : 'N/A')

  // A task that runs has a number of its own beside the array's, as `%A` says it.
  const lines = (more.ids ?? [id]).map((task, at) =>
    [/_\d+$/.test(task) ? `${Number(id) + 7000 + at}` : id, task, more.user ?? ME, more.state ?? 'RUNNING', 'short', '1:00', '8:00:00', '4', '16G', '(None)', more.comment ?? '(null)', 'lab_a', '1', more.name ?? 'sweep']
      .join(S)
      .concat('\n')
  )

  appendFileSync(queueFile(h), lines.join(''))
}

/** One start of the app: its files, and its connection to the node. */
export interface Launch {
  athenaDir: string
  cluster: HpcCluster
}

export interface Setup {
  /** What seals the key of main's note (default: the system has no secret store). */
  cipher?: HpcCredentialCipher
  /** Check the route of each request, as main does (default: every model may ask). */
  checkModels?: boolean
  /** How long a question before a cancel waits for the user (project-asks.ts). */
  askWaitMs?: number
  /** More of the signed client config (default: nothing). */
  config?: Record<string, unknown>
  denied?: string[]
  features?: Record<string, 'off' | 'on'>
  jobTimings?: Partial<HpcJobsTimings>
  /** The start of the app (default: the harness's own). */
  launch?: Launch
  /** `hpc` of the signed client config beside what is below (default: nothing). */
  hpc?: Record<string, unknown>
  /** The highest level the admin allows (F39 slice 05; default: none stated). */
  maxLevel?: string
  /** The clock the projects' jobs are counted by (default: the computer's). */
  now?: () => number
  /** How often the watch of the jobs looks (default: every 100 ms). */
  paceMs?: number
  runStop?: RunStop
  runTimings?: Partial<ProjectRunTimings>
  signedIn?: boolean
  /** Which programs are Slurm's own (default: the stand-in's; null: as on a real cluster, where it has none). */
  slurmTrust?: HpcSlurmTrust | null
}

/** Main's HPC pieces as they are installed, with rows F19, F20 and F39 on, and a window. */
export async function main(h: ShellHarness, setup: Setup = {}) {
  const { athenaDir, cluster } = setup.launch ?? h
  const window = fakeAthenaWindow()
  const quit: (() => void)[] = []
  let features: Record<string, string> = { F19: 'on', F20: 'on', F39: 'on', ...setup.features }
  let denied = setup.denied ?? []
  let maxLevel = setup.maxLevel

  const config = () => ({
    ...bundled,
    ...setup.config,
    features: { ...(bundled.features as object), ...features },
    hpc: {
      denied_paths: denied,
      login_host: '127.0.0.1',
      login_port: h.node.port,
      ...setup.hpc,
      ...(maxLevel === undefined ? {} : { max_project_level: maxLevel })
    },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  })

  const source = new AthenaClientConfig({ athenaDir, bundledDefault: config() })
  const snapshot = () => ({ ...source.snapshot(), config: config() })

  applyMainPolicies(snapshot())

  const server = installAthenaHpcSocket({
    allWindows: window.allWindows,
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir,
    clientConfig: () => ({ snapshot }),
    askWaitMs: setup.askWaitMs,
    cluster,
    credentialCipher: setup.cipher,
    ipcMain: window.ipcMain,
    jobTimings: setup.jobTimings,
    log: line => h.log.push(line),
    modelAllowed: setup.checkModels ? undefined : everyModel,
    now: setup.now,
    runStop: setup.runStop,
    runTimings: setup.runTimings,
    slurmTrust: setup.slurmTrust === null ? undefined : (setup.slurmTrust ?? slurmTrust(h)),
    timings: { handshakeMs: 500, pingMs: 20 },
    watchTimings: { paceMs: setup.paceMs ?? 100 }
  })

  closers.push(() => quit.forEach(listener => listener()))

  if (features.F19 === 'on') {
    await vi.waitFor(() => expect(server.listening).toBe(true))
  }

  const invoke = (channel: string, payload?: unknown, event?: unknown) => window.invoke(channel, payload, event)

  return {
    athenaDir,
    candidates: (token: string) =>
      invoke(PROJECT_RUN_CHANNELS.candidates, { token }) as Promise<ProjectRunCandidatesResult>,
    cancel: (payload: unknown) => invoke(PROJECT_RUN_CHANNELS.cancel, payload) as Promise<ProjectRunCancelResult>,
    /** How often main told the window that the record changed. */
    changes: () => window.sent.filter(message => message.channel === PROJECT_RUN_CHANNELS.changed).length,
    /** Accept a session in a chat, as the user does. */
    chat: (chat: string, changes: Partial<Record<HpcSessionField, null | string>> = {}) =>
      acceptSession(readPointer(athenaDir), window, { account: 'lab_a', chat }, changes),
    /** The agent submits a job in a chat, and the user presses Submit in its dialog. */
    chatJob: async (chat: string, script: string, values: Record<string, unknown> = {}): Promise<string> => {
      const job = { memory: '1G', reason: 'A small test.', script, time: '1:00:00', ...values }
      const asked = request(readPointer(athenaDir), 'submit', { chat, ...job })

      const shown = await vi.waitFor(
        () => {
          const [open] = invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]

          expect(open).toBeDefined()

          return open!
        },
        { timeout: 15_000 }
      )

      invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })

      return ((await asked).result?.result as { job_id: string }).job_id
    },
    deny: (folder: string) => {
      denied = [folder]
    },
    invoke,
    cluster,
    log: (payload: unknown) => invoke(PROJECT_RUN_CHANNELS.log, payload) as Promise<ProjectRunLogResult>,
    /** The admin sets another highest level. */
    limit: (level: string | undefined) => {
      maxLevel = level
      applyMainPolicies(snapshot())
    },
    rows: (next: Record<string, 'off' | 'on'>) => {
      features = { ...features, ...next }
      applyMainPolicies(snapshot())
    },
    /** The app quits. */
    quit: () => quit.forEach(listener => listener()),
    runs: () => invoke(PROJECT_RUN_CHANNELS.runs) as ProjectRunView[],
    settle: (answer: ProjectRunSettle | unknown) =>
      invoke(PROJECT_RUN_CHANNELS.settle, answer) as Promise<ProjectRunSettleResult>,
    submit: (previous: string, values: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
      invoke(PROJECT_RUN_CHANNELS.submit, {
        item: 'w_00000001',
        previous,
        project: 'p_00000001',
        values,
        ...more
      }) as Promise<ProjectRunSubmitResult>,
    /** Wait until the run of a job is in this state. */
    until: (jobId: string, state: ProjectRun['state']) =>
      vi.waitFor(
        () => {
          const run = readProjectRuns(athenaDir).find(known => known.jobId === jobId)

          expect(run?.state).toBe(state)

          return run!
        },
        { timeout: 15_000 }
      ),
    window
  }
}

export type App = Awaited<ReturnType<typeof main>>

/** Kill the app: nothing of it is written, sent or asked any more. Answers its files as they were. */
export function kill(h: ShellHarness, app: App): string {
  const athenaDir = path.join(mkdtempSync(path.join(h.home, 'next-')), 'athena')

  mkdirSync(athenaDir)

  for (const name of readdirSync(app.athenaDir)) {
    const file = path.join(app.athenaDir, name)

    if ((name.endsWith('.json') || name === PROJECT_NOTE_KEY_FILE) && name !== 'hpc-socket.json' && statSync(file).isFile()) {
      copyFileSync(file, path.join(athenaDir, name))
    }
  }

  // Hermes's files of the projects and the chats, which a test may have.
  for (const name of ['projects.db', 'state.db']) {
    const file = path.join(path.dirname(app.athenaDir), name)

    if (existsSync(file)) {
      copyFileSync(file, path.join(path.dirname(athenaDir), name))
    }
  }

  // What the test's process still runs of it finds no connection, and waits for one for ever.
  Object.defineProperty(app.cluster, 'client', { value: null })
  app.cluster.signInQuietly = () => new Promise(() => {})
  app.cluster.stop()
  h.node.drop()
  app.quit()

  return athenaDir
}

/** The next start of the app on the files the last one left; signed in unless `signedIn: false`. */
export async function restart(h: ShellHarness, app: App, setup: Setup = {}): Promise<App> {
  const athenaDir = kill(h, app)
  const { cluster, sessions } = launchShellCluster({ athenaDir, log: h.log, node: h.node })

  closers.push(() => cluster.stop())

  const next = await main(h, { ...setup, launch: { athenaDir, cluster } })

  if (setup.signedIn !== false) {
    sessions.signIn.enter(SHELL_USER, SHELL_PASSWORD)
    expect(await cluster.signInQuietly()).toBeNull()
  }

  return next
}

/** A job script in the project folder; answers its path as the cluster resolves it. */
export function script(h: ShellHarness, name = 'job.sh', text = '#!/bin/bash\n#SBATCH --mem=100M\n./align.sh\n'): string {
  const file = path.join(h.project, name)

  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)

  return realpathSync(file)
}

/** A job an older Athena kept, which ended. */
export function kept(h: ShellHarness, id: string, more: Partial<HpcKeptJob> = {}): void {
  keepHpcJob(h.athenaDir, {
    asked: true,
    chat: 'a'.repeat(32),
    ended: { at: new Date().toISOString(), exitCode: '0:125', state: 'OUT_OF_MEMORY' },
    id,
    output: null,
    script: path.join(realpathSync(h.project), 'job.sh'),
    session: 'chat-1',
    submittedAt: new Date().toISOString(),
    told: true,
    values: { account: 'lab_a', cpus_per_task: 1, gpus: 0, memory: '1G', partition: null, tasks: 1, time: '01:00:00' },
    ...more
  })
}

/** The session the user last accepted in the project folder. */
export const saved = (h: ShellHarness, more: { environmentSetup?: string; workingDirectory?: string; writeFolders?: string[] } = {}) =>
  saveHpcSession(h.athenaDir, {
    account: 'lab_a',
    environmentSetup: '',
    partition: null,
    workingDirectory: h.project,
    writeFolders: [],
    ...more
  })

/** Main with one job of before that ran out of memory, its script there and a saved session for it. */
export async function stopped(setup: Setup = {}) {
  const h = await node(setup.signedIn)
  const file = script(h)

  kept(h, '900')
  saved(h)

  const app = await main(h, setup)

  return { app, file, h, token: setup.features?.F39 === 'off' ? '' : app.runs()[0]!.token }
}

