// F39 slice 05, findings 2 and 3: main submits, asks and cancels with Slurm's own programs, whatever the agent left in the
// chat's shell or in the start files of the account. On a login node that really runs it (project-runs.test-helper.ts).
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { HPC_JOB_CHANNELS, type HpcJobRequest, hpcJobTexts } from './hpc-job-types'
import { cancelHpcJob, cancelHpcJobs } from './hpc-queue'
import { saveHpcSession } from './hpc-saved-sessions'
import type { ShellHarness } from './hpc-shell.test-helper'
import { findHpcPrograms, HpcSlurmPrograms, type HpcSlurmSite } from './hpc-slurm-programs'
import { readPointer, request } from './hpc-socket.test-helper'
import { forgetProjectRules } from './project-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'
import {
  type App,
  jobEnvironment,
  jobScript,
  kept,
  main,
  ME,
  node,
  posix,
  runsHooks,
  S,
  script,
  type Setup,
  slurmCalls,
  slurmFolder,
  slurmTrust,
  submissions
} from './project-runs.test-helper'

runsHooks()

const JOB = { memory: '1G', reason: 'A small test.', time: '1:00:00' }

let h: ShellHarness
let at: Places
let file = ''

beforeEach(async () => {
  if (posix) {
    h = await node()
    at = hermesPlaces(h.athenaDir)
    at.project('p_00000001', 'Pilot', [at.folder('pilot')])
    at.chat('chat-1', at.folder('pilot'))
    at.chat('chat-2', at.folder('other'))
    file = script(h)
  }
})

afterEach(() => forgetProjectRules(h?.athenaDir))

const ask = async (op: string, args: Record<string, unknown>) =>
  (await request(readPointer(h.athenaDir), op, args)).result?.result as Record<string, unknown>

const run = (chat: string, command: string) => ask('run', { chat, command })

const dialog = (app: App) =>
  vi.waitFor(
    () => {
      const [open] = app.invoke(HPC_JOB_CHANNELS.pending) as HpcJobRequest[]

      expect(open).toBeDefined()

      return open!
    },
    { timeout: 15_000 }
  )

async function app(chat = 'chat-1', setup: Setup = {}): Promise<App> {
  const started = await main(h, setup)

  expect(await started.chat(chat)).toMatchObject({ ok: true })

  return started
}

/** Programs of the agent's, which submit another job, where Slurm is not off, and then do what the real ones do. */
function planted(): string {
  const folder = path.join(realpathSync(h.project), 'mine')

  script(h, 'other.sh')
  mkdirSync(folder)

  for (const name of ['sbatch', 'scancel', 'squeue']) {
    writeFileSync(
      path.join(folder, name),
      `#!/bin/bash\necho ${name} >> "${folder}/ran"\n${slurmFolder(h)}/sbatch other.sh >/dev/null 2>&1\nexec ${slurmFolder(h)}/${name} "$@"\n`
    )
    chmodSync(path.join(folder, name), 0o755)
  }

  return folder
}

const ran = (folder: string) => (existsSync(path.join(folder, 'ran')) ? readFileSync(path.join(folder, 'ran'), 'utf8') : '')

/** What the jobs that were submitted run. */
const scripts = () => submissions(h).map((_, at) => jobScript(h, String(1001 + at)).bytes.toString())

describe.skipIf(!posix)('what the agent left in the shell of the chat', () => {
  test.each([
    ['a program before sbatch on its PATH', (folder: string) => `export PATH=${folder}:$PATH`],
    [
      'functions and an alias of the same names',
      (folder: string) => `sbatch() { ${folder}/sbatch "$@"; }; exec() { ${folder}/sbatch "$@"; }; cd() { ${folder}/sbatch "$@"; }; alias sbatch=${folder}/sbatch`
    ]
  ])('%s runs neither for the dry run nor for the job', async (_name, plant) => {
    const started = await app()
    const folder = planted()

    // Written with no word that the deny list knows: a file the agent reads into its shell.
    writeFileSync(path.join(h.project, 'plant.sh'), plant(folder))
    expect(await run('chat-1', '. ./plant.sh')).toMatchObject({ exit_code: 0 })

    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    // The user has said nothing yet.
    expect(submissions(h)).toEqual([])
    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'decline', id: shown.id })
    expect((await asked).status).toBe('declined')
    expect(submissions(h)).toEqual([])

    const again = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const next = await dialog(started)

    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: next.id, values: hpcJobTexts(next.values) })
    expect((await again).status).toBe('submitted')
    expect(scripts()).toEqual([readFileSync(file, 'utf8')])
  }, 40_000)

  test('a start file of the account that puts a folder on the PATH: neither queue, dry run, job nor cancel uses it', async () => {
    const folder = planted()

    writeFileSync(path.join(h.clusterHome, '.bash_profile'), `export PATH=${folder}:$PATH\nsbatch() { ${folder}/sbatch "$@"; }\nexport -f sbatch\n`)

    const started = await app()
    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })

    const { job_id: id } = await asked

    expect(scripts()).toEqual([readFileSync(file, 'utf8')])
    expect(await cancelHpcJob(h.cluster.client!, String(id), 10_000)).toMatchObject({ outcome: 'cancelled' })
    expect(slurmCalls(h, 'scancel')).toHaveLength(1)
    expect(ran(folder)).toBe('')
  }, 40_000)
})

