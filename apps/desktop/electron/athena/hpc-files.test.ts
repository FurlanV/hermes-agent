// F19 slices 22 and 48: `hpc_files` from end to end. The `files` operation lists, reads and writes on a login node
// that runs real commands in a throwaway home (hpc-shell.test-helper.ts): a file is written and read back in the
// working directory and in an added write folder; a write outside the write folders is refused, also through a link
// that points outside, and recorded; a read and a listing go anywhere the account may (slice 48), also through a
// link; a shared software path can be read and not written; sizes are bounded and binary is not returned; the
// password is taken out. Then behind the local socket in main, with the sessions a window accepts: a folder added
// in the dialog applies only after Accept, refusals are lines in `policy-decisions.jsonl`, a proposal that still
// names read folders is taken with them left out, and `chmod` outside the write folders is refused in `hpc_run`.
// The trash is hpc-trash.test.ts.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import { BUNDLED_DEFAULT_CONFIG } from './bundled-config-data'
import { AthenaClientConfig } from './client-config'
import type { HpcSessionFolders } from './hpc-agent-session'
import { acceptSession, fakeAthenaWindow, waitForRequest } from './hpc-agent-session.test-helper'
import {
  HPC_FILES_MAX_LIST_BYTES,
  HPC_FILES_MAX_READ_BYTES,
  HPC_FILES_MAX_WRITE_BYTES,
  HPC_FILES_REFUSALS,
  hpcFilePath,
  hpcFilesOp,
  type HpcFilesRecord,
  type HpcFilesResult
} from './hpc-files'
import { hpcFilesCommandLine, hpcFilesStep } from './hpc-files-node'
import { saveHpcSession } from './hpc-saved-sessions'
import { HPC_SCRUBBED } from './hpc-scrub'
import {
  realHomeTouched,
  SHELL_PASSWORD,
  SHELL_USER,
  type ShellHarness,
  startShellHarness
} from './hpc-shell.test-helper'
import { installAthenaHpcSocket } from './hpc-socket'
import { everyModel, readPointer, request } from './hpc-socket.test-helper'
import { hpcTrashFolders } from './hpc-trash'
import { applyMainPolicies } from './main-policy'
import { POLICY_DECISIONS_FILE } from './policy-decisions'
import { setMainPolicySeams } from './policy-seams'

// The node runs commands with a real bash: there is none on Windows.
const posix = process.platform !== 'win32'
const bundled = BUNDLED_DEFAULT_CONFIG as Record<string, unknown>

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

/** The folders of the made-up cluster: beside the project folder, one more to write in, a shared one, one outside. */
function clusterFolders(h: ShellHarness) {
  const folders = {
    /** A lab data folder nobody added to the session. */
    outside: path.join(h.home, 'cluster', 'other-lab'),
    /** An added write folder. */
    scratch: path.join(h.home, 'cluster', 'scratch', SHELL_USER),
    /** A shared software path: read, never written. */
    software: path.join(h.home, 'cluster', 'tools')
  }

  for (const folder of Object.values(folders)) {
    mkdirSync(folder, { recursive: true })
  }

  writeFileSync(path.join(folders.software, 'modules.txt'), 'R/4.3\npython/3.12\n')
  writeFileSync(path.join(folders.outside, 'patients.csv'), 'id,diagnosis\n1,secret\n')

  return folders
}

/** One launch on a node that runs real commands, signed in, with the `files` operation over a session given here. */
async function start() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const folders = clusterFolders(h)
  const refusals: { code: string; subject: string }[] = []
  const records: HpcFilesRecord[] = []

  const state: { session: HpcSessionFolders | null } = {
    session: {
      workingDirectory: h.project,
      write: [h.project, folders.scratch]
    }
  }

  const op = hpcFilesOp(h.cluster, {
    athenaDir: h.athenaDir,
    onRefused: refusal => refusals.push(refusal),
    record: entry => records.push(entry),
    sessions: { folders: () => state.session }
  })

  const files = (args: Record<string, unknown>) =>
    op.run({ chat: 'chat-1', ...args }, { signal: new AbortController().signal }) as Promise<HpcFilesResult>

  // Where the node says a path is: the made-up computer is under `/tmp`, which macOS keeps as a link.
  const real = (file: string) => file.replace(/^\/tmp\//, process.platform === 'darwin' ? '/private/tmp/' : '/tmp/')

  return { files, folders, h, real, records, refusals, state }
}

const refused = (code: keyof typeof HPC_FILES_REFUSALS) => ({
  code,
  message: HPC_FILES_REFUSALS[code],
  status: 'refused'
})

