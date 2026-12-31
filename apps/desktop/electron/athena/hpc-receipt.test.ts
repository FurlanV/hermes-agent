// F39 slice 02: the receipt of a submission, with a real bash in a throwaway home and a stand-in `sbatch`.
// - One token submits once, also when two commands run at the same time; the second one is told the id.
// - The job gets the environment, the folder and the umask it got without the receipt.
// - Nothing is submitted when the receipt cannot be made, or when a look said before that nothing was.
// - Whatever a path holds is a path, and no function of the agent's shell takes the place of a program.
// - Old receipts go, and nothing else does.
import { execFile, execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { hpcReceiptCommand, lookForHpcReceipts, openHpcReceipts, readHpcReceiptAnswer, removeOldHpcReceipts } from './hpc-receipt'
import { type ShellHarness, startShellHarness } from './hpc-shell.test-helper'

const posix = process.platform !== 'win32'
const TOKEN = 'a1b2c3d4e5f60718'
const TAG = `athena:0123456789ab:${TOKEN}`

/** Writes down what it was given; `sbatch.says` and `sbatch.code` are its answer. */
const SBATCH = String.raw`#!/bin/bash
echo "$PWD $(umask) $*" >> "$HOME/calls"
env | sort > "$HOME/env"
sleep 0.1
cat "$HOME/sbatch.says" 2>/dev/null || echo 4242
exit $(cat "$HOME/sbatch.code" 2>/dev/null || echo 0)
`

let home: string
let root: string

beforeEach(() => {
  home = realpathSync(mkdtempSync('/tmp/ahrc-'))
  root = path.join(home, `it's "a" $HOME`, '.athena', 'runs')
  mkdirSync(path.join(home, 'bin'))
  writeFileSync(path.join(home, 'bin', 'sbatch'), SBATCH)
  chmodSync(path.join(home, 'bin', 'sbatch'), 0o755)
})

afterEach(() => {
  execFileSync('/bin/chmod', ['-R', 'u+rwX', home])
  rmSync(home, { force: true, recursive: true })
})

const ENV = () => ({ EXTRA: 'the user`s', HOME: home, PATH: `${home}/bin:/usr/bin:/bin`, SBATCH_ARRAY_INX: '0-9' })
const command = (sbatch = `'sbatch' '--parsable' '/x/a job.sh'`) => hpcReceiptCommand({ root, sbatch, tag: TAG, token: TOKEN })

/** Run it as the chat's shell does: in an `eval`, after `before`. */
function run(text = command(), before = ''): Promise<{ code: number; output: string }> {
  return new Promise(resolve => {
    execFile('/bin/bash', ['--noprofile', '--norc', '-c', `${before}\neval "$1"`, 'x', text], { cwd: home, env: ENV() }, (error, stdout) =>
      resolve({ code: error ? Number(error.code) : 0, output: stdout })
    )
  })
}

const calls = (): string[] => (existsSync(path.join(home, 'calls')) ? readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n') : [])

const says = (text: string, code = 0) => {
  writeFileSync(path.join(home, 'sbatch.says'), text)
  writeFileSync(path.join(home, 'sbatch.code'), String(code))
}

const files = (): string[] => readdirSync(path.join(root, TOKEN)).sort()

describe.skipIf(!posix)('the command that submits once', () => {
  test('the id is written down; the second command submits nothing and answers with it', async () => {
    const first = await run()

    expect(first.code).toBe(0)
    expect(readHpcReceiptAnswer(first.output, TOKEN)).toEqual({ did: 'id', id: '4242', text: '4242\n\n' })
    expect(readFileSync(path.join(root, TOKEN, 'id'), 'utf8')).toBe('4242\n')
    expect(readFileSync(path.join(root, TOKEN, 'begun'), 'utf8')).toBe(`${TAG}\n`)

    expect(readHpcReceiptAnswer((await run()).output, TOKEN)).toMatchObject({ did: 'id', id: '4242' })
    expect(calls()).toHaveLength(1)
  })

  test('ten at once submit one job', async () => {
    const answers = await Promise.all(Array.from({ length: 10 }, () => run()))
    const did = answers.map(({ output }) => readHpcReceiptAnswer(output, TOKEN)?.did)

    expect(calls()).toHaveLength(1)
    expect(did.filter(word => word === 'id').length).toBeGreaterThan(0)
    // The others came before the id was there: they say that they do not know it.
    expect(did.every(word => word === 'id' || word === 'open')).toBe(true)
  })

  test('the job gets what it got without a receipt: the environment without SBATCH_*, the folder, the umask, the words', async () => {
    await run(`(unset $(compgen -A export SBATCH_); exec 'sbatch' '--parsable' '/x/a job.sh')`, 'umask 027')

    const plain = readFileSync(path.join(home, 'env'), 'utf8')

    await run(command(), 'umask 027')

    expect(calls()).toEqual([calls()[0], calls()[0]])
    expect(calls()[0]).toBe(`${home} 0027 --parsable /x/a job.sh`)
    expect(readFileSync(path.join(home, 'env'), 'utf8')).toBe(plain)
    expect(plain).not.toContain('SBATCH_')
    // Only the user reads the receipt.
    expect(execFileSync('/bin/ls', ['-ld', path.join(root, TOKEN)], { encoding: 'utf8' })).toMatch(/^drwx------/)
  })

  test('a function of the agent`s takes the place of no program', async () => {
    await run(command(), 'mkdir() { :; }; rm() { :; }; cat() { echo 1; }; mv() { :; }; sed() { :; }; printf() { :; }')
    expect(files()).toEqual(['begun', 'id'])
    expect(readFileSync(path.join(root, TOKEN, 'id'), 'utf8')).toBe('4242\n')
  })

  test('sbatch refuses: its words and its code, and the receipt says that nothing was submitted', async () => {
    says('sbatch: error: Invalid account\n', 1)

    const { code, output } = await run()

    expect(code).toBe(1)
    expect(readHpcReceiptAnswer(output, TOKEN)).toEqual({ did: 'failed', text: 'sbatch: error: Invalid account\n\n' })
    expect(files()).toEqual(['begun', 'none'])
    expect(readHpcReceiptAnswer((await run()).output, TOKEN)?.did).toBe('none')
    expect(calls()).toHaveLength(1)
  })

  test.each([
    ['no id in the answer', 'submitted, I think\n', 0],
    ['no answer of Slurm`s in time', 'sbatch: error: Batch job submission failed: Socket timed out on send/recv operation\n', 1],
    ['sbatch was stopped', '', 143]
  ])('%s: the job may be there', async (_, text, code) => {
    says(text, code)
    expect(readHpcReceiptAnswer((await run()).output, TOKEN)?.did).toBe('open')
    expect(files()).toEqual(['begun'])
  })

  test('a greeting before the id, and the cluster`s name after it', async () => {
    says('welcome 7\n123;cluster1\n')
    expect(readHpcReceiptAnswer((await run()).output, TOKEN)).toMatchObject({ did: 'id', id: '123' })
  })

  test('a hang-up does not stop it', async () => {
    await run(`${command()} & sleep 0.05; kill -HUP $!; wait`)
    expect(files()).toEqual(['begun', 'id'])
  })

  test('no right to write, and a disk that is full: nothing is submitted, and why is said', async () => {
    mkdirSync(root, { recursive: true })
    chmodSync(root, 0o500)

    const refused = readHpcReceiptAnswer((await run()).output, TOKEN)

    expect(refused?.did).toBe('no_receipt')
    expect(refused?.text).toMatch(/permission denied/i)
    chmodSync(root, 0o700)

    // A full disk: the folder can be made, and nothing written into it (a limit of no bytes for a file stands for it).
    const full = readHpcReceiptAnswer((await run(command(), 'trap "" XFSZ; ulimit -f 0')).output, TOKEN)

    expect(full?.did).toBe('no_receipt')
    expect(calls()).toEqual([])
    // It leaves nothing: another try may find room.
    expect(readdirSync(root)).toEqual([])
  })

  test('a token or a folder that is none is no command', () => {
    for (const bad of [{ token: '' }, { token: '../../x' }, { root: '' }, { root: 'relative' }]) {
      expect(() => hpcReceiptCommand({ root, sbatch: 'true', tag: TAG, token: TOKEN, ...bad })).toThrow('not a receipt')
    }
  })

  test('an answer that is not there, or is another run`s, is none', () => {
    expect(readHpcReceiptAnswer('4242\n', TOKEN)).toBeNull()
    expect(readHpcReceiptAnswer(`\n__ATHENA_RECEIPT_${'0'.repeat(16)}__:id 1\n`, TOKEN)).toBeNull()
    expect(readHpcReceiptAnswer(`\n__ATHENA_RECEIPT_${TOKEN}__:some`, TOKEN)).toBeNull()
  })
})

describe.skipIf(!posix)('main`s own steps', () => {
  let h: ShellHarness

  beforeEach(async () => {
    h = await startShellHarness()
    h.setUp()
    expect(await h.cluster.signInQuietly()).toBeNull()
  })

  afterEach(() => h.close())

  const receipts = () => path.join(h.clusterHome, '.athena', 'runs')
  const look = (...tokens: string[]) => lookForHpcReceipts(h.cluster.client!, tokens, { freshSeconds: 60, timeoutMs: 10_000 })

  test('the look says what each receipt says, and one that is not there is not submitted, now or later', async () => {
    const name = (n: number) => String(n).repeat(16)

    expect(await openHpcReceipts(h.cluster.client!, 10_000)).toEqual({ root: realpathSync(receipts()) })

    for (const n of [1, 2, 3]) {
      mkdirSync(path.join(receipts(), name(n)))
    }

    writeFileSync(path.join(receipts(), name(1), 'id'), '77\n')
    utimesSync(path.join(receipts(), name(3)), new Date(0), new Date(0))

    expect(await look(name(1), name(2), name(3), name(4))).toEqual(
      new Map<string, unknown>([
        [name(1), { id: '77' }],
        [name(2), 'fresh'],
        [name(3), 'open'],
        [name(4), 'none']
      ])
    )

    // The command that was still on its way.
    root = receipts()

    const late = await run(hpcReceiptCommand({ root, sbatch: 'sbatch', tag: TAG, token: name(4) }))

    expect(readHpcReceiptAnswer(late.output, name(4))?.did).toBe('none')
    expect(calls()).toEqual([])
  })

  test('a home that is not there says nothing of its receipts', async () => {
    rmSync(h.clusterHome, { recursive: true })
    expect(await look(TOKEN)).toBe('unreachable')
    expect(await openHpcReceipts(h.cluster.client!, 10_000)).toBe('unreachable')
  })

  test('receipts of long ago are removed, and nothing else', async () => {
    await openHpcReceipts(h.cluster.client!, 10_000)

    const at = (name: string) => path.join(receipts(), name)
    const old = new Date(Date.now() - 92 * 86_400_000)
    const outside = path.join(h.clusterHome, 'outside')

    for (const name of ['a'.repeat(16), 'b'.repeat(16), 'c'.repeat(16), 'd'.repeat(16), 'notes', 'e'.repeat(17)]) {
      mkdirSync(at(name))
      writeFileSync(path.join(at(name), 'id'), '1\n')
    }

    // Something of the user's in one of them: it stays, with its folder.
    writeFileSync(path.join(at('d'.repeat(16)), 'mine'), 'x')
    mkdirSync(outside)
    writeFileSync(path.join(outside, 'id'), 'x')
    symlinkSync(outside, at('f'.repeat(16)))

    for (const name of readdirSync(receipts()).filter(entry => !entry.startsWith('b') && !entry.startsWith('f'))) {
      utimesSync(at(name), old, old)
    }

    await removeOldHpcReceipts(h.cluster.client!, ['c'.repeat(16)], 10_000)

    expect(readdirSync(receipts()).sort()).toEqual(
      ['b'.repeat(16), 'c'.repeat(16), 'd'.repeat(16), 'e'.repeat(17), 'f'.repeat(16), 'notes'].sort()
    )
    expect(readdirSync(at('d'.repeat(16)))).toEqual(['mine'])
    expect(readdirSync(outside)).toEqual(['id'])

    // Without the folder there is nothing to remove, and nothing is.
    rmSync(receipts(), { recursive: true })
    await removeOldHpcReceipts(h.cluster.client!, [], 10_000)
    expect(existsSync(outside)).toBe(true)
  })
})
