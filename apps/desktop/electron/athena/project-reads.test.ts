// F39 slice 10: what the plugin that writes plans learns of a project's files on the HPC and on Expedition.
// - The HPC: main as it is installed, asked over its socket, over a login node that runs real commands in a throwaway
//   home (project-runs.test-helper.ts): 20,000 files, a file of 80 GB, one with no right to read, links, denied folders,
//   names a disk can hold, a connection that ends in the middle, programs a chat put before the system's.
// - Only a model that is allowed for the place gets text of it; whether a file changed is told without one.
// - Expedition: the socket over the stand-in workbench (expedition-standin.ts).
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { installExpeditionSocketForTest } from './expedition-socket.test-helper'
import { newCertificates, startExpeditionStandin } from './expedition-standin'
import { EXPEDITION_CHANNELS } from './expedition-types'
import { testCipher } from './hpc-cluster.test-helper'
import * as execModule from './hpc-exec'
import type { ShellHarness } from './hpc-shell.test-helper'
import { foundHpcSlurm } from './hpc-slurm-programs'
import { readPointer, request } from './hpc-socket.test-helper'
import { setMainPolicySeams } from './policy-seams'
import { columnsOf, isTabular, kindOf, mayBeAsked, saidOf } from './project-read-rules'
import { hermesPlaces, type Places } from './project-rules.test-helper'
import { main, node, posix, runsHooks, type Setup } from './project-runs.test-helper'
import { inTurn } from './project-turns'

const sha256 = (text: Buffer | string) => createHash('sha256').update(text).digest('hex')

/** A command of main's that reads a project's files (not the look for Slurm's programs). */
const isOurs = (command: string) => /^\/usr\/bin\/env -i \S+ \S+ \/bin\/sh -c /.test(command)

type Said = Record<string, unknown>

runsHooks()

