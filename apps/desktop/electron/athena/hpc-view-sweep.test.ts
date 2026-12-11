// F20 slice 12: the leak sweep over what "HPC see and steer" added. The user signs in with a marker password, in an
// Athena window, and every channel of row F20 is used with the marker where it can be met:
// - in the text of a command the agent runs (the sessions list names the running command);
// - in a job's name, in the queue and in the accounting, in a job's output file, and in what `scancel` says;
// - in the name and the content of a file the agent deleted (the trash list names where it was);
// - in a value of a session the user edits, and in every request a window can send (a chat, a job id, an item).
// The marker is then looked for, in the five forms of the bridge's sweep (hpc-bridge-password.test.ts), in:
// - every answer of `athena:hpc:view:jobs|job-output|job-cancel|sessions|interrupt|end|edit`;
// - the `list` and `restore` answers of `athena:hpc:trash`, with its `size` and `empty`;
// - the answers of the older channels the page and the status item use (`status`, `save`, `test`, `pause`,
//   `sign-out`, the session dialog's `answer` and `pending`);
// - everything main sent to the window unasked (`athena:hpc:view:changed`, `athena:hpc:changed`, the dialogs);
// - what the agent's `hpc_run`, `hpc_session` and `hpc_status` were answered over the socket meanwhile;
// - main's log, and every file of the Profile's folder on this computer.
// The connection at launch (slice 03) is swept in hpc-launch.test.ts, where main is installed with a saved password.
//
// And, on the same whole main, the two lines of the plan's acceptance that cross every channel:
// - with row F20 off main is as F19 built it: no `athena:hpc:view:*` channel answers, the trash knows no `list` and
//   no `restore`, and no list is sent to the windows, while F19's channels and the agent's tools work;
// - with "Pause agent" on, the jobs list, a job's output and cancel, End, Edit and the trash's list and restore
//   work, while every tool of the agent's is answered `paused`.
//
// Main is installed as in the app (the cluster's channels, then the local socket with the view) over a login node
// that runs real commands in a throwaway home (hpc-shell.test-helper.ts), with stand-in Slurm programs.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import { HPC_SESSION_CHANNELS, type HpcSessionRequest } from './hpc-agent-session-types'
import { acceptSession, fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import { installAthenaHpcCluster } from './hpc-cluster'
import { HPC_CLUSTER_CHANNELS, type HpcTrashListResult } from './hpc-cluster-types'
import { type HpcKeptJob, keepHpcJob } from './hpc-jobs'
import { HPC_SCRUBBED } from './hpc-scrub'
import { realHomeTouched, SHELL_USER, type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { HPC_SOCKET_ERRORS } from './hpc-socket-types'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import {
  HPC_VIEW_CHANNELS,
  HPC_VIEW_OUTPUT_BYTES,
  type HpcViewJobOutputResult,
  type HpcViewJobsResult,
  type HpcViewSession
} from './hpc-view-types'
import { applyMainPolicies } from './main-policy'
import { setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>
const ME = userInfo().username
const S = '\u001f'

/** A password that can be a file's name and a word of a command, and that reads differently in each form. */
const MARKER = 'M4rk3r-p@ssw0rd-7f3a9c'
const ONE = 'chat-one-7f3a9c51d2'
const TWO = 'chat-two-b84e06a7f9'

/** The five forms a password is looked for in (the leak sweep of hpc-bridge-password.test.ts). */
const FORMS = [
  MARKER,
  Buffer.from(MARKER).toString('base64'),
  Buffer.from(MARKER).toString('hex'),
  encodeURIComponent(MARKER),
  JSON.stringify(MARKER).slice(1, -1)
]

const clean = (what: string, text: string): void => {
  for (const form of FORMS) {
    expect(text.includes(form), `${what} holds the password`).toBe(false)
  }
}

/** `squeue`: the lines of `squeue.txt` (in main's field order), filtered by `-u` and `-j`; `-o %u` prints the user. */
const SQUEUE = String.raw`#!/bin/bash
u=; j=; f=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) f=$2; shift ;; esac; shift; done
S=$(printf '\037')
[ -f "$HOME/squeue.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r A i user rest <<< "$line"
  [ -n "$u" ] && [ "$user" != "$u" ] && continue
  if [ -n "$j" ]; then [ "$A" = "$j" ] || [ "$i" = "$j" ] || continue; fi
  if [ "$f" = "%u" ]; then echo "$user"; else printf '%s\n' "$line"; fi
done < "$HOME/squeue.txt"
`

/** `sacct`: the lines of `sacct.txt`, filtered by `-u` and `-j`; `-o User,State` prints those two. */
const SACCT = String.raw`#!/bin/bash
u=; j=; o=
while [ $# -gt 0 ]; do case $1 in -u) u=$2; shift ;; -j) j=$2; shift ;; -o) o=$2; shift ;; -S) shift ;; esac; shift; done
S=$(printf '\037')
[ -f "$HOME/sacct.txt" ] || exit 0
while IFS= read -r line; do
  IFS=$S read -r id user state rest <<< "$line"
  if [ -n "$j" ]; then [ "$id" = "$j" ] || continue; fi
  [ -n "$u" ] && [ "$user" != "$u" ] && continue
  if [ "$o" = "User,State" ]; then printf '%s%s%s\n' "$user" "$S" "$state"; else printf '%s\n' "$line"; fi
done < "$HOME/sacct.txt"
`

/** `scancel`: takes the job out of `squeue.txt`, or fails with what `scancel.fail` holds. */
const SCANCEL = String.raw`#!/bin/bash
for id; do :; done
if [ -e "$HOME/scancel.fail" ]; then cat "$HOME/scancel.fail" >&2; exit 1; fi
S=$(printf '\037')
grep -v "^$id$S" "$HOME/squeue.txt" > "$HOME/squeue.new"; mv "$HOME/squeue.new" "$HOME/squeue.txt"
`

/** `sinfo`: Slurm answers the connection test. */
const SINFO = '#!/bin/bash\necho short\n'

const PROFILE = 'export PATH="$HOME/bin:$PATH"\n'

let open: ShellHarness[] = []
let closers: (() => unknown)[] = []
let touchedBefore = false

beforeAll(() => {
  touchedBefore = realHomeTouched()
})

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) {
    await close()
  }

  setMainPolicySeams(null)

  for (const h of open.splice(0).reverse()) {
    await h.close()
  }
})