describe('a path as the file tool takes it', () => {
  test('a path that is not absolute starts at the working directory; `.` and doubled `/` go', () => {
    expect(hpcFilePath('results/run1.txt', '/hpf/p/me')).toBe('/hpf/p/me/results/run1.txt')
    expect(hpcFilePath('./a//b/./c/', '/hpf/p/me')).toBe('/hpf/p/me/a/b/c')
    expect(hpcFilePath('/scratch/me//x/', '/hpf/p/me')).toBe('/scratch/me/x')
    expect(hpcFilePath(' /scratch/me/x ', '/hpf/p/me')).toBe('/scratch/me/x')
  })

  test('`..`, a control character, an empty path and one too long are not taken', () => {
    for (const given of [
      '',
      '   ',
      '../x',
      '/hpf/p/me/../other',
      'a/../../b',
      '/a\nb',
      '/a\u0000b',
      `/${'x'.repeat(5000)}`
    ]) {
      expect(hpcFilePath(given, '/hpf/p/me'), JSON.stringify(given.slice(0, 20))).toBeNull()
    }

    // Two dots inside a name are a name.
    expect(hpcFilePath('/hpf/p/me/a..b/..c', '/x')).toBe('/hpf/p/me/a..b/..c')
  })

  test('the command line of a step is fixed words, hex and base64: nothing a login shell reads another way', () => {
    const line = hpcFilesCommandLine('00ff', 'resolve', ['follow', "/a b/$(rm -rf ~)/'quoted'", ''])

    expect(line).toMatch(
      /^sh -c 'eval "\$\(echo [A-Za-z0-9+/=]+ \| base64 -d\)"' athena 00ff resolve( b[A-Za-z0-9+/=]*){3}$/
    )
    expect(() => hpcFilesCommandLine('not hex', 'resolve', [])).toThrow()
  })
})