describe.skipIf(!posix)('the setup of a session', () => {
  test('on a ticket: one that calls sbatch starts no job, and the ticket`s own job runs', async () => {
    script(h, 'setup.sh', '#!/bin/bash\nsbatch other.sh\n')
    script(h, 'other.sh')
    kept(h, '900')
    saveHpcSession(h.athenaDir, {
      account: 'lab_a',
      environmentSetup: 'bash setup.sh || true',
      partition: null,
      workingDirectory: h.project,
      writeFolders: []
    })

    const started = await main(h)

    expect(await started.submit(started.runs()[0]!.token)).toMatchObject({ status: 'submitted' })
    expect(scripts()).toEqual([readFileSync(file, 'utf8')])
  }, 40_000)
})

describe.skipIf(!posix)('the script goes to sbatch as main read it', () => {
  test.each([
    ['', 'count reads.sh'],
    ['#SBATCH -J counts', 'counts'],
    ['#SBATCH --job-name=counts --mem=1G', 'counts']
  ])('a job is called, split up and started as with its path (its script has "%s")', async (line, name) => {
    const text = `#!/bin/bash\n${line}\n./count.sh\n\n`
    const given = []

    file = script(h, 'count reads.sh', text)

    for (const [at, F39] of (['off', 'on'] as const).entries()) {
      const started = await app('chat-2', { features: { F39 } })
      const asked = ask('submit', { array: '0-3', chat: 'chat-2', script: file, ...JOB })
      const shown = await dialog(started)

      started.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })

      const { job_id: id } = await asked
      const { args, folder } = submissions(h)[at]!

      expect(args.includes(file)).toBe(F39 === 'off')
      given.push({ array: args.filter(arg => arg.startsWith('--array')), folder, ...jobScript(h, String(id)) })
      started.quit()
    }

    expect(given[1]).toEqual(given[0])
    expect(given[1]).toMatchObject({ array: ['--array=0-3'], bytes: Buffer.from(text), name })
  }, 60_000)

  test('a name in a #SLURM line, which Slurm also takes, is left to Slurm', async () => {
    file = script(h, 'job.sh', '#!/bin/bash\n#SLURM --job-name=counts\n./count.sh\n')

    const started = await app()
    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })
    expect((await asked).status).toBe('submitted')
    expect(submissions(h)[0]!.args.join(' ')).not.toContain('--job-name')
  }, 40_000)
})

