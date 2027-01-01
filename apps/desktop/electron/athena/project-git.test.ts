// F39 slice 13: Pull and clone with a real git in a throwaway folder. A plain step forward or nothing; what a repository
// names to run does not run; nobody is asked for a password; a disk that fills leaves the files of before.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import type { PullResult } from './project-bring-types'
import { type GitHost, pull, quietSsh } from './project-git'
import { gitAddress, mayBeHpc, repositoryName } from './project-git-address'
import { clone, gitHere } from './project-git-here'
import { type GitWorld, gitWorld } from './project-git.test-helper'

let world: GitWorld
let copy: string

beforeEach(() => {
  world = gitWorld()
  copy = world.copy('copy')
})

afterEach(() => world.drop())

const host = (over: Partial<GitHost> = {}): GitHost => ({ ...gitHere(copy, world.env, 'git')!, ...over })
const head = () => world.git(copy, 'rev-parse', 'HEAD')
const read = (name: string) => readFileSync(path.join(copy, name), 'utf8')
const write = (name: string, text: string) => writeFileSync(path.join(copy, name), text)

const stoppedAs = (why: string, more: object = {}): PullResult => ({ status: 'stopped', why, ...more }) as PullResult

/** A program that leaves a file when it runs. */
function trap(name: string): { file: string; ran: () => boolean } {
  const file = path.join(world.root, name)
  const mark = `${file}-ran`

  writeFileSync(file, `#!/bin/sh\ntouch '${mark}'\ncat\n`)
  chmodSync(file, 0o755)

  return { file, ran: () => existsSync(mark) }
}

describe('a pull', () => {
  test('brings a copy that is two behind to what the server has', async () => {
    world.commit({ 'README.md': 'two\n' })
    const newest = world.commit({ 'README.md': 'three\n', 'src/count.py': null, 'src/new/age.py': 'print(2)\n' })

    expect(await pull(host())).toEqual({ commits: 2, status: 'pulled' })
    expect(head()).toBe(newest)
    expect(read('README.md')).toBe('three\n')
    expect(existsSync(path.join(copy, 'src/count.py'))).toBe(false)
    expect(read('src/new/age.py')).toBe('print(2)\n')
    expect(world.git(copy, 'status', '--porcelain')).toBe('')
    expect(world.git(copy, 'rev-parse', 'origin/main')).toBe(newest)
    expect(await pull(host())).toEqual({ status: 'nothing_newer' })
    // Its own repository of the moment is gone, and nothing of it is left in the copy.
    expect(world.git(copy, 'for-each-ref')).not.toContain('refs/athena')
  })

  test('refuses while a file is changed here, and names it', async () => {
    const before = head()

    world.commit({ 'README.md': 'two\n' })
    write('src/count.py', 'print(9)\n')
    expect(await pull(host())).toEqual(stoppedAs('changed_files', { files: ['src/count.py'] }))
    expect(head()).toBe(before)
    expect(read('README.md')).toBe('one\n')
    expect(read('src/count.py')).toBe('print(9)\n')
  })

  test('says how many more files are changed, and names one that has another name now by the new one', async () => {
    for (let at = 0; at < 7; at += 1) {
      write(`f${at}.txt`, 'x')
    }

    world.git(copy, 'add', '-A')
    world.git(copy, 'mv', 'README.md', 'about.md')

    const answer = await pull(host())

    expect(answer).toMatchObject({ more: 3, status: 'stopped', why: 'changed_files' })
    expect((answer as { files: string[] }).files).not.toContain('README.md')
  })

  test.each([
    ['a plain file', ''],
    ['one git was told to ignore', 'notes.txt\n']
  ])('never replaces a file that is not in git: %s', async (_, ignored) => {
    world.commit({ 'notes.txt': 'theirs\n' })
    write('.git/info/exclude', ignored)
    write('notes.txt', 'mine\n')
    expect(await pull(host())).toEqual(stoppedAs('in_the_way', { files: ['notes.txt'] }))
    expect(read('notes.txt')).toBe('mine\n')
    expect(world.git(copy, 'status', '--porcelain', '--untracked-files=no')).toBe('')
  })

  test('stops when both have commits, and when only this copy has', async () => {
    write('mine.py', 'x\n')
    world.git(copy, 'add', '-A')
    world.git(copy, 'commit', '--quiet', '-m', 'mine')

    const mine = head()

    expect(await pull(host())).toEqual(stoppedAs('ahead'))
    world.commit({ 'README.md': 'two\n' })
    expect(await pull(host())).toEqual(stoppedAs('diverged'))
    expect(head()).toBe(mine)
    expect(read('README.md')).toBe('one\n')
  })

  test('works in a copy with only the last commits', async () => {
    world.commit({ 'README.md': 'two\n' })
    world.git(world.root, 'clone', '--quiet', '--depth', '1', world.address, path.join(world.root, 'short'))
    const newest = world.commit({ 'README.md': 'three\n' })

    expect(await pull(gitHere(path.join(world.root, 'short'), world.env, 'git')!)).toEqual({ commits: 1, status: 'pulled' })
    expect(world.git(path.join(world.root, 'short'), 'rev-parse', 'HEAD')).toBe(newest)
  })

  test.each<[string, string, () => void]>([
    ['no remote', 'no_remote', () => world.git(copy, 'remote', 'remove', 'origin')],
    ['an address that runs a program', 'address', () => world.git(copy, 'remote', 'set-url', 'origin', 'ext::sh -c touch% /tmp/x')],
    ['a folder as the address', 'address', () => world.git(copy, 'remote', 'set-url', 'origin', `file://${world.root}/server/cohort.git`)],
    ['no branch', 'on_no_branch', () => world.git(copy, 'checkout', '--quiet', '--detach')],
    ['a branch the server does not have', 'no_branch', () => world.git(copy, 'checkout', '--quiet', '-b', 'only-here')],
    ['another git at work', 'busy', () => (world.commit({ 'README.md': 'two\n' }), write('.git/index.lock', ''))]
  ])('%s: %s', async (_, why, make) => {
    make()

    const before = head()

    expect(await pull(host())).toEqual(stoppedAs(why))
    expect(head()).toBe(before)
  })

  test('a folder in a repository, and a folder without one, are no copy', async () => {
    expect(await pull(gitHere(path.join(copy, 'src'), world.env, 'git')!)).toEqual(stoppedAs('not_a_repository'))
    expect(await pull(gitHere(world.home, world.env, 'git')!)).toEqual(stoppedAs('not_a_repository'))
    expect(gitHere(path.join(copy, 'gone'), world.env, 'git')).toBeNull()
    expect(await pull(gitHere(copy, world.env, null)!)).toEqual(stoppedAs('no_git'))
  })
})