describe.skipIf(!posix)('`files`: write, read and list inside the session`s folders', () => {
  test('a file is written and read back in the working directory and in an added write folder', async () => {
    const { files, folders, h, real } = await start()

    // A path that is not absolute starts at the working directory; missing folders are made.
    expect(await files({ action: 'write', content: 'threads: 4\n', path: 'config/run1.yaml' })).toEqual({
      bytes: 11,
      created: true,
      path: real(path.join(h.project, 'config/run1.yaml')),
      status: 'written'
    })
    expect(readFileSync(path.join(h.project, 'config/run1.yaml'), 'utf8')).toBe('threads: 4\n')
    expect(await files({ action: 'read', path: 'config/run1.yaml' })).toEqual({
      binary: false,
      bytes: 11,
      content: 'threads: 4\n',
      offset: 0,
      path: real(path.join(h.project, 'config/run1.yaml')),
      size: 11,
      status: 'read',
      truncated: false
    })

    // The added write folder, by its full path. Text that is not ASCII, and an empty file, arrive as they are.
    const inScratch = path.join(folders.scratch, 'out', 'résumé.txt')

    expect(await files({ action: 'write', content: 'naïve café ☕\n', path: inScratch })).toMatchObject({
      created: true,
      status: 'written'
    })
    expect(readFileSync(inScratch, 'utf8')).toBe('naïve café ☕\n')
    expect(await files({ action: 'read', path: inScratch })).toMatchObject({
      content: 'naïve café ☕\n',
      status: 'read'
    })
    expect(await files({ action: 'write', content: '', path: path.join(folders.scratch, 'empty') })).toMatchObject({
      bytes: 0,
      status: 'written'
    })
    expect(await files({ action: 'read', path: path.join(folders.scratch, 'empty') })).toMatchObject({
      bytes: 0,
      content: '',
      size: 0,
      truncated: false
    })
  })

  test('a file that is there is not replaced unless the request says so', async () => {
    const { files, h } = await start()

    writeFileSync(path.join(h.project, 'notes.txt'), 'mine\n')
    expect(await files({ action: 'write', content: 'agent\n', path: 'notes.txt' })).toMatchObject({ status: 'exists' })
    expect(readFileSync(path.join(h.project, 'notes.txt'), 'utf8')).toBe('mine\n')

    expect(await files({ action: 'write', content: 'agent\n', overwrite: true, path: 'notes.txt' })).toMatchObject({
      bytes: 6,
      created: false,
      status: 'written'
    })
    expect(readFileSync(path.join(h.project, 'notes.txt'), 'utf8')).toBe('agent\n')

    // A folder is not a file, with or without `overwrite`.
    mkdirSync(path.join(h.project, 'results'))
    expect(await files({ action: 'write', content: 'x', overwrite: true, path: 'results' })).toMatchObject({
      status: 'is_folder'
    })
    expect(await files({ action: 'read', path: 'results' })).toMatchObject({ status: 'is_folder' })
    expect(await files({ action: 'read', path: 'no-such-file' })).toMatchObject({ status: 'not_found' })
    expect(await files({ action: 'write', content: 'x'.repeat(HPC_FILES_MAX_WRITE_BYTES + 1), path: 'big' })).toEqual({
      status: 'too_large'
    })
    expect(existsSync(path.join(h.project, 'big'))).toBe(false)
  })

  test('a write outside the write folders is refused, also through a link that points outside, and told to the record', async () => {
    const { files, folders, h, records, refusals } = await start()
    const target = path.join(folders.outside, 'planted.txt')

    // By its own path; in a folder the session may only read; and at the top of the made-up cluster.
    for (const outside of [
      target,
      path.join(folders.software, 'planted.txt'),
      path.join(h.home, 'cluster', 'planted')
    ]) {
      expect(await files({ action: 'write', content: 'x', path: outside }), outside).toEqual(
        refused('outside_write_folders')
      )
      expect(existsSync(outside), outside).toBe(false)
    }

    // A link to a folder outside, a link to a file outside, and a link whose target is not there yet.
    symlinkSync(folders.outside, path.join(h.project, 'data'))
    symlinkSync(path.join(folders.outside, 'patients.csv'), path.join(h.project, 'table.csv'))
    symlinkSync(target, path.join(h.project, 'dangling'))

    for (const through of ['data/planted.txt', 'data/new/deep/planted.txt', 'table.csv', 'dangling']) {
      expect(await files({ action: 'write', content: 'x', overwrite: true, path: through }), through).toEqual(
        refused('outside_write_folders')
      )
    }

    expect(existsSync(target)).toBe(false)
    expect(readFileSync(path.join(folders.outside, 'patients.csv'), 'utf8')).toBe('id,diagnosis\n1,secret\n')

    // `..` is not worked out: it is not a path the tool takes.
    expect(await files({ action: 'write', content: 'x', path: `${h.project}/../../other-lab/planted.txt` })).toEqual({
      status: 'bad_path'
    })
    expect(existsSync(target)).toBe(false)

    // A link that stays inside is a path like any other.
    mkdirSync(path.join(h.project, 'real'))
    symlinkSync(path.join(h.project, 'real'), path.join(h.project, 'alias'))
    expect(await files({ action: 'write', content: 'ok', path: 'alias/in.txt' })).toMatchObject({ status: 'written' })
    expect(readFileSync(path.join(h.project, 'real', 'in.txt'), 'utf8')).toBe('ok')

    // Each refusal was told with the rule and the action, never the path; each request with how it went.
    expect(refusals).toHaveLength(7)
    expect(new Set(refusals.map(refusal => JSON.stringify(refusal)))).toEqual(
      new Set([JSON.stringify({ code: 'outside_write_folders', subject: 'write' })])
    )
    expect(records.filter(entry => entry.outcome === 'refused:outside_write_folders')).toHaveLength(7)
    expect(records.at(-1)).toEqual({
      action: 'write',
      chat: 'chat-1',
      outcome: 'written',
      path: 'alias/in.txt',
      trashPath: null
    })
    // No content is in the record.
    expect(JSON.stringify(records)).not.toContain('"ok"')
  })

  test('a read and a listing go anywhere the account may, also through a link (slice 48); a shared software path is read and not written', async () => {
    const { files, folders, h, real, refusals } = await start()
    const patients = path.join(folders.outside, 'patients.csv')

    // Outside every folder of the session: the cluster decides what the user's account may read, not Athena.
    expect(await files({ action: 'read', path: patients })).toMatchObject({
      content: 'id,diagnosis\n1,secret\n',
      path: real(patients),
      status: 'read'
    })
    expect(await files({ action: 'list', path: folders.outside })).toMatchObject({
      listing: expect.stringContaining('patients.csv'),
      path: real(folders.outside),
      status: 'listed'
    })

    symlinkSync(folders.outside, path.join(h.project, 'data'))
    symlinkSync(patients, path.join(h.project, 'table.csv'))
    symlinkSync(patients, path.join(folders.software, 'handy.csv'))

    // Through a link the path the cluster resolves is read: where the link leads.
    for (const through of ['data/patients.csv', 'table.csv', path.join(folders.software, 'handy.csv')]) {
      expect(await files({ action: 'read', path: through }), through).toMatchObject({
        content: 'id,diagnosis\n1,secret\n',
        path: real(patients),
        status: 'read'
      })
    }

    expect(await files({ action: 'list', path: 'data' })).toMatchObject({
      path: real(folders.outside),
      status: 'listed'
    })
    // `..` is still not taken, here as anywhere.
    expect(await files({ action: 'read', path: '../other/patients.csv' })).toEqual({ status: 'bad_path' })
    expect(refusals).toEqual([])

    // Under the shared software path: reading and listing work, writing does not.
    const modules = path.join(folders.software, 'modules.txt')

    expect(await files({ action: 'read', path: modules })).toMatchObject({
      content: 'R/4.3\npython/3.12\n',
      path: real(modules),
      status: 'read'
    })
    expect(await files({ action: 'list', path: folders.software })).toMatchObject({
      listing: expect.stringContaining('modules.txt'),
      status: 'listed'
    })
    expect(await files({ action: 'write', content: 'x', overwrite: true, path: modules })).toEqual(
      refused('outside_write_folders')
    )
    expect(readFileSync(modules, 'utf8')).toBe('R/4.3\npython/3.12\n')
  })

  test('a read is bounded and says so: the size, where it started, and whether there is more', async () => {
    const { files, h } = await start()
    const lines = Array.from({ length: 8000 }, (_, n) => `line ${String(n).padStart(4, '0')} é\n`).join('')
    const size = Buffer.byteLength(lines)

    writeFileSync(path.join(h.project, 'long.txt'), lines)

    const first = (await files({ action: 'read', path: 'long.txt' })) as Extract<HpcFilesResult, { status: 'read' }>

    // The default is 64 KiB, cut back to whole characters.
    expect(first).toMatchObject({ binary: false, offset: 0, size, status: 'read', truncated: true })
    expect(first.bytes).toBeGreaterThan(64 * 1024 - 4)
    expect(first.bytes).toBeLessThanOrEqual(64 * 1024)
    expect(lines.startsWith(first.content)).toBe(true)
    expect(Buffer.byteLength(first.content)).toBe(first.bytes)

    // Reading on from where it ended gives the rest, with nothing lost or doubled, also across a cut character.
    let text = first.content
    let at = first.bytes

    for (const step of [7, 1001, HPC_FILES_MAX_READ_BYTES]) {
      const next = (await files({ action: 'read', max_bytes: step, offset: at, path: 'long.txt' })) as typeof first

      expect(next.status).toBe('read')
      expect(next.bytes).toBeLessThanOrEqual(step)
      text += next.content
      at = next.offset + next.bytes
    }

    expect(at).toBe(size)
    expect(text).toBe(lines)
    expect(await files({ action: 'read', offset: size + 10, path: 'long.txt' })).toMatchObject({
      bytes: 0,
      content: '',
      truncated: false
    })
  })

  test('a file that is not text is said to be binary and not returned; the password is taken out of what is', async () => {
    const { files, h } = await start()

    writeFileSync(path.join(h.project, 'reads.bam'), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe, 0x00, 0x41]))
    writeFileSync(path.join(h.project, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]))

    for (const name of ['reads.bam', 'latin1.txt']) {
      expect(await files({ action: 'read', path: name }), name).toMatchObject({
        binary: true,
        bytes: 0,
        content: '',
        status: 'read',
        truncated: false
      })
    }

    // The user kept the password in a file, and named a file after it.
    writeFileSync(path.join(h.project, 'login.txt'), `user ${SHELL_USER}\npass ${SHELL_PASSWORD}\n`)
    writeFileSync(path.join(h.project, `${SHELL_PASSWORD}.txt`), 'x')

    const read = await files({ action: 'read', path: 'login.txt' })
    const listed = await files({ action: 'list' })

    expect(read).toMatchObject({ content: `user ${SHELL_USER}\npass ${HPC_SCRUBBED}\n` })
    expect(listed).toMatchObject({ status: 'listed', truncated: false })
    expect(JSON.stringify([read, listed])).not.toContain(SHELL_PASSWORD)
    expect((listed as { listing: string }).listing).toContain(`${HPC_SCRUBBED}.txt`)
  })

  test('a listing is `ls -l` of the folder, the working directory when none is named, and is cut when long', async () => {
    const { files, h, real } = await start()

    mkdirSync(path.join(h.project, 'results'))
    writeFileSync(path.join(h.project, 'results', 'a.txt'), 'aaaa')
    writeFileSync(path.join(h.project, '.hidden'), '')

    const top = (await files({ action: 'list' })) as Extract<HpcFilesResult, { status: 'listed' }>

    expect(top).toMatchObject({ path: real(h.project), status: 'listed', truncated: false })
    expect(top.listing).toMatch(/^d\S+ .* results$/m)
    expect(top.listing).toMatch(/^-\S+ .* \.hidden$/m)
    expect(await files({ action: 'list', path: 'results' })).toMatchObject({
      listing: expect.stringMatching(/ 4 .* a\.txt/)
    })
    // A file is listed as itself.
    expect(await files({ action: 'list', path: 'results/a.txt' })).toMatchObject({
      listing: expect.stringContaining('a.txt'),
      status: 'listed'
    })
    expect(await files({ action: 'list', path: 'nothing-here' })).toMatchObject({ status: 'not_found' })

    mkdirSync(path.join(h.project, 'many'))

    for (let n = 0; n < 1500; n += 1) {
      writeFileSync(path.join(h.project, 'many', `sample-${String(n).padStart(5, '0')}-with-a-long-name.fastq.gz`), '')
    }

    const many = (await files({ action: 'list', path: 'many' })) as typeof top

    expect(many.truncated).toBe(true)
    expect(Buffer.byteLength(many.listing)).toBeLessThanOrEqual(HPC_FILES_MAX_LIST_BYTES)
  })

  test('nothing is written inside the Athena folder of a write folder; it can be read', async () => {
    const { files, h, refusals } = await start()

    mkdirSync(path.join(h.project, '.athena', 'audit'), { recursive: true })
    writeFileSync(path.join(h.project, '.athena', 'audit', 'log.jsonl'), '{}\n')

    expect(await files({ action: 'write', content: 'x', path: '.athena/audit/log.jsonl', overwrite: true })).toEqual(
      refused('athena_folder')
    )
    expect(await files({ action: 'write', content: 'x', path: '.athena/trash/planted' })).toEqual(
      refused('athena_folder')
    )
    expect(readFileSync(path.join(h.project, '.athena', 'audit', 'log.jsonl'), 'utf8')).toBe('{}\n')
    expect(await files({ action: 'read', path: '.athena/audit/log.jsonl' })).toMatchObject({ content: '{}\n' })
    expect(refusals.at(-1)).toEqual({ code: 'athena_folder', subject: 'write' })
    // A folder of that name deeper down is the user's own.
    expect(await files({ action: 'write', content: 'x', path: 'sub/.athena/mine' })).toMatchObject({
      status: 'written'
    })
  })

  test('a step does nothing when the path no longer leads where main checked', async () => {
    const { folders, h, real } = await start()
    const options = { input: Buffer.from('x'), timeoutMs: 10_000 }

    expect(await h.cluster.signInQuietly()).toBeNull()
    mkdirSync(path.join(h.project, 'out'))

    // Main checked `out/a.txt` inside the project. Before the step runs, `out` becomes a link to somewhere else.
    const checked = real(path.join(h.project, 'out', 'a.txt'))

    expect(
      await hpcFilesStep(h.cluster.client!, 'write', [checked, path.join(h.project, 'out/a.txt'), '0'], options)
    ).toEqual({ lines: ['written:0'], payload: null })

    symlinkSync(folders.outside, path.join(h.project, 'swapped'))

    expect(
      await hpcFilesStep(
        h.cluster.client!,
        'write',
        [real(path.join(h.project, 'swapped', 'b.txt')), path.join(h.project, 'swapped/b.txt'), '0'],
        options
      )
    ).toEqual({ lines: ['changed'], payload: null })
    expect(existsSync(path.join(folders.outside, 'b.txt'))).toBe(false)
    expect(existsSync(path.join(h.project, 'swapped', 'b.txt'))).toBe(false)
  })

  test('no session, no file: a chat whose session is not accepted is told to propose one', async () => {
    const { files, h, state } = await start()

    state.session = null
    expect(await files({ action: 'write', content: 'x', path: 'a.txt' })).toEqual({ status: 'session_required' })
    expect(await files({ action: 'list' })).toEqual({ status: 'session_required' })
    expect(existsSync(path.join(h.project, 'a.txt'))).toBe(false)
    expect(h.node.commands).toEqual([])
  })

  test('a request that does not say what to do is not one', async () => {
    const { files, h } = await start()

    for (const args of [
      {},
      { action: 'chmod', path: 'a' },
      { action: 'write', path: 'a' },
      { action: 'read', content: 'x', path: 'a' },
      { action: 'read', offset: -1, path: 'a' },
      { action: 'read', max_bytes: HPC_FILES_MAX_READ_BYTES + 1, path: 'a' },
      { action: 'read', max_bytes: 3, path: 'a' },
      { action: 'write', content: 'x', overwrite: 'yes', path: 'a' },
      { action: 'list', path: 7 },
      { action: 'list', chat: 'x'.repeat(300) }
    ]) {
      await expect(files(args), JSON.stringify(args)).rejects.toMatchObject({ code: 'bad_request' })
    }

    // An action that needs a path and has none.
    expect(await files({ action: 'read' })).toEqual({ status: 'bad_path' })
    expect(h.node.commands).toEqual([])
  })
})