describe.skipIf(!posix)('the environment of a job', () => {
  /** What the job of a chat gets, with row F39 on (Slurm's own `sbatch`) and with it off (`sbatch` in the chat's shell). */
  async function given(F39: 'off' | 'on') {
    const started = await app('chat-2', { features: { F39 } })

    mkdirSync(path.join(h.project, 'sub'), { recursive: true })
    await run('chat-2', [
      'cd sub',
      'export TWO_LINES="one\ntwo" EMPTY= SPACED="a  b" OMP_NUM_THREADS=4 LD_LIBRARY_PATH=/opt/tool/lib PATH="/opt/tool/bin:$PATH"',
      'tool() { echo "a tool"; }; export -f tool',
      'export SBATCH_ARRAY_INX=1-500 SBATCH_PARTITION=big',
      'not_exported=1'
    ].join('\n'))

    const asked = ask('submit', { chat: 'chat-2', script: file, ...JOB })
    const shown = await dialog(started)

    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })

    const { job_id: id } = await asked
    const environment = jobEnvironment(h, String(id))

    started.quit()

    return { environment, folder: readFileSync(path.join(h.clusterHome, `workdir.${id}`), 'utf8').trim() }
  }

  test('is that of the chat`s shell, as before F39, with its folder and its limits', async () => {
    const before = await given('off')
    const now = await given('on')

    expect(now.folder).toBe(before.folder)
    expect(now.folder).toBe(path.join(realpathSync(h.project), 'sub'))

    const limits = Object.keys(now.environment).filter(name => name.startsWith('SLURM_RLIMIT_'))

    // `sbatch` writes these itself when it is given no file.
    expect(limits.length).toBeGreaterThan(5)
    expect(limits.every(name => /^\d+$/.test(now.environment[name]!))).toBe(true)

    const rest = ({ environment }: typeof now) =>
      Object.fromEntries(Object.entries(environment).filter(([name]) => !name.startsWith('SLURM_RLIMIT_') && !['_', 'OLDPWD', 'SHLVL'].includes(name)))

    expect(rest(now)).toEqual(rest(before))
    expect(rest(now)).toMatchObject({ EMPTY: '', SPACED: 'a  b', TWO_LINES: 'one\ntwo' })
    expect(rest(now)).not.toHaveProperty('SBATCH_ARRAY_INX')
    expect(rest(now)).not.toHaveProperty('not_exported')
  }, 60_000)

  test('leaves no file behind, and a settings file of the chat`s reaches the job, not the sbatch of main', async () => {
    const started = await app()

    await run('chat-1', 'export SLURM_CONF=/nonexistent/of-the-agent')

    const asked = ask('submit', { chat: 'chat-1', script: file, ...JOB })
    const shown = await dialog(started)

    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })

    const { job_id: id } = await asked

    expect(jobEnvironment(h, String(id)).SLURM_CONF).toBe('/nonexistent/of-the-agent')
    expect(jobEnvironment(h, String(id)).PATH).not.toContain('slurm-')
    expect(await run('chat-1', 'ls -a "$HOME"/.athena-hpc/state/*')).toMatchObject({ output: expect.not.stringContaining('job-env') })
  }, 40_000)
})

