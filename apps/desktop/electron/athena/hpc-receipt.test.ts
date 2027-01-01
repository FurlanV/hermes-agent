// F39 slice 02: the receipt of a submission, with a real bash in a throwaway home and a stand-in `sbatch`.
// - One token submits once, also when two commands run at the same time; the second one is told the id.
// - The job gets the environment, the folder and the umask it got without the receipt.
// - Nothing is submitted when the receipt cannot be made, or when a look said before that nothing was.
// - Only a refusal that is known means that nothing was submitted; it is written down before it is said.
// - The user said that nothing was submitted, and `sbatch` still got its job: the same command cancels it, and says so.
// - The script is the one that was read, up to the moment `sbatch` runs.
// - Whatever a path holds is a path, and no function of the agent's shell takes the place of a program.
// - Old receipts go, and nothing else does.
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  closeHpcReceipt,
  HPC_SBATCH_REFUSALS,
  hpcReceiptCommand,
  lookForHpcReceipts,
  openHpcReceipts,
  readHpcReceiptAnswer,
  removeOldHpcReceipts
} from './hpc-receipt'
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

/** Takes the job out again; `scancel.fail` is there: Slurm did not take the cancel. */
const SCANCEL = String.raw`#!/bin/bash
echo "scancel $*" >> "$HOME/calls"
[ ! -e "$HOME/scancel.fail" ]
`

const SCRIPT = '#!/bin/bash\n./align.sh\n'

let home: string
let root: string

beforeEach(() => {
  home = realpathSync(mkdtempSync('/tmp/ahrc-'))
  root = path.join(home, `it's "a" $HOME`, '.athena', 'runs')
  mkdirSync(path.join(home, 'bin'))
  writeFileSync(path.join(home, 'bin', 'sbatch'), SBATCH)
  chmodSync(path.join(home, 'bin', 'sbatch'), 0o755)
  writeFileSync(path.join(home, 'bin', 'scancel'), SCANCEL)
  chmodSync(path.join(home, 'bin', 'scancel'), 0o755)
  writeFileSync(path.join(home, `it's a job.sh`), SCRIPT)
})

afterEach(() => {
  execFileSync('/bin/chmod', ['-R', 'u+rwX', home])
  rmSync(home, { force: true, recursive: true })
})

const ENV = () => ({ EXTRA: 'the user`s', HOME: home, PATH: `${home}/bin:/usr/bin:/bin`, SBATCH_ARRAY_INX: '0-9' })

/** The script as main read it. */
const read = () => ({ path: path.join(home, `it's a job.sh`), sha256: createHash('sha256').update(SCRIPT).digest('hex') })

const command = (sbatch = `'sbatch' '--parsable' '/x/a job.sh'`, waitSeconds = 0) =>
  hpcReceiptCommand({ root, sbatch, script: read(), tag: TAG, token: TOKEN, waitSeconds })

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