// ── Behind the socket, with the sessions a window accepts ────────────────────

// The real other half, when an athena checkout with its venv is present (ATHENA_REPO, else the usual path).
const athenaRepo = process.env.ATHENA_REPO ?? path.join(homedir(), 'Documents/Projects/sickkids/athena')
const athenaPython = path.join(athenaRepo, '.venv', 'bin', 'python')
const pluginSource = path.join(athenaRepo, 'client', 'athena_hpc', 'src')
const realPlugin = existsSync(athenaPython) && existsSync(path.join(pluginSource, 'athena_hpc', 'client.py'))

/** The socket as main installs it over a harness, with feature row F19 on. */
async function install() {
  const h = await startShellHarness()

  open.push(h)
  h.setUp()

  const config = {
    ...bundled,
    features: { ...(bundled.features as object), F19: 'on' },
    hpc: { login_host: '127.0.0.1', login_port: h.node.port },
    managed: { ...(bundled.managed as object), features: 'enforce' }
  }

  const source = new AthenaClientConfig({
    athenaDir: h.athenaDir,
    bundledDefault: config,
    onChange: snapshot => applyMainPolicies(snapshot)
  })

  const quit: (() => void)[] = []
  const window = fakeAthenaWindow()

  applyMainPolicies(source.snapshot())

  const server = installAthenaHpcSocket({
      modelAllowed: everyModel,
    allWindows: window.allWindows,
    app: { on: (_event, listener) => quit.push(listener) },
    athenaDir: h.athenaDir,
    clientConfig: () => ({ snapshot: () => ({ ...source.snapshot(), config }) }),
    cluster: h.cluster,
    ipcMain: window.ipcMain,
    log: () => {},
    timings: { handshakeMs: 500, pingMs: 20 }
  })

  closers.push(() => quit.forEach(listener => listener()))
  await vi.waitFor(() => expect(server.listening).toBe(true))

  const pointer = () => readPointer(h.athenaDir)

  /** One request written straight to the socket: its `result`. */
  const ask = async (op: string, args: Record<string, unknown>) =>
    (await request(pointer(), op, { chat: 'chat-1', ...args })).result?.result as Record<string, unknown>

  /** The lines of the policy-decisions file. */
  const decisions = (): Record<string, unknown>[] => {
    const file = path.join(h.athenaDir, POLICY_DECISIONS_FILE)

    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as Record<string, unknown>)
      : []
  }

  return { ask, decisions, folders: clusterFolders(h), h, pointer, window }
}