afterAll(() => {
  expect(realHomeTouched()).toBe(touchedBefore)
})

/** Every file under `folder`. */
const filesUnder = (folder: string): string[] =>
  (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : []).flatMap(entry => {
    const file = path.join(folder, entry.name)

    return entry.isDirectory() ? filesUnder(file) : entry.isFile() ? [file] : []
  })

/** Main as the app installs it, with row F19 on, a window, and a node whose password is the marker. */
async function install(rows: { f20?: 'off' | 'on' } = {}) {
  const h = await startShellHarness({ password: MARKER, profile: PROFILE })

  open.push(h)
  mkdirSync(path.join(h.clusterHome, 'bin'))

  for (const [name, text] of [
    ['squeue', SQUEUE],
    ['sacct', SACCT],
    ['scancel', SCANCEL],
    ['sinfo', SINFO]
  ] as const) {
    writeFileSync(path.join(h.clusterHome, 'bin', name), text)
    chmodSync(path.join(h.clusterHome, 'bin', name), 0o755)
  }

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on', F20: rows.f20 ?? 'on' },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  const clientConfig = () => ({ snapshot: () => ({ ...source.snapshot(), config }) })
  const quit: (() => void)[] = []
  const app = { on: (_event: string, listener: () => void) => quit.push(listener) }
  const window = fakeAthenaWindow()
  const log = (line: string) => h.log.push(line)

  applyMainPolicies(source.snapshot())

  const cluster = installAthenaHpcCluster({
    allWindows: window.allWindows,
    app,
    athenaDir: h.athenaDir,
    clientConfig,
    ipcMain: window.ipcMain,
    log,
    sessions: h.sessions,
    timings: { commandTimeoutMs: 10_000, signInTimeoutMs: 3000 }
  })

  const server = installAthenaHpcSocket({
      modelAllowed: everyModel,
    allWindows: window.allWindows,
    app,
    athenaDir: h.athenaDir,
    clientConfig,
    cluster,
    ipcMain: window.ipcMain,
    log,
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))
  await vi.waitFor(() => expect(server.listening).toBe(true))

  /** Every answer a window got, with the channel it asked on. */
  const answers: { answer: unknown; channel: string }[] = []
  /** Every answer the agent's tools got over the socket, but the file tool's (it repeats the path it was sent). */
  const told: unknown[] = []

  /** One call from the window's main frame; the answer is kept for the sweep. */
  const ask = async <T = unknown>(channel: string, payload?: unknown): Promise<T> => {
    const answer = await window.invoke(channel, payload)

    answers.push({ answer, channel })

    return answer as T
  }

  const pointer = () => readPointer(h.athenaDir)

  /** One request of the agent's over the socket; the answer is kept for the sweep unless it is the file tool's. */
  const tool = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const line = (await request(pointer(), op, args)).result

    if (op !== 'files') {
      told.push(line)
    }

    return (line?.ok === true ? line.result : line) as Record<string, unknown>
  }

  const sweep = (when: string) => {
    clean(`${when}: an answer to the window`, JSON.stringify(answers))
    clean(`${when}: a message main sent the window`, JSON.stringify(window.sent))
    clean(`${when}: an answer to the agent`, JSON.stringify(told))
    clean(`${when}: the log`, h.log.join('\n'))

    // The Profile's folder on this computer. The node's folders are not swept: the marker was put there on purpose.
    const files = filesUnder(path.join(h.home, 'hermes'))

    expect(files.length).toBeGreaterThan(0)

    for (const file of files.filter(name => statSync(name).size < 4 * 1024 * 1024)) {
      clean(`${when}: ${file}`, readFileSync(file).toString('utf8'))
      clean(`${when}: ${file} (latin1)`, readFileSync(file).toString('latin1'))
    }
  }

  return { answers, ask, cluster, h, pointer, sweep, told, tool, window }
}