describe('what the repository names does not run', () => {
  test('its hooks and its file watcher', async () => {
    const [hook, watcher] = [trap('hook'), trap('watcher')]

    for (const name of ['post-merge', 'post-checkout', 'reference-transaction', 'post-index-change', 'pre-auto-gc']) {
      symlinkSync(hook.file, path.join(copy, '.git', 'hooks', name))
    }

    world.git(copy, 'config', 'core.fsmonitor', watcher.file)
    world.commit({ 'README.md': 'two\n' })
    expect(await pull(host())).toEqual({ commits: 1, status: 'pulled' })
    expect([hook.ran(), watcher.ran()]).toEqual([false, false])
    // They are there to run: git alone runs them.
    world.commit({ 'README.md': 'three\n' })
    world.git(copy, 'pull', '--quiet')
    expect([hook.ran(), watcher.ran()]).toEqual([true, true])
  })

  test('its ssh command, its helper for passwords and an address it rewrites', async () => {
    const [ssh, helper] = [trap('other-ssh'), trap('helper')]

    world.git(copy, 'config', 'core.sshCommand', ssh.file)
    world.git(copy, 'config', 'credential.helper', `!${helper.file}`)
    world.git(copy, 'config', 'core.askPass', helper.file)
    world.git(copy, 'config', 'url.ext::sh -c false .insteadOf', 'ssh://git@git.example.org/')
    world.commit({ 'README.md': 'two\n' })
    expect(await pull(host())).toEqual({ commits: 1, status: 'pulled' })
    expect([ssh.ran(), helper.ran()]).toEqual([false, false])
  })

  test.each([
    ['filter.fmt.smudge', 'filter.fmt.smudge'],
    ['filter.fmt.process', 'filter.fmt.process'],
    ['hook.after.command', 'hook.after.command'],
    ['lfs.customtransfer.x.path', 'lfs.customtransfer.x.path'],
    ['lfs.standalonetransferagent', 'lfs.standalonetransferagent']
  ])('with %s there is no pull, and the setting is named', async (setting, named) => {
    const program = trap('program')

    world.git(copy, 'config', setting, program.file)
    world.commit({ '.gitattributes': '* filter=fmt\n', 'README.md': 'two\n' })

    const answer = await pull(host())

    expect(answer).toMatchObject({ files: [named], status: 'stopped', why: 'programs' })
    expect(program.ran()).toBe(false)
    expect(read('README.md')).toBe('one\n')
  })

  test('a program named in a file its settings include is found too', async () => {
    writeFileSync(path.join(copy, 'more.cfg'), '[filter "fmt"]\n\tclean = false\n')
    world.git(copy, 'config', 'include.path', '../more.cfg')
    expect(await pull(host())).toMatchObject({ files: ['filter.fmt.clean'], why: 'programs' })
  })

  test('git-lfs, set up for this repository alone, is the user’s own program', async () => {
    world.git(copy, 'config', 'filter.lfs.smudge', 'git-lfs smudge -- %f')
    world.git(copy, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f')
    world.git(copy, 'config', 'filter.lfs.process', 'git-lfs filter-process')
    world.commit({ 'README.md': 'two\n' })
    expect(await pull(host())).toEqual({ commits: 1, status: 'pulled' })
    world.git(copy, 'config', 'filter.lfs.smudge', 'git-lfs smudge -- %f; true')
    expect(await pull(host())).toMatchObject({ files: ['filter.lfs.smudge'], why: 'programs' })
  })
})

describe('the server', () => {
  test.each([
    ['git@git.example.org: Permission denied (publickey).', 'sign_in'],
    ['Enter passphrase for key: \nToo many authentication failures', 'sign_in'],
    ['Host key verification failed.', 'host_key'],
    ['ssh: Could not resolve hostname git.example.org: nodename nor servname provided', 'unreachable'],
    ['ssh: connect to host git.example.org port 22: Operation timed out', 'unreachable'],
    ['ERROR: Repository not found.', 'not_found']
  ])('says “%s”: %s, and nothing changed', async (words, why) => {
    const before = head()

    world.fail(`${words}\n`)
    expect(await pull(host())).toEqual(stoppedAs(why))
    expect(head()).toBe(before)
  })

  test('is reached by the user’s own ssh, which is told never to ask', async () => {
    await pull(host())
    expect(world.sshCalls().at(-1)).toMatch(/^-o BatchMode=yes -o ConnectTimeout=15 .*git@git\.example\.org/)
    expect(quietSsh('"C:/Program Files/OpenSSH/ssh.exe" -i key')).toBe(
      '"C:/Program Files/OpenSSH/ssh.exe" -o BatchMode=yes -o ConnectTimeout=15 -i key'
    )
    expect(quietSsh('plink -batch')).toBeNull()
    expect(quietSsh(undefined)).toBe('ssh -o BatchMode=yes -o ConnectTimeout=15')
  })

  test('that goes away in the middle leaves the copy as it was', async () => {
    const before = head()

    world.commit({ 'README.md': 'two\n' })

    const own = host()

    const cut: GitHost = {
      ...own,
      run: (args, options) =>
        args.includes('fetch')
          ? Promise.resolve({ code: null, stderr: '', stdout: '', stopped: 'connection_lost' })
          : own.run(args, options)
    }

    expect(await pull(cut)).toEqual(stoppedAs('not_connected'))
    expect(head()).toBe(before)
    expect(world.git(copy, 'status', '--porcelain')).toBe('')
  })
})

describe('a disk that is full', () => {
  test('is seen before anything is written', async () => {
    const before = head()

    world.commit({ 'big.txt': 'x'.repeat(1000) })
    expect(await pull(host({ free: async () => 20 * 1024 * 1024 + 999 }))).toEqual(stoppedAs('disk_full'))
    expect(head()).toBe(before)
    expect(existsSync(path.join(copy, 'big.txt'))).toBe(false)
    expect(await pull(host({ free: async () => 20 * 1024 * 1024 + 1000 }))).toEqual({ commits: 1, status: 'pulled' })
  })

  test('while the files are written: those of before are back, and no half file is left', async () => {
    const before = head()

    world.commit({ 'README.md': 'two\n', 'src/count.py': null, 'table.csv': 'a,b\n' })

    const own = host()

    // As git leaves a folder when the disk fills in the middle of its writing.
    const full: GitHost = {
      ...own,
      run: async (args, options) => {
        if (!args.includes('merge')) {
          return own.run(args, options)
        }

        write('README.md', 'tw')
        write('table.csv', 'a')

        return { code: 1, stderr: 'error: unable to write file table.csv\n', stdout: '', stopped: null }
      }
    }

    expect(await pull(full)).toEqual(stoppedAs('disk_full'))
    expect(head()).toBe(before)
    expect(read('README.md')).toBe('one\n')
    expect(read('src/count.py')).toBe('print(1)\n')
    expect(existsSync(path.join(copy, 'table.csv'))).toBe(false)
    expect(world.git(copy, 'status', '--porcelain')).toBe('')
  })
})

describe('an address', () => {
  test.each([
    ['ssh://me@login.hpc.example.org/lab/a.git', true],
    ['me@LOGIN.hpc.example.org:lab/a.git', true],
    ['https://login.hpc.example.org:8443/a.git', true],
    ['cluster:lab/a.git', true],
    ['ssh://cluster/lab/a.git', true],
    ['https://git.example.org/lab/a.git', false],
    ['git@git.example.org:lab/a.git', false],
    // Others of the cluster, and what does not say what it is.
    ['git@data.hpc.example.org:/lab/a.git', true],
    ['ssh://login2.HPC.example.org/lab/a.git', true],
    ['git@login.hpc.example.org.:/lab/a.git', true],
    ['git@mover.example.net:/lab/a.git', true],
    ['git@10.0.0.4:/lab/a.git', true],
    ['https://0x0a.0.0.4/lab/a.git', true],
    ['ssh://git@[fe80::1]/lab/a.git', true],
    ['git@nothpc.example.org:lab/a.git', false],
    ['git@other.example.com:lab/a.git', false],
    ['https://git.example.org/10.0.0.4', false]
  ])('%s may be the HPC: %s', (address, isIt) =>
    expect(mayBeHpc(address, ['login.hpc.example.org', 'mover.example.net'])).toBe(isIt))

  test.each([
    ['https://git.example.org/lab/cohort.git', true],
    ['https://git.example.org:8443/lab/cohort', true],
    ['ssh://git@git.example.org:22/lab/cohort.git', true],
    ['git@git.example.org:lab/cohort.git', true],
    ['git.example.org:lab/cohort.git', true],
    ['  https://git.example.org/a.git  ', true],
    ['', false],
    ['http://git.example.org/lab/cohort.git', false],
    ['git://git.example.org/lab/cohort.git', false],
    ['file:///Users/x/cohort.git', false],
    ['/Users/x/cohort.git', false],
    ['../cohort.git', false],
    ['C:/work/cohort', false],
    ['C:\\work\\cohort', false],
    ['ext::sh -c touch% /tmp/x', false],
    ['ext::sh', false],
    ['fd::17', false],
    ['--upload-pack=touch /tmp/x', false],
    ['-oProxyCommand=x:y', false],
    ['ssh://-oProxyCommand=x/lab', false],
    ['git@-oProxyCommand=x:lab', false],
    ['git@git.example.org:-x', false],
    ['https://git.example.org', false],
    ['https://git.example.org/a b.git', false],
    ['https://git.example.org/a\nb.git', false],
    [`https://git.example.org/${'a'.repeat(1100)}`, false]
  ])('%s: %s', (address, taken) => {
    expect('address' in gitAddress(address, true)).toBe(taken)
  })

  test('with a password or a token is not taken from the user, and used when git has it', () => {
    for (const address of ['https://me:secret@git.example.org/a.git', 'https://token@git.example.org/a.git', 'ssh://me:secret@git.example.org/a.git']) {
      expect(gitAddress(address, true)).toEqual({ problem: 'address_password' })
      expect(gitAddress(address, false)).toEqual({ address })
    }
  })

  test('gives the folder its name', () => {
    expect(repositoryName('https://git.example.org/lab/cohort.git/')).toBe('cohort')
    expect(repositoryName('git@git.example.org:cohort')).toBe('cohort')
    expect(repositoryName('https://git.example.org/lab/..')).toBe('')
  })
})

describe('a clone', () => {
  const ask = (over: object = {}) => ({ address: world.address, parent: path.join(world.root, 'work'), ...over })
  const options = (over: object = {}) => ({ athenaDir: path.join(world.home, '.hermes', 'athena'), env: world.env, git: 'git', homeDir: world.home, ...over })

  beforeEach(() => mkdirSync(path.join(world.root, 'work')))

  const inWork = () => readdirSync(path.join(world.root, 'work'))

  test('makes a folder with the name of the repository, or the one the user gave', async () => {
    const made = path.join(world.root, 'work', 'cohort')

    expect(await clone(ask(), options())).toEqual({ path: made, status: 'cloned' })
    expect(readFileSync(path.join(made, 'README.md'), 'utf8')).toBe('one\n')
    expect(world.git(made, 'remote', 'get-url', 'origin')).toBe(world.address)
    expect(world.git(made, 'config', '--local', '--list')).not.toContain('hooks')
    expect(await clone(ask({ name: 'second' }), options())).toMatchObject({ status: 'cloned' })
    expect(inWork().sort()).toEqual(['cohort', 'second'])
  })

  test('never takes the place of something', async () => {
    writeFileSync(path.join(world.root, 'work', 'cohort'), 'mine')
    expect(await clone(ask(), options())).toEqual({
      path: path.join(world.root, 'work', 'cohort'),
      status: 'stopped',
      why: 'exists'
    })
    expect(inWork()).toEqual(['cohort'])
  })

  test.each<[string, object, string]>([
    ['a program for an address', { address: 'ext::sh -c true' }, 'address'],
    ['a token in the address', { address: 'https://token@git.example.org/a.git' }, 'address_password'],
    ['a name that leads out', { name: '../out' }, 'name'],
    ['a hidden name', { name: '.git' }, 'name'],
    ['a parent that is not there', { parent: '/nowhere/at/all' }, 'no_parent'],
    ['a parent that is no full path', { parent: 'work' }, 'no_parent']
  ])('%s: %s', async (_, over, why) => {
    expect(await clone(ask(over), options())).toMatchObject({ status: 'stopped', why })
    expect(inWork()).toEqual([])
  })

  test('is not put in Athena’s own folder, or among the settings of the user’s apps', async () => {
    for (const folder of ['.hermes/projects', 'Library/Preferences', '.ssh']) {
      mkdirSync(path.join(world.home, folder), { recursive: true })
      mkdirSync(path.join(world.home, '.hermes', 'athena'), { recursive: true })
      expect(await clone(ask({ parent: path.join(world.home, folder) }), options())).toMatchObject({ why: 'protected' })
    }

    mkdirSync(path.join(world.home, 'Library', 'CloudStorage', 'OneDrive-Lab'), { recursive: true })
    expect(await clone(ask({ parent: path.join(world.home, 'Library', 'CloudStorage', 'OneDrive-Lab') }), options())).toMatchObject({
      status: 'cloned'
    })
  })

  test.each([
    ['git@git.example.org: Permission denied (publickey).', 'sign_in'],
    ['ERROR: Repository not found.', 'not_found']
  ])('that fails with “%s” leaves nothing: %s', async (words, why) => {
    world.fail(words)
    expect(await clone(ask(), options())).toEqual({ status: 'stopped', why })
    expect(inWork()).toEqual([])
  })

  test('is stopped by the user or by its time, with nothing left and no git running', async () => {
    writeFileSync(path.join(world.root, 'bin', 'ssh'), `#!/bin/sh\necho $$ >> '${world.root}/pids'\nsleep 60\n`)

    const stop = new AbortController()
    const running = clone(ask(), options({ signal: stop.signal }))

    await expect.poll(() => existsSync(path.join(world.root, 'pids'))).toBe(true)
    stop.abort()
    expect(await running).toEqual({ status: 'stopped', why: 'stopped' })
    expect(await clone(ask(), options({ timeoutMs: 1000 }))).toEqual({ status: 'stopped', why: 'timed_out' })
    expect(inWork()).toEqual([])

    for (const pid of readFileSync(path.join(world.root, 'pids'), 'utf8').trim().split('\n')) {
      await expect.poll(() => { try { return process.kill(Number(pid), 0) } catch { return false } }).toBe(false)
    }
  })
})