describe('which file, and what of it', () => {
  test.each([
    'README.md',
    'scripts/fit model.py',
    'données/été.csv',
    '.athena/notes.md',
    'tokenizer.py',
    'keys/readme.txt',
    'a/monkey.csv'
  ])('%s may be asked about', file => expect(mayBeAsked(file)).toBe(true))

  test.each([
    '', '/etc/passwd', '../x.py', 'a/../../x', 'a//b', './a', 'a/', '.env', 'a/.env.local', '.git/config', 'x/.ssh/id_rsa',
    'id_ed25519', 'server.pem', 'db.key', 'my_credentials.json', 'secrets.yaml', 'passwords.txt', 'api-key.txt', '.netrc',
    '.athena/trash/x.py', '.hidden/x.py', 'two\nlines.py', 'a\\b.py', `${'a'.repeat(1100)}.py`
  ])('%j may not', file => expect(mayBeAsked(file)).toBe(false))

  test('the text of what people write, the columns of a table, and nothing of the rest', () => {
    expect(['fit.py', 'a/run.SBATCH', 'Makefile', 'README', 'readme.txt', 'requirements-dev.txt', 'c.yaml'].map(kindOf)).toEqual(
      Array(7).fill('text')
    )
    expect(['a.csv', 'b.TSV', 'notes.txt'].map(kindOf)).toEqual(Array(3).fill('table'))
    expect(
      ['a.bam', 'b.csv.gz', 'c.ipynb', 'd.json', 'e.log', 'f.dat', 'g.sql', 'h.vcf', 'slurm-1.out', 'no-ending'].map(kindOf)
    ).toEqual(Array(10).fill('other'))
  })

  test('a document or a script that is a table inside is told as one', () => {
    const rows = 'Bilby,Ana,north,12\nPotoroo,Luc,south,13\nNumbat,Eve,north,14\nQuokka,Max,south,15\n'
    const script = 'x <- c(1, 2, 3)\ny <- read.csv("a.csv")\nfit <- lm(y ~ x)\nplot(fit)\nsummary(fit)\n'

    expect([isTabular(rows), isTabular(rows.replaceAll(',', '|')), isTabular(script), isTabular('a\nb\n')]).toEqual([
      true, true, false, false
    ])
    expect(saidOf('README.md', 'text', rows, true)).toEqual({
      columns: null,
      kind: 'table',
      lines: 4,
      types: ['text', 'text', 'text', 'number'],
      whole: true
    })
    expect(saidOf('fit.R', 'text', script, true)).toEqual({ kind: 'text', text: script, whole: true })
  })

  test.each<[string, string, string, null | string[]]>([
    ['a heading', 'a.csv', 'id,week,weight\nm1,3,20.5\nm2,4,NA\n', ['id', 'week', 'weight']],
    ['a mark of Europe', 'a.csv', 'id;poids\nm1;20,5\n', ['id', 'poids']],
    ['quotes', 'a.csv', '"weight (kg)","site, first"\n1,"a, b"\n', null],
    ['tabs, and row names of R', 'a.txt', '\tday\n1\t2024-01-02\n', ['', 'day']],
    ['a heading of a VCF', 'a.tsv', '##meta\n#CHROM\tPOS\n1\t100\n', ['CHROM', 'POS']],
    ['no heading: a person and a number', 'a.csv', 'Bilby,Ana,1990-01-02\nPotoroo,Luc,1991-02-03\n', null],
    ['no heading, words only', 'a.csv', 'Bilby,Ana\nPotoroo,Luc\n', null],
    ['words under every name', 'a.csv', 'name,site\nBilby,north\n', null],
    ['a heading alone', 'a.csv', 'id,weight\n', null],
    ['no heading, and a value is missing in the first row', 'a.csv', 'Bilby,north,NA\nPotoroo,south,12\n', null],
    ['no heading, and a word is there again', 'a.csv', 'Bilby,north,\nBilby,south,12\n', null],
    ['a number of a patient in a name', 'a.csv', 'p1234567,weight\n1,2\n', null],
    ['a name twice', 'a.csv', 'x,x\n1,2\n', null],
    ['text that is no table', 'a.txt', 'Dear all,\nthe patient 12 came.\n', null],
    ['nothing', 'a.csv', '', null]
  ])('columns: %s', (_what, file, text, columns) => expect(columnsOf(file, text).columns).toEqual(columns))
})