/** `sbatch`'s last line when Slurm did not take the job. */
const failed = (words: string): string => `sbatch: error: Batch job submission failed: ${words}\n`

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
    expect(files()).toEqual(['begun', 'id', 'settled'])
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
    ['no answer of Slurm`s in time', failed('Socket timed out on send/recv operation'), 1],
    ['the connection to Slurm dropped', failed('Zero Bytes were transmitted or received'), 1],
    ['the answer was not read', failed('Message receive failure'), 1],
    ['the controller did not answer', failed('Unable to contact slurm controller (receive failure)'), 1],
    ['a message of a Slurm nobody has seen', failed('Something new'), 1],
    ['an earlier try of sbatch`s own was not answered', `sbatch: error: Slurm temporarily unable to accept job, sleeping and retrying.\n${failed('Invalid qos specification')}`, 1],
    ['a refusal`s words elsewhere in the text', `sbatch: warning: Invalid account\n${failed('Unspecified error')}`, 1],
    ['sbatch was stopped', '', 143]
  ])('%s: the job may be there', async (_, text, code) => {
    says(text, code)
    expect(readHpcReceiptAnswer((await run()).output, TOKEN)?.did).toBe('open')
    expect(files()).toEqual(['begun', 'open'])
  })

  // As Slurm writes them (slurm_errno.c, sbatch.c). A typo in a number must not end in "Checking".
  test.each([
    'Invalid account or account/partition combination specified',
    'Invalid partition name specified',
    'Job violates accounting/QOS policy (job submit limit, user\'s size and/or time limits)',
    'Invalid qos specification',
    'Memory required by task is not available',
    'Requested node configuration is not available',
    'Requested time limit is invalid (missing or exceeds some limit)',
    'Invalid generic resource (gres) specification',
    'Invalid job array specification',
    'More processors requested than permitted',
    'User\'s group not permitted to use this partition',
    'Access/permission denied',
    'Unable to contact slurm controller (connect failure)'
  ])('Slurm said "%s": nothing was submitted', async words => {
    says(failed(words), 1)
    expect(readHpcReceiptAnswer((await run()).output, TOKEN)).toEqual({ did: 'failed', text: `${failed(words)}\n` })
    expect(files()).toEqual(['begun', 'none'])
  })

  test('sbatch`s own words before it asks Slurm, and no sbatch at all: nothing was submitted', async () => {
    says('sbatch: error: Memory specification can not be satisfied\n', 1)
    expect(readHpcReceiptAnswer((await run()).output, TOKEN)?.did).toBe('failed')
    rmSync(path.join(root, TOKEN), { recursive: true })
    expect(readHpcReceiptAnswer((await run(command(`'no-sbatch'`))).output, TOKEN)?.did).toBe('failed')
    expect(new Set(HPC_SBATCH_REFUSALS).size).toBe(HPC_SBATCH_REFUSALS.length)
  })

  test('nobody hears the answer any more: the receipt says it all the same', async () => {
    for (const [text, code, left] of [
      [failed('Invalid qos specification'), 1, 'none'],
      [failed('Message receive failure'), 1, 'open'],
      ['4242\n', 0, 'id']
    ] as const) {
      says(text, code)
      // The reader is gone before the first word.
      await run(`{ ${command()}\n} | true`)
      await vi.waitFor(() => expect(files()).toContain(left), { timeout: 5000 })
      rmSync(path.join(root, TOKEN), { recursive: true })
    }
  })

  test.each([
    ['lines that end as Windows writes them, empty ones at the end', '#!/bin/bash\r\n./a.sh\r\n\n\n\n'],
    ['no line end, quotes, blanks and %s', `#!/bin/bash\n echo "it's  $HOME" %s \\n é`],
    ['much of it', `#!/bin/bash\n${'# 0123456789 0123456789\n'.repeat(40_000)}`]
  ])('sbatch gets the very bytes main read, not the path, also when the file is another one by then: %s', async (_, text) => {
    const { path: file } = read()

    writeFileSync(file, text)
    writeFileSync(
      path.join(home, 'bin', 'sbatch'),
      `#!/bin/bash\necho '#!/bin/bash' > "$HOME/it's a job.sh"\nif [ $# = 1 ]; then cat; else cat -- "$2"; fi > "$HOME/got"\necho 4242\n`
    )

    const script = { path: file, sha256: createHash('sha256').update(text).digest('hex') }
    const said = await run(hpcReceiptCommand({ root, sbatch: `'sbatch' '--parsable'`, script, tag: TAG, token: TOKEN }), 'set -o pipefail')

    expect(readHpcReceiptAnswer(said.output, TOKEN)).toMatchObject({ did: 'id', id: '4242' })
    expect(readFileSync(path.join(home, 'got')).equals(Buffer.from(text))).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('#!/bin/bash\n')
  })

  test('the script is not the one main read: nothing is submitted', async () => {
    const text = command()

    writeFileSync(read().path, '#!/bin/bash\n#SBATCH --exclusive\n')
    expect(readHpcReceiptAnswer((await run(text)).output, TOKEN)?.did).toBe('changed')
    expect(calls()).toEqual([])
    expect(files()).toEqual(['begun', 'none'])

    rmSync(path.join(root, TOKEN), { recursive: true })
    rmSync(read().path)
    expect(readHpcReceiptAnswer((await run(text)).output, TOKEN)?.did).toBe('changed')
    expect(calls()).toEqual([])
  })

  test('a greeting before the id, and the cluster`s name after it', async () => {
    says('welcome 7\n123;cluster1\n')
    expect(readHpcReceiptAnswer((await run()).output, TOKEN)).toMatchObject({ did: 'id', id: '123' })
  })

  test('a hang-up does not stop it', async () => {
    await run(`${command()} & sleep 0.05; kill -HUP $!; wait`)
    expect(files()).toEqual(['begun', 'id', 'settled'])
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
      expect(() => hpcReceiptCommand({ root, sbatch: 'true', script: read(), tag: TAG, token: TOKEN, ...bad })).toThrow('not a receipt')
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

    const late = await run(hpcReceiptCommand({ root, sbatch: 'sbatch', script: read(), tag: TAG, token: name(4) }))

    expect(readHpcReceiptAnswer(late.output, name(4))?.did).toBe('none')
    expect(calls()).toEqual([])
  })

  test('an answer of sbatch`s that said nothing certain is new for a while; a command that said nothing, longer', async () => {
    const name = (n: number) => String(n).repeat(16)
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000)

    await openHpcReceipts(h.cluster.client!, 10_000)

    for (const [n, seconds, answered] of [
      [1, 30, true],
      [2, 90, true],
      [3, 90, false],
      [4, 400, false]
    ] as const) {
      const folder = path.join(receipts(), name(n))

      mkdirSync(folder)

      if (answered) {
        writeFileSync(path.join(folder, 'open'), '')
        utimesSync(path.join(folder, 'open'), ago(seconds), ago(seconds))
      }

      utimesSync(folder, ago(seconds), ago(seconds))
    }

    expect([...(await look(name(1), name(2), name(3), name(4)) as ReadonlyMap<string, unknown>).values()]).toEqual([
      'fresh',
      'open',
      'fresh',
      'open'
    ])
  })

  test('the user says that nothing was submitted while sbatch still tries: the same command cancels its job', async () => {
    root = receipts()
    await openHpcReceipts(h.cluster.client!, 10_000)

    for (const [refused, word] of [
      [false, true],
      [true, false]
    ] as const) {
      if (refused) {
        writeFileSync(path.join(home, 'scancel.fail'), '')
      }

      // It has its job, and has not written it down.
      const late = run(command(undefined, 1))

      await vi.waitFor(() => expect(calls().filter(line => !line.startsWith('scancel'))).toHaveLength(refused ? 2 : 1))
      expect(await closeHpcReceipt(h.cluster.client!, TOKEN, 10_000)).toBe('closed')
      // Said twice is said once.
      expect(await closeHpcReceipt(h.cluster.client!, TOKEN, 10_000)).toBe('closed')

      expect(readHpcReceiptAnswer((await late).output, TOKEN)?.did).toBe('none')
      expect(calls().at(-1)).toBe('scancel -- 4242')
      expect(await look(TOKEN)).toEqual(new Map([[TOKEN, { cancelled: word, late: '4242' }]]))
      rmSync(path.join(root, TOKEN), { recursive: true })
    }
  })

  test('the user says it too late: the id is the answer', async () => {
    root = receipts()
    await openHpcReceipts(h.cluster.client!, 10_000)
    await run()
    expect(await closeHpcReceipt(h.cluster.client!, TOKEN, 10_000)).toEqual({ id: '4242' })

    // The command was stopped between the two steps of writing it down.
    renameSync(path.join(root, TOKEN, 'id'), path.join(root, TOKEN, 'id.new'))
    expect(await closeHpcReceipt(h.cluster.client!, TOKEN, 10_000)).toEqual({ id: '4242' })
    expect(await look(TOKEN)).toEqual(new Map([[TOKEN, { id: '4242' }]]))

    // It cannot be written down there: then it is not taken.
    rmSync(path.join(root, TOKEN, 'id.new'))
    rmSync(path.join(root, TOKEN, 'settled'), { recursive: true })
    chmodSync(path.join(root, TOKEN), 0o500)
    expect(await closeHpcReceipt(h.cluster.client!, TOKEN, 10_000)).toEqual({ refused: expect.stringMatching(/permission denied/i) })
    chmodSync(path.join(root, TOKEN), 0o700)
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
      mkdirSync(path.join(at(name), 'settled'))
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
    expect(readdirSync(at('d'.repeat(16))).filter(name => name !== 'settled')).toEqual(['mine'])
    expect(readdirSync(outside)).toEqual(['id'])

    // Without the folder there is nothing to remove, and nothing is.
    rmSync(receipts(), { recursive: true })
    await removeOldHpcReceipts(h.cluster.client!, [], 10_000)
    expect(existsSync(outside)).toBe(true)
  })
})