/** The stand-in queue: `[job id, name]`, in the order main asks for with the account and the nodes. */
const queue = (h: ShellHarness, jobs: [id: string, name: string][]): void =>
  writeFileSync(
    path.join(h.clusterHome, 'squeue.txt'),
    jobs
      .map(([id, name]) =>
        [id, id, ME, 'RUNNING', 'short', '5:00', '2:00:00', '4', '16G', 'n12', '(null)', 'lab', '1', name].join(S)
      )
      .map(line => `${line}\n`)
      .join('')
  )

/** The stand-in accounting: `[job id, state, name]`. */
const account = (h: ShellHarness, jobs: [id: string, state: string, name: string][]): void =>
  writeFileSync(
    path.join(h.clusterHome, 'sacct.txt'),
    jobs
      .map(([id, state, name]) =>
        [id, ME, state, '1:0', '00:10:00', '02:00:00', '4', '16G', '', '00:30:00', 'short', 'a', 'b', 'lab', '1', name]
          .join(S)
          .concat('\n')
      )
      .join('')
  )

const sessionOf = (list: HpcViewSession[] | undefined, chat: string) => list?.find(entry => entry.chat === chat)

describe.skipIf(!posix)('HPC see and steer on the whole main: the leak sweep, row F20 off, and the pause', () => {
  test('the sweep finds a password that is there, in each of the five forms', () => {
    for (const form of FORMS) {
      expect(() => clean('a deliberate leak', `{"text":"before ${form} after"}`)).toThrow(/holds the password/)
    }

    expect(new Set(FORMS).size).toBeGreaterThanOrEqual(4)
    clean('the fixed word', `export PASS=${HPC_SCRUBBED}`)
  })

  test('a marker password is in no answer and no message of the view`s channels and the trash, no log line and no file', async () => {
    const { answers, ask, h, pointer, sweep, tool, window } = await install()

    const sentSessions = () =>
      window.sent.filter(message => message.channel === HPC_VIEW_CHANNELS.changed).at(-1)?.payload as
        HpcViewSession[] | undefined

    // ── The user sets the cluster up and signs in, in the window ──
    expect(await ask(HPC_CLUSTER_CHANNELS.save, { projectFolder: h.project, username: SHELL_USER })).toMatchObject({
      ok: true
    })
    expect(await ask(HPC_VIEW_CHANNELS.jobs)).toEqual({ failure: 'not_signed_in', ok: false })
    expect(await ask(HPC_CLUSTER_CHANNELS.test, { password: MARKER })).toMatchObject({ ok: true })
    expect(await ask(HPC_CLUSTER_CHANNELS.status)).toMatchObject({ signedIn: true })
    sweep('signed in')

    // ── The agent's sessions, and a command whose text holds the password ──
    await acceptSession(pointer(), window, { account: 'lab_acct', chat: ONE, partition: 'short' })
    await acceptSession(pointer(), window, { chat: TWO })
    // A proposal that holds the password in a value is refused; what the agent is told does not repeat it.
    expect(
      await tool('session', {
        chat: 'chat-three',
        environment_setup: `export PASS=${MARKER}`,
        working_directory: h.project
      })
    ).not.toMatchObject({ status: 'accepted' })
    expect(await tool('status', { chat: ONE })).toMatchObject({ status: 'connected' })

    // The user kept the password in a file on the cluster; the agent's command names it and prints it.
    writeFileSync(path.join(h.clusterHome, 'login-kept.txt'), `user ${SHELL_USER}\npass ${MARKER}\n`)

    const running = tool('run', {
      chat: TWO,
      command: `echo begun > ~/begun.txt; export PASS=${MARKER}; cat ~/login-kept.txt; echo "${MARKER}"; sleep 48.5`,
      wait_seconds: 30
    })

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true))

    const listed = await ask<HpcViewSession[]>(HPC_VIEW_CHANNELS.sessions)

    expect(listed.map(entry => entry.chat).sort()).toEqual([ONE, TWO])
    expect(sessionOf(listed, TWO)!.command!.text).toBe(
      `echo begun > ~/begun.txt; export PASS=${HPC_SCRUBBED}; cat ~/login-kept.txt; echo "${HPC_SCRUBBED}"; sleep 48.5`
    )
    // Main sent the same list unasked when the command started.
    await vi.waitFor(() => expect(sessionOf(sentSessions(), TWO)?.command?.text).toContain('sleep 48.5'))
    sweep('a command runs')

    // ── The jobs: the password in a job's name, in its output file and in what `scancel` says ──
    const out = path.join(h.project, 'slurm-1001.out')

    queue(h, [
      ['1001', `align ${MARKER}`],
      ['1002', MARKER]
    ])
    account(h, [['990', `FAILED${MARKER}`, `old ${MARKER}`]])
    keepHpcJob(h.athenaDir, {
      asked: true,
      chat: 'a'.repeat(64),
      id: '1001',
      output: out,
      script: '/project/job.sh',
      session: ONE,
      submittedAt: new Date().toISOString(),
      values: {}
    } satisfies HpcKeptJob)
    // The job printed the password, at the start of a long file and at its end.
    writeFileSync(out, `${MARKER}\n${'x'.repeat(HPC_VIEW_OUTPUT_BYTES)}\nexport PASS=${MARKER}\n${MARKER}`)
    writeFileSync(path.join(h.clusterHome, 'scancel.fail'), `scancel: error: ${MARKER}\n`)

    const jobs = await ask<HpcViewJobsResult>(HPC_VIEW_CHANNELS.jobs, { refresh: true })

    expect(jobs).toMatchObject({ ok: true })
    expect((jobs as Extract<HpcViewJobsResult, { ok: true }>).jobs.map(job => job.name).sort()).toEqual([
      HPC_SCRUBBED,
      `align ${HPC_SCRUBBED}`,
      `old ${HPC_SCRUBBED}`
    ])
    await ask(HPC_VIEW_CHANNELS.jobs)
    await ask(HPC_VIEW_CHANNELS.jobs, { user: MARKER })
    await ask(HPC_VIEW_CHANNELS.jobs, { refresh: MARKER })

    const output = await ask<HpcViewJobOutputResult>(HPC_VIEW_CHANNELS.jobOutput, { id: '1001' })

    expect(output).toMatchObject({ ok: true, truncated: true })
    expect((output as { text: string }).text.endsWith(`\nexport PASS=${HPC_SCRUBBED}\n${HPC_SCRUBBED}`)).toBe(true)
    await ask(HPC_VIEW_CHANNELS.jobOutput, { id: MARKER })
    await ask(HPC_VIEW_CHANNELS.jobOutput, { id: '1001', path: MARKER })
    await ask(HPC_VIEW_CHANNELS.jobOutput, { id: '990' })
    expect(await ask(HPC_VIEW_CHANNELS.jobCancel, { id: '1002' })).toEqual({
      failure: 'failed',
      message: `scancel: error: ${HPC_SCRUBBED}`,
      ok: false
    })
    await ask(HPC_VIEW_CHANNELS.jobCancel, { id: '990' })
    await ask(HPC_VIEW_CHANNELS.jobCancel, { id: MARKER })
    sweep('the jobs were read')

    // ── Stop, Edit and End ──
    await ask(HPC_VIEW_CHANNELS.interrupt, { chat: MARKER })
    expect(await ask(HPC_VIEW_CHANNELS.interrupt, { chat: TWO })).toEqual({ ok: true })

    const stopped = await running

    // What the command printed reached the agent with the password taken out.
    expect(stopped).toMatchObject({ by: 'user', status: 'interrupted' })
    expect(stopped.output).toContain(`pass ${HPC_SCRUBBED}\n${HPC_SCRUBBED}\n`)
    await vi.waitFor(() => expect(sessionOf(sentSessions(), TWO)).toMatchObject({ command: null }))

    await ask(HPC_VIEW_CHANNELS.edit, { chat: MARKER })
    expect(await ask(HPC_VIEW_CHANNELS.edit, { chat: ONE })).toEqual({ ok: true })

    const shown = (await waitForRequest(window)) as HpcSessionRequest

    // The user types the password into the dialog: the session is not replaced, and no answer repeats it.
    expect(
      await ask(HPC_SESSION_CHANNELS.answer, {
        action: 'accept',
        id: shown.id,
        values: { ...shown.values, environmentSetup: `export PASS=${MARKER}` }
      })
    ).toMatchObject({ ok: false })
    await ask(HPC_SESSION_CHANNELS.pending)
    expect(await ask(HPC_SESSION_CHANNELS.answer, { action: 'cancel', id: shown.id })).toEqual({ ok: true })
    expect(sessionOf(await ask<HpcViewSession[]>(HPC_VIEW_CHANNELS.sessions), ONE)).toMatchObject({
      dialogOpen: false,
      values: { environmentSetup: '' }
    })
    sweep('stopped and edited')

    // ── The trash: a deleted file named after the password, and one that holds it ──
    writeFileSync(path.join(h.project, `${MARKER}.txt`), 'mine\n')
    writeFileSync(path.join(h.project, 'login.txt'), `pass ${MARKER}\n`)
    expect(await tool('files', { action: 'delete', chat: ONE, path: `${MARKER}.txt` })).toMatchObject({
      status: 'deleted'
    })
    expect(await tool('files', { action: 'delete', chat: ONE, path: 'login.txt' })).toMatchObject({ status: 'deleted' })

    const trash = (await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'list' })) as Extract<
      HpcTrashListResult,
      { ok: true }
    >

    expect(trash.ok).toBe(true)
    expect(trash.items.map(item => path.basename(item.originalPath ?? '')).sort()).toEqual([
      `${HPC_SCRUBBED}.txt`,
      'login.txt'
    ])

    const named = trash.items.find(item => item.originalPath?.endsWith(`${HPC_SCRUBBED}.txt`))!

    // The item the list named, as the list named it, is put back; the answer does not name the password either.
    expect(named.item).toContain(HPC_SCRUBBED)
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'restore', item: named.item })).toEqual({
      ok: true,
      path: named.originalPath
    })
    expect(readFileSync(path.join(h.project, `${MARKER}.txt`), 'utf8')).toBe('mine\n')
    await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'restore', item: named.item })
    await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'restore', item: MARKER })
    await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'restore', item: `/${MARKER}` })
    await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'restore', item: path.join(h.project, `${MARKER}.txt`) })
    await ask(HPC_CLUSTER_CHANNELS.trash, { action: MARKER })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'size' })).toMatchObject({ folders: 1, ok: true })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'list' })).toMatchObject({
      items: [{ originalPath: expect.stringMatching(/login\.txt$/) }],
      ok: true
    })
    sweep('the trash was listed')

    // ── Paused: the user's own acts go on, and say no more ──
    expect(await ask(HPC_CLUSTER_CHANNELS.pause, { paused: true })).toMatchObject({ paused: true })
    expect(await tool('run', { chat: ONE, command: `echo ${MARKER}` })).toMatchObject({ error: 'paused' })
    await ask(HPC_VIEW_CHANNELS.sessions)
    await ask(HPC_VIEW_CHANNELS.jobs, { refresh: true })
    await ask(HPC_VIEW_CHANNELS.jobOutput, { id: '1001' })
    await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'list' })
    await ask(HPC_VIEW_CHANNELS.end, { chat: MARKER })
    expect(await ask(HPC_VIEW_CHANNELS.end, { chat: TWO })).toEqual({ ok: true, shellReset: true })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'empty' })).toMatchObject({ emptied: true, ok: true })
    expect(await ask(HPC_CLUSTER_CHANNELS.pause, { paused: false })).not.toHaveProperty('paused')
    expect(await tool('run', { chat: TWO, command: 'true' })).toEqual({ ended_by: 'user', status: 'session_required' })
    sweep('paused and ended')

    // ── Signed out ──
    expect(await ask(HPC_CLUSTER_CHANNELS.signOut)).toMatchObject({ signedIn: false })
    expect(await ask(HPC_VIEW_CHANNELS.jobs, { refresh: true })).toEqual({ failure: 'not_signed_in', ok: false })
    expect(await ask(HPC_VIEW_CHANNELS.jobOutput, { id: '1001' })).toMatchObject({ ok: false })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'list' })).toEqual({ failure: 'not_signed_in', ok: false })
    await ask(HPC_VIEW_CHANNELS.sessions)
    sweep('signed out')

    // Every channel of row F20 was asked, and main sent the list unasked.
    const asked = new Set(answers.map(entry => entry.channel))

    for (const channel of Object.values(HPC_VIEW_CHANNELS).filter(name => name !== HPC_VIEW_CHANNELS.changed)) {
      expect(asked.has(channel), channel).toBe(true)
    }

    expect(asked.has(HPC_CLUSTER_CHANNELS.trash)).toBe(true)
    expect(window.sent.some(message => message.channel === HPC_VIEW_CHANNELS.changed)).toBe(true)
    expect(window.sent.some(message => message.channel === HPC_CLUSTER_CHANNELS.changed)).toBe(true)

    // The marker did reach the one place it is for: the login node.
    expect(h.node.passwords).toEqual([MARKER])
  })

  /** Set up and signed in from the window, as the user does it. */
  const signedIn = async (app: Awaited<ReturnType<typeof install>>) => {
    const { ask, h } = app

    expect(await ask(HPC_CLUSTER_CHANNELS.save, { projectFolder: h.project, username: SHELL_USER })).toMatchObject({
      ok: true
    })
    expect(await ask(HPC_CLUSTER_CHANNELS.test, { password: MARKER })).toMatchObject({ ok: true })

    return app
  }

  const PAUSED = { error: 'paused', message: HPC_SOCKET_ERRORS.paused, ok: false }

  test('with row F20 off main is as F19 built it: no view channel answers, the trash has no list, no list is sent', async () => {
    const { ask, h, pointer, tool, window } = await signedIn(await install({ f20: 'off' }))

    await acceptSession(pointer(), window, { chat: ONE })
    expect(await tool('run', { chat: ONE, command: 'echo hello > kept.txt; echo done' })).toMatchObject({
      output: 'done\n',
      status: 'done'
    })
    writeFileSync(path.join(h.project, 'a.txt'), 'a')
    expect(await tool('files', { action: 'delete', chat: ONE, path: 'a.txt' })).toMatchObject({ status: 'deleted' })
    queue(h, [['1001', 'align']])

    // No channel of the view answers, whatever it is asked.
    for (const channel of Object.values(HPC_VIEW_CHANNELS).filter(name => name !== HPC_VIEW_CHANNELS.changed)) {
      for (const payload of [undefined, {}, { chat: ONE }, { id: '1001' }]) {
        expect(() => window.invoke(channel, payload), channel).toThrow(/athena:hpc:view:/)
      }
    }

    // The trash is the row of the settings page: a size and "Empty trash", and no items.
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'list' })).toEqual({ failure: 'failed', ok: false })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'restore', item: '/x' })).toEqual({
      failure: 'failed',
      ok: false
    })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'size' })).toMatchObject({ folders: 1, ok: true })

    // Nothing of the view was sent to the window, and nothing was cancelled or ended.
    expect(window.sent.filter(message => message.channel.startsWith('athena:hpc:view:'))).toEqual([])
    expect(readFileSync(path.join(h.clusterHome, 'squeue.txt'), 'utf8')).toContain('1001')

    // F19's own channels and the agent's tools are as they were, the pause with them.
    expect(await ask(HPC_CLUSTER_CHANNELS.status)).toMatchObject({ saved: true, signedIn: true })
    expect(await tool('files', { action: 'read', chat: ONE, path: 'kept.txt' })).toMatchObject({ content: 'hello\n' })
    expect(await tool('jobs', { chat: ONE })).toMatchObject({ queue: [{ id: '1001' }], status: 'listed' })
    expect(await ask(HPC_CLUSTER_CHANNELS.pause, { paused: true })).toMatchObject({ paused: true })
    expect(await tool('run', { chat: ONE, command: 'true' })).toEqual({
      ...PAUSED,
      id: expect.any(String),
      type: 'result'
    })
    expect(await ask(HPC_CLUSTER_CHANNELS.pause, { paused: false })).not.toHaveProperty('paused')
    expect(await tool('run', { chat: ONE, command: 'cat kept.txt' })).toMatchObject({ output: 'hello\n' })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'empty' })).toMatchObject({ emptied: true, ok: true })
  })

  test('with "Pause agent" on the jobs, a job`s output and cancel, End, Edit and the trash work, and every tool is told paused', async () => {
    const { ask, h, pointer, tool, window } = await signedIn(await install())
    const out = path.join(h.project, 'slurm-1001.out')

    await acceptSession(pointer(), window, { chat: ONE })
    await acceptSession(pointer(), window, { chat: TWO })
    writeFileSync(path.join(h.project, 'a.txt'), 'mine\n')
    expect(await tool('files', { action: 'delete', chat: ONE, path: 'a.txt' })).toMatchObject({ status: 'deleted' })
    queue(h, [
      ['1001', 'align'],
      ['1002', 'sort']
    ])
    keepHpcJob(h.athenaDir, {
      asked: true,
      chat: 'a'.repeat(64),
      id: '1001',
      output: out,
      script: '/project/job.sh',
      session: ONE,
      submittedAt: new Date().toISOString(),
      values: {}
    } satisfies HpcKeptJob)
    writeFileSync(out, 'step 1 done\n')

    const running = tool('run', { chat: TWO, command: 'echo begun > ~/begun.txt; sleep 49.5', wait_seconds: 30 })

    await vi.waitFor(() => expect(existsSync(path.join(h.clusterHome, 'begun.txt'))).toBe(true))

    // ── The switch, turned in the window ──
    expect(await ask(HPC_CLUSTER_CHANNELS.pause, { paused: true })).toMatchObject({ paused: true, signedIn: true })
    // The command that ran was hung up, and the agent was told why.
    expect(await running).toMatchObject(PAUSED)

    // Every tool of the agent's, whatever it asks.
    for (const [op, args] of [
      ['status', { chat: ONE }],
      ['session', { chat: 'chat-three', working_directory: h.project }],
      ['run', { chat: ONE, command: 'ls' }],
      ['run', { action: 'wait', chat: TWO }],
      ['files', { action: 'list', chat: ONE, path: '.' }],
      ['files', { action: 'restore', chat: ONE, path: 'a.txt' }],
      ['transfer', { chat: ONE, direction: 'download', path: 'a.txt' }],
      ['submit', { chat: ONE, script: 'job.sh' }],
      ['jobs', { chat: ONE }],
      ['cancel', { chat: ONE, job_id: '1001' }],
      ['cancel_ask', { chat: ONE, job_id: '1001' }],
      ['ask_first', { chat: ONE, command: 'ls' }]
    ] as const) {
      expect(await tool(op, args), op).toEqual({ ...PAUSED, id: expect.any(String), type: 'result' })
    }

    expect(window.requests()).toEqual([])

    // ── The page, meanwhile ──
    const jobs = await ask<HpcViewJobsResult>(HPC_VIEW_CHANNELS.jobs, { refresh: true })

    expect(jobs).toMatchObject({ ok: true })
    expect((jobs as Extract<HpcViewJobsResult, { ok: true }>).jobs.map(job => [job.id, job.athena]).sort()).toEqual([
      ['1001', true],
      ['1002', false]
    ])
    expect(await ask(HPC_VIEW_CHANNELS.jobOutput, { id: '1001' })).toMatchObject({ ok: true, text: 'step 1 done\n' })
    expect(await ask(HPC_VIEW_CHANNELS.jobCancel, { id: '1002' })).toEqual({ ok: true })
    expect(await ask(HPC_VIEW_CHANNELS.jobs)).toMatchObject({ jobs: [{ id: '1001' }], ok: true })

    // The sessions are listed. Stop finds no command: the pause hung up the one that ran.
    expect((await ask<HpcViewSession[]>(HPC_VIEW_CHANNELS.sessions)).map(entry => entry.chat).sort()).toEqual([
      ONE,
      TWO
    ])
    expect(await ask(HPC_VIEW_CHANNELS.interrupt, { chat: TWO })).toEqual({ failure: 'no_command', ok: false })

    // Edit opens the dialog and its answer is taken; End removes the session and its shell's state.
    expect(await ask(HPC_VIEW_CHANNELS.edit, { chat: ONE })).toEqual({ ok: true })
    expect(window.answer({ action: 'cancel', id: (await waitForRequest(window)).id })).toEqual({ ok: true })
    expect(existsSync(h.stateDir(TWO))).toBe(true)
    expect(await ask(HPC_VIEW_CHANNELS.end, { chat: TWO })).toEqual({ ok: true, shellReset: true })
    expect(existsSync(h.stateDir(TWO))).toBe(false)
    expect((await ask<HpcViewSession[]>(HPC_VIEW_CHANNELS.sessions)).map(entry => entry.chat)).toEqual([ONE])

    // The trash: its items, and one put back.
    const trash = (await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'list' })) as Extract<
      HpcTrashListResult,
      { ok: true }
    >

    expect(trash).toMatchObject({
      items: [{ kind: 'file', originalPath: expect.stringMatching(/\/a\.txt$/) }],
      ok: true
    })
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'restore', item: trash.items[0]!.item })).toMatchObject({
      ok: true
    })
    expect(readFileSync(path.join(h.project, 'a.txt'), 'utf8')).toBe('mine\n')
    expect(await ask(HPC_CLUSTER_CHANNELS.trash, { action: 'list' })).toMatchObject({ items: [], ok: true })

    // Still paused, for the agent, after all of it; turned back, the session that was kept goes on.
    expect(await ask(HPC_CLUSTER_CHANNELS.status)).toMatchObject({ paused: true, signedIn: true })
    expect(await tool('run', { chat: ONE, command: 'ls' })).toMatchObject(PAUSED)
    expect(await ask(HPC_CLUSTER_CHANNELS.pause, { paused: false })).not.toHaveProperty('paused')
    expect(await tool('run', { chat: ONE, command: 'cat a.txt' })).toMatchObject({ output: 'mine\n', status: 'done' })
    expect(await tool('run', { chat: TWO, command: 'true' })).toEqual({ ended_by: 'user', status: 'session_required' })
  })
})