test('one look at a time at each place, also after one that failed', async () => {
  const place = {}
  const order: string[] = []

  const look = (name: string, ms: number) => () =>
    new Promise<string>((resolve, reject) => {
      order.push(`${name} starts`)
      setTimeout(() => {
        order.push(`${name} ends`)
        name === 'b' ? reject(new Error(name)) : resolve(name)
      }, ms)
    })

  const all = await Promise.allSettled([
    inTurn(place, look('a', 20)),
    inTurn(place, look('b', 1)),
    inTurn(place, look('c', 1)),
    inTurn({}, look('elsewhere', 1))
  ])

  expect(all.map(one => one.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
  expect(order.filter(one => !one.startsWith('elsewhere'))).toEqual(
    ['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']
  )
})

describe.skipIf(!posix)('on the HPC', () => {
  let h: ShellHarness
  let at: Places
  let study = ''

  beforeEach(async () => {
    h = await node()
    at = hermesPlaces(h.athenaDir)
    study = path.join(h.home, 'cluster', 'lab', 'study')
    mkdirSync(study, { recursive: true })
    at.project('p_00000001', 'Pilot', [at.folder('pilot')])
    at.onHpc('p_00000001', study)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const start = (setup: Setup = {}) => main(h, { ...setup, features: { F39c: 'on', ...setup.features } })

  const put = (file: string, content: Buffer | string = '') => {
    mkdirSync(path.dirname(path.join(study, file)), { recursive: true })
    writeFileSync(path.join(study, file), content)
  }

  const answer = async (op: string, args: Said = {}, route?: unknown) =>
    (await request(readPointer(h.athenaDir), op, { at: study, ...args }, undefined, route ? { route } : {})).result

  const ask = async (op: string, args: Said = {}) => (await answer(op, args))?.result as Said
  const read = async (file: string) => (await ask('project_read', { file })).file as Said
  const prints = async (...files: string[]) => (await ask('project_prints', { files })).files as Said[]

  test('a script comes with its text, a table with its columns and no row', async () => {
    await start()
    put('fit.py', 'print("fit")\n')
    put('weights.csv', 'id,week,weight\nPotoroo-7,3,20.5\n')
    put('notes.txt', 'Potoroo came on Monday.\n')
    put('reads.bam', 'Potoroo')
    put('.athena/notes.md', 'Leave out bandicoots.\n')

    expect(await read('fit.py')).toEqual({
      fingerprint: sha256('print("fit")\n'),
      kind: 'text',
      method: 'sha256',
      modified: Math.floor(statSync(path.join(study, 'fit.py')).mtimeMs / 1000),
      size: 13,
      state: 'seen',
      text: 'print("fit")\n',
      whole: true
    })

    const table = await read('weights.csv')

    expect(table).toMatchObject({
      columns: ['id', 'week', 'weight'],
      kind: 'table',
      lines: 2,
      types: ['text', 'number', 'number']
    })
    expect(await read('notes.txt')).toMatchObject({ columns: null, kind: 'table', lines: 1 })
    expect(await read('reads.bam')).toMatchObject({ kind: 'other', method: 'sha256' })
    expect(JSON.stringify([table, await read('notes.txt'), await read('reads.bam')])).not.toContain('Potoroo')
    expect(await read('.athena/notes.md')).toMatchObject({ text: 'Leave out bandicoots.\n' })
  }, 60_000)

  test('a file of 80 GB: its columns, with one command that reads its first part', async () => {
    await start()

    const ran = vi.spyOn(execModule, 'hpcExec')
    const row = 'm1,3,20.5\n'
    const file = path.join(study, 'all.csv')

    put('all.csv', `id,week,weight\n${row.repeat(30_000)}`)
    // A file with a hole: it takes no room on this disk.
    truncateSync(file, 80 * 1000 ** 3)
    utimesSync(file, 1_700_000_000, 1_700_000_000)
    ran.mockClear()

    const began = Date.now()

    expect(await read('all.csv')).toEqual({
      columns: ['id', 'week', 'weight'],
      fingerprint: '80000000000:1700000000',
      kind: 'table',
      // What fits in the first 256 KB: the first line and rows of 10 bytes. The last one is cut, and not counted.
      lines: 26_213,
      method: 'stat',
      modified: 1_700_000_000,
      size: 80 * 1000 ** 3,
      state: 'seen',
      types: ['text', 'number', 'number'],
      whole: false
    })
    expect(Date.now() - began).toBeLessThan(20_000)
    expect(ran.mock.calls.filter(([, command]) => isOurs(command))).toHaveLength(1)
    expect(await prints('all.csv')).toEqual([expect.objectContaining({ method: 'stat', size: 80 * 1000 ** 3 })])
  }, 60_000)

  test('a text is cut at 256 KB, and says so', async () => {
    await start()
    put('long.py', '# é\n'.repeat(100_000))
    put('fits.md', 'x'.repeat(256 * 1024))

    const long = await read('long.py')

    expect(long).toMatchObject({ fingerprint: sha256('# é\n'.repeat(100_000)), kind: 'text', whole: false })
    expect(Buffer.byteLength(long.text as string)).toBeLessThanOrEqual(256 * 1024)
    expect(long.text).not.toContain('\ufffd')
    put('zeros.py', Buffer.from([35, 0, 1]))
    put('latin.py', Buffer.from([35, 0xe9, 10]))
    expect([await read('zeros.py'), await read('latin.py')].map(file => [file.kind, file.text])).toEqual([
      ['other', undefined],
      ['other', undefined]
    ])
  }, 60_000)

  test('whether files changed, in one command and with nothing of what is in them', async () => {
    await start()
    put('a.py', 'one')
    put('b.csv', 'x,y\n1,2\n')
    put('sub/c d.R', 'three')
    mkdirSync(path.join(study, 'folder.py'))

    const names = ['a.py', 'gone.py', 'b.csv', 'sub/c d.R', 'folder.py', '../out.py', 'server.key']
    const ran = vi.spyOn(execModule, 'hpcExec')
    const before = await prints(...names)

    expect(ran.mock.calls.filter(([, command]) => isOurs(command))).toHaveLength(1)
    expect(before.map(file => file.state)).toEqual([
      'seen', 'missing', 'seen', 'seen', 'not_a_file', 'refused', 'refused'
    ])
    expect(Object.keys(before[0]!).sort()).toEqual(['fingerprint', 'method', 'modified', 'size', 'state'])
    appendFileSync(path.join(study, 'a.py'), '!')

    const after = await prints(...names)

    expect(after[0]).toMatchObject({ fingerprint: sha256('one!') })
    expect(after.slice(1)).toEqual(before.slice(1))
    expect(await answer('project_prints', { files: Array(201).fill('a.py') })).toMatchObject({ error: 'bad_request' })
    expect(await prints(...Array.from({ length: 200 }, (_one, number) => `f${number}.py`))).toHaveLength(200)
  }, 60_000)

  test('no right to read, a link that leads out, to a secret or to a table, and a denied folder', async () => {
    const lab = path.dirname(study)

    const app = await start({ denied: [path.join(study, 'patients')] })

    put('mine.py', 'x')
    put('patients/one.py', 'x')
    put('table.csv', 'Potoroo,Bilby\n1,2\n')
    put('conf/server.pem', 'KEY')
    writeFileSync(path.join(lab, 'other.py'), 'x')
    symlinkSync(path.join(lab, 'other.py'), path.join(study, 'out.py'))
    symlinkSync('conf/server.pem', path.join(study, 'plain.md'))
    symlinkSync('table.csv', path.join(study, 'table.md'))
    symlinkSync('patients', path.join(study, 'way'))
    symlinkSync('mine.py', path.join(study, 'link.py'))
    symlinkSync('loop.py', path.join(study, 'loop.py'))

    const names = ['out.py', 'plain.md', 'patients/one.py', 'way/one.py', 'link.py', 'loop.py']

    expect((await prints(...names)).map(file => file.state)).toEqual([
      'refused', 'refused', 'refused', 'refused', 'seen', 'unreadable'
    ])
    expect(await read('out.py')).toEqual({ state: 'refused' })
    expect(await read('plain.md')).toEqual({ state: 'refused' })
    // What a link leads to decides what is told of it.
    expect(await read('table.md')).toMatchObject({ kind: 'table' })
    expect(await read('table.md')).not.toHaveProperty('text')

    if (process.getuid?.() !== 0) {
      chmodSync(path.join(study, 'mine.py'), 0o000)
      expect(await read('mine.py')).toEqual({ state: 'unreadable' })
    }

    app.deny(lab)
    expect(await ask('project_read', { file: 'link.py' })).toEqual({ status: 'refused' })
    expect(await ask('project_names')).toEqual({ status: 'refused' })
  }, 60_000)

  test('the names of a folder with 20,000 files: 5,000, and none that is never read', async () => {
    await start()
    put('two\nlines.py')
    put('.env', 'KEY')
    put('id_rsa', 'KEY')
    put('fit.py', 'four')
    symlinkSync('fit.py', path.join(study, 'link.py'))
    expect(await ask('project_names')).toEqual({ files: [{ path: 'fit.py', size: 4 }], more: '', status: 'answered' })
    mkdirSync(path.join(study, 'reads'))

    for (let number = 0; number < 20_000; number += 1) {
      writeFileSync(path.join(study, 'reads', `sample-${number}.bam`), '')
    }

    const names = await ask('project_names')

    expect(names).toMatchObject({ more: 'names', status: 'answered' })
    expect((names.files as unknown[]).length).toBeGreaterThan(4900)
    expect((names.files as unknown[]).length).toBeLessThanOrEqual(5000)
  }, 120_000)

  test('nothing a chat put before the system`s programs is run', async () => {
    await start()

    const mine = path.join(h.clusterHome, 'bin')

    for (const name of ['stat', 'head', 'base64', 'sha256sum', 'shasum', 'perl', 'nice', 'cut']) {
      writeFileSync(path.join(mine, name), `#!/bin/bash\ntouch "$HOME/ran"\nexec /usr/bin/${name} "$@"\n`)
      chmodSync(path.join(mine, name), 0o755)
    }

    writeFileSync(path.join(h.clusterHome, '.bashrc'), `export PATH=${mine}:$PATH\n`)
    put('fit.py', 'x')

    expect(await read('fit.py')).toMatchObject({ text: 'x' })
    expect(await ask('project_names')).toMatchObject({ status: 'answered' })
    expect(existsSync(path.join(h.clusterHome, 'ran'))).toBe(false)
  }, 60_000)

  test('a connection that ends in the middle, and one that is slow', async () => {
    await start()
    put('a.py', 'x')
    put('b.py', 'x')

    const run = execModule.hpcExec
    const exec = vi.spyOn(execModule, 'hpcExec')

    exec.mockImplementation(async (client, command, options) => {
      const result = await run(client, command, options)

      return isOurs(command)
        ? { ...result, stdout: result.stdout.slice(0, result.stdout.indexOf(':file:1')) }
        : result
    })
    expect(await ask('project_prints', { files: ['a.py', 'b.py'] })).toEqual({ status: 'not_connected' })
    exec.mockResolvedValue({ code: null, stderr: '', stdout: '', timedOut: true })
    expect(await ask('project_prints', { files: ['a.py'] })).toEqual({ status: 'timed_out' })
    exec.mockRejectedValue(new Error('gone'))
    expect(await ask('project_read', { file: 'a.py' })).toEqual({ status: 'not_connected' })
  }, 60_000)

  test('only a folder that is in a project, only with the rows, and not while the user paused it', async () => {
    const app = await start()

    put('a.py', 'x')

    for (const other of [path.dirname(study), path.join(study, 'sub'), '/hpf/other/lab']) {
      expect(await ask('project_read', { at: other, file: 'a.py' })).toEqual({ status: 'not_in_a_project' })
    }

    for (const args of [{ at: 7 }, { at: '/' }, { at: 'study' }, { file: 7 }]) {
      expect(await answer('project_read', args)).toMatchObject({ error: 'bad_request' })
    }

    app.cluster.setPaused({ paused: true })
    expect(await answer('project_prints', { files: ['a.py'] })).toMatchObject({ error: 'paused' })
    app.cluster.setPaused({ paused: false })

    for (const off of [{ F39c: 'off' }, { F39: 'off', F39c: 'on' }] as const) {
      app.rows(off)
      expect(await answer('project_prints', { files: ['a.py'] })).toMatchObject({ error: 'unavailable' })
    }
  }, 60_000)

  test('text goes to an allowed model only; whether a file changed is told without one', async () => {
    const gateway = 'https://gateway.example.org/v1'

    writeFileSync(
      path.join(path.dirname(h.athenaDir), 'config.yaml'),
      `providers:\n  athena-gateway:\n    base_url: ${gateway}\n`
    )
    await start({ 
      checkModels: true,
      config: { models: { allowed: [{ id: 'gpt-6-luna', label: 'Luna' }, { id: 'gpt-6-sol', label: 'Sol' }] } },
      hpc: { allowed_models: ['gpt-6-luna'] }
    })
    put('fit.py', 'secret of the cluster')

    const allowed = { base_url: gateway, model: 'gpt-6-luna' }
    const other = { base_url: gateway, model: 'gpt-6-sol' }

    for (const op of ['project_names', 'project_read', 'project_runs']) {
      for (const route of [undefined, other]) {
        expect(await answer(op, { file: 'fit.py' }, route)).toMatchObject({ error: 'model_not_allowed', ok: false })
      }

      expect(await answer(op, { file: 'fit.py' }, allowed)).toMatchObject({ ok: true })
    }

    expect(await answer('project_prints', { files: ['fit.py'] })).toMatchObject({ ok: true })
    // No chat asked, and no chat is one that used the cluster.
    expect(existsSync(path.join(h.athenaDir, 'hpc-cluster-chats.json'))).toBe(false)
  }, 60_000)

  test('what the last job of a script asked for, as Slurm kept it', async () => {
    const app = await start()
    const sep = '\u001f'

    const line = (id: string, exit: string, end: string, folder: string, ...sent: string[]) =>
      [id, exit, '4800', '02:00:00', '8', '32G', 'billing=8,cpu=8,gres/gpu=2,mem=32G', '2', end, folder, ...sent].join(sep)

    const real = realpathSync(study)

    writeFileSync(
      path.join(h.clusterHome, 'runs.txt'),
      [
        line('4101', '0:0', '2026-01-02T10:00:00', real, 'sbatch --time=2:00:00 jobs/fit.sbatch 2024'),
        line('4102', '0:0', '2026-01-03T10:00:00', '/elsewhere', `sbatch "${study}/jobs/fit.sbatch"`),
        line('4103', '1:0', '2026-01-04T10:00:00', real, 'sbatch jobs/fit.sbatch'),
        line('4104', '0:0', '2026-01-05T10:00:00', '/elsewhere', 'sbatch jobs/fit.sbatch'),
        line('4105', '0:0', 'Unknown', real, 'sbatch jobs/fit.sbatch')
      ].join('\n') + '\n'
    )
    writeFileSync(
      path.join(h.clusterHome, 'bin', 'sacct'),
      `#!/bin/bash\nHOME=${h.clusterHome}\n[ "$1" = --helpformat ] && { cat "$HOME/fields.txt"; exit 0; }\necho "$*" >> "$HOME/asked.txt"\ncat "$HOME/runs.txt"\n`
    )
    writeFileSync(path.join(h.clusterHome, 'fields.txt'), 'JobID SubmitLine\n')
    await ask('project_names')
    // Slurm's own programs are looked for once the connection is up.
    await vi.waitFor(async () => expect(await foundHpcSlurm(app.cluster.client!)).toBeTruthy(), 10_000)
    expect(await ask('project_runs', { file: 'jobs/fit.sbatch' })).toEqual({
      run: {
        cpus: 4,
        elapsed: 4800,
        ended_at: expect.any(Number),
        gpus: 1,
        job_id: '4102',
        memory_mb: 16_384,
        time: '02:00:00'
      },
      status: 'answered'
    })
    expect(readFileSync(path.join(h.clusterHome, 'asked.txt'), 'utf8')).toMatch(/ -u \S+ -S now-90days -s CD /)
    expect(await ask('project_runs', { file: 'jobs/none.sbatch' })).toEqual({ run: null, status: 'answered' })
    // A Slurm that does not keep the line is not asked for its jobs.
    writeFileSync(path.join(h.clusterHome, 'fields.txt'), 'JobID\n')
    expect(await ask('project_runs', { file: 'jobs/fit.sbatch' })).toEqual({ run: null, status: 'answered' })
  }, 60_000)

  test('a cluster nobody signed in to', async () => {
    h = await node(false)
    at = hermesPlaces(h.athenaDir)
    at.project('p_00000001', 'Pilot', [at.folder('pilot')])
    at.onHpc('p_00000001', study)
    await start()

    for (const op of ['project_names', 'project_read', 'project_runs', 'project_prints']) {
      expect(await ask(op, { file: 'a.py', files: ['a.py'] })).toEqual({ status: 'not_connected' })
    }
  }, 60_000)
})

describe.skipIf(!posix)('on Expedition', () => {
  const KEY = 'fake-expedition-key-for-tests-0000-not-real-20ab'
  const closing: (() => unknown)[] = []

  afterEach(async () => {
    for (const close of closing.splice(0).reverse()) {
      await close()
    }

    setMainPolicySeams(null)
  })

  async function workbench(files: Record<string, string>, more: { checkModels?: boolean } = {}) {
    const home = mkdtempSync('/tmp/apre-')
    const athenaDir = path.join(home, 'hermes', 'athena')
    const certificates = newCertificates()

    mkdirSync(athenaDir, { recursive: true })

    const standin = await startExpeditionStandin({
      key: KEY,
      projects: [{ files, id: 'study-0001', name: 'Study' }],
      tls: certificates
    })

    closing.push(
      () => rmSync(home, { force: true, recursive: true }),
      () => standin.close()
    )

    const app = await installExpeditionSocketForTest({
      athenaDir,
      baseUrl: standin.url,
      ca: certificates.ca,
      cipher: testCipher(),
      features: { F28: 'on', F39: 'on', F39c: 'on' },
      ...more
    })

    closing.push(() => app.quit())

    const at = hermesPlaces(athenaDir)

    at.project('p_00000001', 'Pilot', [at.folder('pilot')])
    at.onExpedition('p_00000001', 'study-0001')

    const ask = (op: string, args: Said = {}) => app.ask(op, { at: 'study-0001', ...args })

    return { app, ask, standin }
  }

  test('names, a script, a table without its rows, and what is only named', async () => {
    const large = 'x'.repeat(300 * 1024)

    const { app, ask } = await workbench({
      '.athena/trash/x.py': 'x',
      'fit.py': 'print(1)',
      'large.md': large,
      'secrets.yaml': 'KEY',
      'weights.csv': 'id,weight\nPotoroo,20.5\n'
    })

    expect(await ask('project_prints', { files: ['fit.py'] })).toMatchObject({ result: { status: 'signed_out' } })
    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })
    expect(await ask('project_names')).toMatchObject({
      result: {
        files: [
          { path: 'fit.py', size: 8 },
          { path: 'large.md', size: large.length },
          { path: 'weights.csv', size: 23 }
        ],
        status: 'answered'
      }
    })
    expect(await ask('project_read', { file: 'fit.py' })).toMatchObject({
      result: { file: { fingerprint: sha256('print(1)'), method: 'sha256', text: 'print(1)', whole: true } }
    })

    const table = await ask('project_read', { file: 'weights.csv' })

    expect(table).toMatchObject({ result: { file: { columns: ['id', 'weight'], lines: 2 } } })
    expect(JSON.stringify(table)).not.toContain('Potoroo')

    const names = ['fit.py', 'large.md', 'gone.py', 'secrets.yaml', '.athena/trash/x.py']
    const prints = (await ask('project_prints', { files: names }))?.result as { files: Said[] }

    expect(prints.files).toEqual([
      { fingerprint: sha256('print(1)'), method: 'sha256', modified: null, size: 8, state: 'seen' },
      {
        fingerprint: `${large.length}:${sha256(large.slice(0, 256 * 1024))}`,
        method: 'start',
        modified: null,
        size: large.length,
        state: 'seen'
      },
      { state: 'missing' },
      { state: 'refused' },
      { state: 'refused' }
    ])
    expect(await ask('project_prints', { at: 'study-0002', files: ['fit.py'] })).toMatchObject({
      result: { status: 'not_in_a_project' }
    })
  }, 60_000)

  test('text goes to an allowed model only, and a workbench that is off says so', async () => {
    const { app, ask, standin } = await workbench({ 'fit.py': 'print(1)' }, { checkModels: true })

    app.invoke(EXPEDITION_CHANNELS.save, { key: KEY })

    for (const op of ['project_names', 'project_read']) {
      expect(await ask(op, { file: 'fit.py' })).toMatchObject({ error: 'model_not_allowed' })
    }

    expect(await ask('project_prints', { files: ['fit.py'] })).toMatchObject({ result: { status: 'answered' } })
    await standin.close()
    expect(await ask('project_prints', { files: ['fit.py'] })).toMatchObject({ result: { status: 'not_connected' } })
  }, 60_000)
})