describe.skipIf(!posix)('`files` on the socket in main, with the session the user accepted', () => {
  test('a folder added in the dialog applies only after the user accepts it', async () => {
    const { ask, decisions, folders, h, pointer, window } = await install()
    const inScratch = path.join(folders.scratch, 'run.log')

    // No session yet: nothing is written anywhere.
    expect(await ask('files', { action: 'write', content: 'x', path: inScratch })).toEqual({
      status: 'session_required'
    })

    // The first session: the user takes the proposed folders out, so only the working directory is left.
    const first = await acceptSession(pointer(), window, { chat: 'chat-1' }, { writeFolders: '' })

    expect(first).toMatchObject({ result: { session: { write_folders: [] }, status: 'accepted' } })
    // A session has no read folders (slice 48).
    expect((first?.result as { session: object }).session).not.toHaveProperty('read_folders')
    expect(await ask('files', { action: 'write', content: 'in the project\n', path: 'a.txt' })).toMatchObject({
      status: 'written'
    })
    expect(await ask('files', { action: 'write', content: 'x', path: inScratch })).toMatchObject({
      code: 'outside_write_folders',
      status: 'refused'
    })

    // The agent proposes a session with the folder. While the dialog is open nothing has changed.
    const asked = request(pointer(), 'session', { chat: 'chat-1', write_folders: [folders.scratch] })
    const shown = await waitForRequest(window)

    expect(shown).toMatchObject({ sameAsLast: false, values: { writeFolders: [folders.scratch] } })
    expect(shown.values).not.toHaveProperty('readFolders')
    expect(await ask('files', { action: 'write', content: 'x', path: inScratch })).toMatchObject({ status: 'refused' })
    expect(existsSync(inScratch)).toBe(false)

    // The user adds a write folder in the dialog, as text, and accepts.
    expect(
      window.answer({
        action: 'accept',
        id: shown.id,
        values: { ...shown.values, writeFolders: `${folders.scratch}/\n\n${h.project}/results\n` }
      })
    ).toEqual({ ok: true })
    expect((await asked).result).toMatchObject({
      result: {
        changed: ['write_folders'],
        session: { write_folders: [folders.scratch, `${h.project}/results`] },
        status: 'accepted'
      }
    })

    expect(await ask('files', { action: 'write', content: 'now it may\n', path: inScratch })).toMatchObject({
      created: true,
      status: 'written'
    })
    expect(readFileSync(inScratch, 'utf8')).toBe('now it may\n')
    expect(await ask('files', { action: 'read', path: path.join(folders.software, 'modules.txt') })).toMatchObject({
      content: 'R/4.3\npython/3.12\n'
    })
    expect(await ask('files', { action: 'read', path: path.join(folders.outside, 'patients.csv') })).toMatchObject({
      status: 'read'
    })
    // `status` reports the folders in effect, and no read folders.
    const status = await ask('status', {})

    expect(status).toMatchObject({
      session: { working_directory: h.project, write_folders: [folders.scratch, `${h.project}/results`] }
    })
    expect(status.session).not.toHaveProperty('read_folders')
    // Another chat has no session, whatever this one was given.
    expect(await ask('files', { action: 'read', chat: 'chat-2', path: path.join(h.project, 'a.txt') })).toEqual({
      status: 'session_required'
    })

    // The refusals are policy decisions: the tool, the rule and the action. Never the path.
    expect(decisions()).toEqual([
      {
        action: 'refused',
        id: 'hpc_files',
        kind: 'tool',
        mode: 'enforce',
        source: 'desktop',
        surface: 'hpc',
        target: 'outside_write_folders:write',
        ts: expect.any(String)
      }
    ])
    expect(readFileSync(path.join(h.athenaDir, POLICY_DECISIONS_FILE), 'utf8')).not.toContain('run.log')
  })

  test('a write outside the folders is recorded in policy-decisions.jsonl and a read there is done; a folder main refuses is not accepted', async () => {
    const { ask, decisions, folders, h, pointer, window } = await install()

    await acceptSession(pointer(), window, { chat: 'chat-1' }, { writeFolders: '' })
    symlinkSync(folders.outside, path.join(h.project, 'data'))

    expect(await ask('files', { action: 'write', content: 'x', path: 'data/planted.txt' })).toMatchObject({
      code: 'outside_write_folders',
      message: HPC_FILES_REFUSALS.outside_write_folders,
      status: 'refused'
    })
    expect(await ask('files', { action: 'read', path: 'data/patients.csv' })).toMatchObject({
      content: 'id,diagnosis\n1,secret\n',
      status: 'read'
    })
    expect(await ask('files', { action: 'write', content: 'x', path: path.join(folders.software, 'x') })).toMatchObject(
      {
        code: 'outside_write_folders'
      }
    )
    expect(existsSync(path.join(folders.outside, 'planted.txt'))).toBe(false)
    // One line for each decision (the same one again within ten minutes is not written twice, as for a command).
    expect(decisions().map(line => `${String(line.id)} ${String(line.target)}`)).toEqual([
      'hpc_files outside_write_folders:write'
    ])

    // A plugin from before slice 48 still sends `read_folders`: the proposal is taken, and they are left out, also
    // a value no folder rule would pass.
    const legacy = request(pointer(), 'session', { chat: 'chat-1', read_folders: ['/'], write_folders: [] })
    const offered = await waitForRequest(window)

    expect(offered.values).toMatchObject({ workingDirectory: h.project, writeFolders: [] })
    expect(offered.values).not.toHaveProperty('readFolders')
    window.answer({ action: 'cancel', id: offered.id })
    expect((await legacy).result).toMatchObject({ result: { status: 'cancelled' } })

    // A folder under the rules of the working directory only: `/`, a shared parent and `..` are not taken, from
    // the agent (nothing is shown) or from the dialog (the request stays open and says which field).
    expect(await ask('session', { write_folders: ['/'] })).toEqual({
      problems: { write_folders: 'root' },
      status: 'invalid'
    })
    expect(await ask('session', { write_folders: ['/hpf', h.project] })).toEqual({
      problems: { write_folders: 'shared_parent' },
      status: 'invalid'
    })
    expect(await ask('session', { write_folders: Array.from({ length: 17 }, (_, n) => `/hpf/x/f${n}`) })).toEqual({
      problems: { write_folders: 'too_many' },
      status: 'invalid'
    })

    const asked = request(pointer(), 'session', { chat: 'chat-1' })
    const shown = await waitForRequest(window)

    expect(
      window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, writeFolders: 'lab/data' } })
    ).toEqual({
      ok: false,
      problems: { writeFolders: 'not_absolute' }
    })
    expect(
      window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, writeFolders: `${h.project}/../x` } })
    ).toEqual({ ok: false, problems: { writeFolders: 'invalid' } })
    window.answer({ action: 'cancel', id: shown.id })
    await asked
  })

  test('`chmod` on a path outside the write folders is refused in `hpc_run`, and runs inside them', async () => {
    const { ask, decisions, folders, h, pointer, window } = await install()
    const theirs = path.join(folders.outside, 'patients.csv')

    await acceptSession(pointer(), window, { chat: 'chat-1' }, { writeFolders: folders.scratch })
    writeFileSync(path.join(h.project, 'mine.sh'), '#!/bin/sh\n')
    writeFileSync(path.join(folders.scratch, 'job.sh'), '#!/bin/sh\n')

    const before = h.node.commands.length

    for (const command of [
      `chmod 777 ${theirs}`,
      `chmod -R go+rwx ${folders.outside}`,
      `cd /tmp && chown ${SHELL_USER} '${theirs}'`
    ]) {
      expect(await ask('run', { command }), command).toEqual({
        code: 'outside_write_folders',
        message: expect.stringContaining("outside this session's write folders"),
        program: command.includes('chown') ? 'chown' : 'chmod',
        status: 'refused'
      })
    }

    // Nothing reached the login node for them.
    expect(h.node.commands.length).toBe(before)

    // Inside the working directory and the added write folder it runs, by a relative path too.
    expect(await ask('run', { command: `chmod 750 mine.sh ${folders.scratch}/job.sh && echo changed` })).toMatchObject({
      exit_code: 0,
      output: 'changed\n',
      status: 'done'
    })
    expect(decisions().map(line => `${String(line.id)} ${String(line.target)}`)).toEqual([
      'hpc_run outside_write_folders:chmod',
      'hpc_run outside_write_folders:chown'
    ])
    // A session's environment setup passes the same check, with the folders of that session.
    expect(await ask('session', { environment_setup: `chmod 700 ${theirs}` })).toEqual({
      problems: { environment_setup: 'not_allowed' },
      status: 'invalid'
    })
  })

  describe.skipIf(!realPlugin)('with the real athena_hpc plugin', () => {
    const plugin = (h: ShellHarness, tool: string, args: Record<string, unknown>, chat = 'chat-1') =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        execFile(
          athenaPython,
          [
            '-I',
            '-B',
            '-c',
            [
              'import json, sys',
              'sys.path.insert(0, sys.argv[1])',
              'from athena_hpc import tools',
              'chat = json.loads(sys.argv[4])',
              'print(getattr(tools, sys.argv[2])(json.loads(sys.argv[3]), session_id=chat, task_id="t1"))'
            ].join('; '),
            pluginSource,
            tool,
            JSON.stringify(args),
            JSON.stringify(chat)
          ],
          { env: { HERMES_HOME: path.join(h.home, 'hermes'), HOME: h.home, PATH: '/usr/bin:/bin' }, timeout: 30_000 },
          (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout) as Record<string, unknown>))
        )
      })

    test('`hpc_session` proposes write folders, and `hpc_files` writes in them, reads anywhere and is refused a write outside', async () => {
      const { folders, h, window } = await install()

      expect(await plugin(h, 'hpc_files', { action: 'list' })).toEqual({
        message: expect.stringContaining('Propose one with hpc_session first'),
        status: 'session_required'
      })

      const asked = plugin(h, 'hpc_session', { write_folders: [folders.scratch] })
      const shown = await waitForRequest(window)

      expect(shown.values).toMatchObject({ writeFolders: [folders.scratch] })
      window.answer({ action: 'accept', id: shown.id, values: shown.values })
      expect(await asked).toMatchObject({
        message: expect.stringContaining(
          `hpc_files may write in the working directory and in ${folders.scratch}, and read anywhere the user's account may.`
        ),
        session: { write_folders: [folders.scratch] },
        status: 'accepted'
      })
      expect(await plugin(h, 'hpc_status', {})).toMatchObject({
        message: expect.stringContaining(`and in ${folders.scratch}, and read anywhere the user's account may.`),
        session: { write_folders: [folders.scratch] }
      })

      const target = path.join(folders.scratch, 'notes.md')

      expect(await plugin(h, 'hpc_files', { action: 'write', content: '# Run 1\n', path: target })).toMatchObject({
        bytes: 8,
        created: true,
        message: expect.stringMatching(/^Wrote 8 bytes to .*notes\.md\. The file is new\.$/),
        status: 'written'
      })
      expect(await plugin(h, 'hpc_files', { action: 'write', content: 'again', path: target })).toMatchObject({
        message: expect.stringContaining('call again with overwrite true'),
        status: 'exists'
      })
      expect(await plugin(h, 'hpc_files', { action: 'read', path: target })).toMatchObject({
        binary: false,
        content: '# Run 1\n',
        message: expect.stringMatching(/^Read 8 bytes of .*, from byte 0\. The file has 8 bytes\.$/),
        size: 8,
        status: 'read',
        truncated: false
      })
      expect(await plugin(h, 'hpc_files', { action: 'read', max_bytes: 4, path: target })).toMatchObject({
        content: '# Ru',
        message: expect.stringContaining('This is not all of it: read on with offset 4.'),
        truncated: true
      })
      expect(await plugin(h, 'hpc_files', { action: 'list', path: folders.software })).toMatchObject({
        listing: expect.stringContaining('modules.txt'),
        status: 'listed'
      })
      expect(
        await plugin(h, 'hpc_files', { action: 'write', content: 'x', path: path.join(folders.software, 'x') })
      ).toEqual({ code: 'outside_write_folders', message: HPC_FILES_REFUSALS.outside_write_folders, status: 'refused' })
      expect(
        await plugin(h, 'hpc_files', { action: 'read', path: path.join(folders.outside, 'patients.csv') })
      ).toMatchObject({ content: 'id,diagnosis\n1,secret\n', status: 'read' })
      // An argument the plugin cannot use never reaches main.
      expect(await plugin(h, 'hpc_files', { action: 'write', path: target })).toMatchObject({ status: 'bad_arguments' })
    })
  })
})