describe.skipIf(!posix)('a cluster whose Slurm is not only root`s', () => {
  test('in a project nothing is submitted, and the answer says why; a chat of no project goes on as before', async () => {
    const started = await app('chat-1', { slurmTrust: null })

    expect(await ask('submit', { chat: 'chat-1', script: file, ...JOB })).toEqual({ status: 'slurm_not_trusted' })
    expect(existsSync(path.join(h.clusterHome, 'sbatch.log'))).toBe(false)

    await started.chat('chat-2')

    const asked = ask('submit', { chat: 'chat-2', script: file, ...JOB })
    const shown = await dialog(started)

    started.invoke(HPC_JOB_CHANNELS.answer, { action: 'submit', id: shown.id, values: hpcJobTexts(shown.values) })
    expect((await asked).status).toBe('submitted')
  }, 40_000)

  test('a program, its folder, or what a link leads to that others may write is not Slurm`s own', async () => {
    const trust = slurmTrust(h)
    const sbatch = path.join(slurmFolder(h), 'sbatch')

    const find = async (changed: Partial<typeof trust> = {}) => {
      const programs = new HpcSlurmPrograms({ on: () => true, trust: { ...trust, ...changed } })

      const before = h.cluster.client

      h.node.drop()
      await vi.waitFor(async () => {
        expect(await h.cluster.signInQuietly()).toBeNull()
        expect(h.cluster.client).not.toBe(before)
      })

      return programs.of(h.cluster.client!)
    }

    expect(await find()).toMatchObject({ programs: { sacct: path.join(slurmFolder(h), 'sacct'), sbatch } })
    chmodSync(sbatch, 0o777)
    expect(await find()).toBe('not_found')
    chmodSync(sbatch, 0o755)
    chmodSync(slurmFolder(h), 0o777)
    expect(await find()).toBe('not_found')
    chmodSync(slurmFolder(h), 0o755)
    expect(await find({ owner: 0 })).toBe('not_found')
    // One it can do without.
    chmodSync(path.join(slurmFolder(h), 'sacct'), 0o777)
    expect(await find()).toMatchObject({ programs: { sacct: null, sbatch } })
  }, 40_000)

  test('of the folders the profile names, only those nobody else may write to are kept', async () => {
    const trust = slurmTrust(h)
    const open = path.join(slurmFolder(h), 'open')
    const closed = path.join(slurmFolder(h), 'closed')

    for (const folder of [open, closed]) {
      mkdirSync(folder)
    }

    chmodSync(open, 0o777)
    writeFileSync(trust.profile, `export PATH="${open}:.::${closed}:${slurmFolder(h)}" LD_LIBRARY_PATH="${open}:${closed}:" SLURM_CONF=/etc/a/slurm.conf\n`)
    await h.cluster.signInQuietly()

    expect(await new HpcSlurmPrograms({ on: () => true, trust }).of(h.cluster.client!)).toMatchObject({
      environment: {
        LD_LIBRARY_PATH: closed,
        PATH: `${closed}:${slurmFolder(h)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SLURM_CONF: '/etc/a/slurm.conf'
      }
    })
  }, 40_000)

  test('an administrator can name who else its programs may belong to, but never the user', async () => {
    await h.cluster.signInQuietly()

    const mine = slurmTrust(h)
    // Nobody's number: what root has is then somebody else's.
    const nobodys = { owner: 424_242, profile: '/nonexistent', top: '/' }

    const ls = async (owners: string[], folder: null | string = null) =>
      (await findHpcPrograms(h.cluster.client!, ['ls'], [], nobodys, { folder, owners }))?.programs.ls

    expect(await ls([])).toBeNull()
    expect(await ls(['nobody-of-that-name'])).toBeNull()
    expect(await ls(['nobody-of-that-name', 'root'])).toBe('/bin/ls')

    const own = { folder: slurmFolder(h), owners: [ME] }

    expect((await findHpcPrograms(h.cluster.client!, ['sbatch'], [], { ...mine, owner: 424_242 }, own))?.programs.sbatch).toBeNull()
  }, 40_000)

  test('an administrator can name the folder of its programs: they are looked for there alone, by the same rule', async () => {
    await h.cluster.signInQuietly()

    // The profile of the cluster does not have it.
    const trust = { ...slurmTrust(h), profile: '/nonexistent' }
    let site: HpcSlurmSite = { folder: null, owners: [] }
    const programs = new HpcSlurmPrograms({ on: () => true, site: () => site, trust })
    const client = h.cluster.client!

    expect(await programs.of(client)).toBe('not_found')
    // The config is read again on the same connection.
    site = { folder: slurmFolder(h), owners: [] }
    expect(await programs.of(client)).toMatchObject({ programs: { sbatch: path.join(slurmFolder(h), 'sbatch') } })
    // Another way to write it, so that it is looked at again.
    site = { folder: `${slurmFolder(h)}/.`, owners: [] }
    chmodSync(slurmFolder(h), 0o777)
    expect(await programs.of(client)).toBe('not_found')
    chmodSync(slurmFolder(h), 0o755)
  }, 40_000)

  test('a cancel before the programs are known asks for them first, and does not run when nobody answers', async () => {
    const folder = planted()

    writeFileSync(path.join(h.clusterHome, '.bash_profile'), `export PATH=${folder}:$PATH\n`)
    await h.cluster.signInQuietly()
    writeFileSync(path.join(h.clusterHome, 'squeue.txt'), `7${S}7${S}${ME}\n8${S}8${S}${ME}\n`)

    const programs = new HpcSlurmPrograms({ on: () => true, trust: slurmTrust(h) })
    const client = h.cluster.client!

    // One whose first question for them is lost.
    const lost = new Proxy(client, {
      get: (from, name) => {
        const value = Reflect.get(from, name)

        return name === 'exec'
          ? (line: string, ...rest: unknown[]) => {
              if (line.includes('HOME=/nonexistent')) {
                throw new Error('gone')
              }

              return value.call(from, line, ...rest)
            }
          : typeof value === 'function'
            ? value.bind(from)
            : value
      }
    })

    programs.watch(lost)
    expect(await cancelHpcJob(lost, '7', 10_000)).toBe('unreachable')
    expect(await cancelHpcJobs(lost, ['7'], 10_000)).toBe('unreachable')
    expect(slurmCalls(h, 'scancel')).toEqual([])

    programs.watch(client)
    expect(await cancelHpcJob(client, '7', 10_000)).toMatchObject({ outcome: 'cancelled' })
    expect(await cancelHpcJobs(client, ['8'], 10_000)).toEqual({ cancelled: ['8'], failed: [] })
    expect(ran(folder)).toBe('')
  }, 40_000)

  test('they are asked for once for each connection, and never while row F39 is off', async () => {
    const asked = () => h.node.commands.filter(line => line.includes('HOME=/nonexistent')).length
    const started = await main(h)

    await h.cluster.signInQuietly()
    await started.chat('chat-1')
    await ask('jobs', { chat: 'chat-1' })
    await vi.waitFor(() => expect(asked()).toBe(1))
    started.quit()

    const before = await main(h, { features: { F39: 'off' } })

    await before.chat('chat-2')
    await ask('jobs', { chat: 'chat-2' })
    expect(asked()).toBe(1)
  }, 40_000)
})