// F23 slice 03: the cluster has no `/scratch` folder of the user's own (scratch is local to a job), so no proposal
// names one and the trash list does not look under one. A session remembered from before still holds it, as the
// user accepted it, and the file tool says the folder is not there. The test computer has no `/scratch` either.
const SCRATCH = `/scratch/${SHELL_USER}`

describe.skipIf(!posix || existsSync(SCRATCH))('no `/scratch` folder of the user`s own (F23)', () => {
  test('a proposal that names no write folders shows the extra folders of the settings, and no `/scratch` folder', async () => {
    const { h, pointer, window } = await install()
    const results = `${h.project}/results`

    expect(
      h.cluster.save({ projectFolder: h.project, username: SHELL_USER, writeFolders: `${results}\n` })
    ).toMatchObject({ ok: true })

    const asked = request(pointer(), 'session', { chat: 'chat-1' })
    const shown = await waitForRequest(window)

    expect(shown.values.writeFolders).toEqual([results])
    expect(window.answer({ action: 'cancel', id: shown.id })).toEqual({ ok: true })
    await asked

    // The trash list covers the folders of the settings, and nothing under `/scratch`.
    expect(hpcTrashFolders(h.athenaDir, h.cluster.state().settings)).toEqual([h.project, results])
  })

  test('a session saved with a `/scratch` folder is still accepted, and the file tool says the folder is missing', async () => {
    const { ask, h, pointer, window } = await install()

    saveHpcSession(h.athenaDir, {
      account: null,
      environmentSetup: '',
      partition: null,
      workingDirectory: h.project,
      writeFolders: [SCRATCH]
    })

    const asked = request(pointer(), 'session', { chat: 'chat-1' })
    const shown = await waitForRequest(window)

    expect(shown).toMatchObject({ sameAsLast: true, values: { workingDirectory: h.project, writeFolders: [SCRATCH] } })
    expect(window.answer({ action: 'accept', id: shown.id, values: shown.values })).toEqual({ ok: true })
    expect((await asked).result).toMatchObject({
      result: { session: { write_folders: [SCRATCH] }, status: 'accepted' }
    })

    expect(await ask('files', { action: 'list', path: SCRATCH })).toMatchObject({ status: 'not_found' })
    expect(await ask('files', { action: 'read', path: `${SCRATCH}/notes.txt` })).toMatchObject({ status: 'not_found' })
    // The trash list still covers the folders of a remembered session, that one too.
    expect(hpcTrashFolders(h.athenaDir, h.cluster.state().settings)).toEqual([h.project, SCRATCH])
  })
})
