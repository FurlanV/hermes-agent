// F39 slice 13: a Pull that git refuses, or that ends in the middle of its writing, with a real git. What is outside the
// copy, what the user saved meanwhile and what was there before stays; what git wrote is taken back; and the answer names
// what is not as it was. And what git-lfs would run of a repository's settings does not run.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { type GitHost, type GitRun, pull } from './project-git'
import { gitHere } from './project-git-here'
import { type GitWorld, gitWorld } from './project-git.test-helper'

const posix = process.platform !== 'win32'

let world: GitWorld
let copy: string

beforeEach(() => {
  world = gitWorld()
  copy = world.copy('copy')
})

afterEach(() => world.drop())

const own = (): GitHost => gitHere(copy, world.env, 'git')!
const read = (name: string) => readFileSync(path.join(copy, name), 'utf8')
const write = (name: string, text: string) => writeFileSync(path.join(copy, name), text)
const head = () => world.git(copy, 'rev-parse', 'HEAD')
const status = () => world.git(copy, 'status', '--porcelain')

/** The copy, with something done in place of git's writing. */
const writing = (work: () => void, said: Partial<GitRun> = { stopped: 'timed_out' }): GitHost => {
  const host = own()

  return {
    ...host,
    run: async (args, options) => {
      if (!args.includes('merge')) {
        return host.run(args, options)
      }

      work()

      return { code: null, stderr: '', stdout: '', stopped: null, ...said }
    }
  }
}

/** A program that leaves a file when it runs, and fails. */
function trap(name: string): { file: string; ran: () => boolean } {
  const file = path.join(world.root, name)

  writeFileSync(file, `#!/bin/sh\ntouch '${file}-ran'\nexit 1\n`)
  chmodSync(file, 0o755)

  return { file, ran: () => existsSync(`${file}-ran`) }
}

describe.skipIf(!posix)('a pull that git refuses', () => {
  test('takes nothing away through a link in the copy', async () => {
    const keys = path.join(world.home, 'keys')

    mkdirSync(keys)
    writeFileSync(path.join(keys, 'config'), 'mine')
    symlinkSync('../home/keys', path.join(world.root, 'colleague/data'))
    world.commit({ 'a.txt': 'a' })
    expect(await pull(own())).toEqual({ commits: 1, status: 'pulled' })

    const before = head()

    // A folder where the link was, and a path no git writes.
    world.odd({ 'data/config': 'theirs', 'z/.git': 'x' }, ['data'])
    expect(await pull(own())).toEqual({ status: 'stopped', why: 'failed' })
    expect(readFileSync(path.join(keys, 'config'), 'utf8')).toBe('mine')
    expect(lstatSync(path.join(copy, 'data')).isSymbolicLink()).toBe(true)
    expect(head()).toBe(before)
    expect(status()).toBe('')
  })

  test('is not begun: git is asked first', async () => {
    let merged = false

    world.odd({ 'z/.git': 'x' })
    expect(await pull(writing(() => (merged = true)))).toEqual({ status: 'stopped', why: 'failed' })
    expect(merged).toBe(false)
  })

  test('works in a copied folder, whose files have other times than git kept', async () => {
    const other = path.join(world.root, 'other')
    const newest = world.commit({ 'README.md': 'two\n' })

    execFileSync('cp', ['-R', copy, other])
    execFileSync('touch', ['-t', '202001010000', path.join(other, 'README.md')])
    expect(await pull(gitHere(other, world.env, 'git')!)).toEqual({ commits: 1, status: 'pulled' })
    expect(world.git(other, 'rev-parse', 'HEAD')).toBe(newest)
  })
})

describe.skipIf(!posix)('a pull that ends in the middle', () => {
  test('leaves a file the user saved meanwhile, and names it', async () => {
    world.commit({ 'README.md': 'two\n', 'src/count.py': 'print(2)\n' })

    const before = head()

    const host = writing(() => {
      write('README.md', 'MY EDIT')
      write('src/count.py', 'print(2)\n')
    })

    expect(await pull(host)).toEqual({ changed: 'some', files: ['README.md'], status: 'stopped', why: 'timed_out' })
    expect(read('README.md')).toBe('MY EDIT')
    expect(read('src/count.py')).toBe('print(1)\n')
    expect(head()).toBe(before)
  })

  test('with a real git that is stopped by its time', async () => {
    const slow = path.join(world.root, 'slow')
    const host = own()

    writeFileSync(slow, `#!/bin/sh\ncat\ntouch '${slow}-reached'\nsleep 20\n`)
    chmodSync(slow, 0o755)
    world.git(copy, 'config', '--global', 'filter.slow.smudge', slow)
    world.commit({ '.gitattributes': '*.slow filter=slow\n', 'README.md': 'two\n', 'src/new/b.slow': 'b\n' })

    const running = pull({
      ...host,
      run: (args, options) => host.run(args, args.includes('merge') ? { ...options, timeoutMs: 3000 } : options)
    })

    await expect.poll(() => existsSync(`${slow}-reached`), { timeout: 20_000 }).toBe(true)
    write('README.md', 'MY EDIT')
    expect(await running).toEqual({ changed: 'some', files: ['README.md'], status: 'stopped', why: 'timed_out' })
    expect(read('README.md')).toBe('MY EDIT')
    expect(status()).toBe('M README.md')
    expect(readdirSync(path.join(copy, 'src'))).toEqual(['count.py'])
    expect(existsSync(path.join(copy, '.git/index.lock'))).toBe(false)
  }, 40_000)

  test('takes back what git wrote: whole, cut short, a link, a file for a folder and a folder for a file', async () => {
    world.commit({ 'notes/a.md': 'a\n', 'table': 't\n' })
    await pull(own())

    const before = head()

    rmSync(path.join(world.root, 'colleague/notes'), { recursive: true })
    rmSync(path.join(world.root, 'colleague/table'))
    symlinkSync('README.md', path.join(world.root, 'colleague/link'))
    world.commit({ 'README.md': 'two\n', 'notes': 'a file\n', 'table/one/x.csv': 'x\n', 'whole.csv': 'a,b\n' })

    const host = writing(
      () => {
        write('README.md', 'tw')
        rmSync(path.join(copy, 'notes'), { recursive: true })
        write('notes', 'a file\n')
        rmSync(path.join(copy, 'table'))
        mkdirSync(path.join(copy, 'table/one'), { recursive: true })
        write('table/one/x.csv', '')
        write('whole.csv', 'a,b\n')
        symlinkSync('README.md', path.join(copy, 'link'))
      },
      { code: 1, stderr: 'error: unable to write file table/one/x.csv\n' }
    )

    expect(await pull(host)).toEqual({ status: 'stopped', why: 'disk_full' })
    expect(read('README.md')).toBe('one\n')
    expect(read('notes/a.md')).toBe('a\n')
    expect(read('table')).toBe('t\n')
    expect(readdirSync(copy).sort()).toEqual(['.git', 'README.md', 'notes', 'src', 'table'])
    expect(head()).toBe(before)
    expect(status()).toBe('')
  })

  test('keeps the user’s own files where git was to put something', async () => {
    world.commit({ 'new.csv': 'theirs\n', 'src/count.py': null, 'src/more/b.py': 'b\n' })

    const host = writing(() => {
      write('new.csv', 'mine\n')
      rmSync(path.join(copy, 'src/count.py'))
      mkdirSync(path.join(copy, 'src/count.py'))
      write('src/count.py/mine.txt', 'mine\n')
    })

    expect(await pull(host)).toEqual({ changed: 'some', files: ['src/count.py', 'new.csv'], status: 'stopped', why: 'timed_out' })
    expect(read('new.csv')).toBe('mine\n')
    expect(read('src/count.py/mine.txt')).toBe('mine\n')
  })

  test('does not go through a link that came to be in place of a folder', async () => {
    const keys = path.join(world.home, 'keys')

    mkdirSync(keys)
    writeFileSync(path.join(keys, 'count.py'), 'print(2)\n')
    writeFileSync(path.join(keys, 'new.py'), 'n\n')
    world.commit({ 'src/count.py': 'print(2)\n', 'src/new.py': 'n\n' })

    const host = writing(() => {
      rmSync(path.join(copy, 'src'), { recursive: true })
      symlinkSync(keys, path.join(copy, 'src'))
    })

    expect(await pull(host)).toMatchObject({ changed: 'some', files: ['src/count.py'] })
    expect(readdirSync(keys).sort()).toEqual(['count.py', 'new.py'])
    expect(readFileSync(path.join(keys, 'count.py'), 'utf8')).toBe('print(2)\n')
  })

  test('says that it is not known when nothing can be seen any more', async () => {
    world.commit({ 'README.md': 'two\n' })
    expect(await pull(writing(() => {}, { stopped: 'connection_lost' }))).toEqual({
      changed: 'unknown',
      status: 'stopped',
      why: 'not_connected'
    })

    expect(await pull({ ...writing(() => write('README.md', 'two\n')), look: async () => null })).toEqual({
      changed: 'unknown',
      status: 'stopped',
      why: 'timed_out'
    })
  })
})

test('a tag with the name of the branch is not in the way', async () => {
  world.git(copy, 'tag', 'main')
  world.commit({ 'README.md': 'two\n' })
  expect(await pull(own())).toEqual({ commits: 1, status: 'pulled' })
  expect(world.git(copy, 'rev-parse', 'refs/remotes/origin/main')).toBe(head())
})

const lfs = (() => {
  try {
    return posix && execFileSync('git', ['lfs', 'version'], { encoding: 'utf8' }).startsWith('git-lfs')
  } catch {
    return false
  }
})()

describe.skipIf(!lfs)('with the user’s git-lfs', () => {
  let address: string
  let server: ReturnType<typeof createServer>

  beforeEach(async () => {
    for (const [key, value] of [
      ['clean', 'git-lfs clean -- %f'],
      ['smudge', 'git-lfs smudge -- %f'],
      ['process', 'git-lfs filter-process'],
      ['required', 'true']
    ]) {
      world.git(copy, 'config', '--global', `filter.lfs.${key}`, value!)
    }

    server = createServer((_, answer) => answer.writeHead(401, { 'LFS-Authenticate': 'Basic realm=x' }).end('{}'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`
    world.odd({
      '.gitattributes': '*.bin filter=lfs\n',
      'x.bin': `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12\n`
    })
  })

  afterEach(() => server.close())

  test.each([
    ['core.sshcommand', (file: string) => file],
    ['credential.helper', (file: string) => `!${file}`],
    ['core.askpass', (file: string) => file],
    [`credential.http://x.example.org.helper`, (file: string) => `!${file}`]
  ])('%s of the repository is named, and does not run', async (setting, value) => {
    const program = trap('program')

    world.git(copy, 'config', setting, value(program.file))
    world.git(copy, 'config', 'lfs.url', address)
    expect(await pull(own())).toEqual({ files: expect.arrayContaining([setting, 'lfs.url']), status: 'stopped', why: 'programs' })
    expect(program.ran()).toBe(false)
  })

  test('one that is set while the server is asked is seen too', async () => {
    const program = trap('program')
    const host = own()

    const late: GitHost = {
      ...host,
      run: async (args, options) => {
        const said = await host.run(args, options)

        if (args.includes('fetch')) {
          world.git(copy, 'config', 'core.sshCommand', program.file)
        }

        return said
      }
    }

    expect(await pull(late)).toMatchObject({ files: ['core.sshcommand'], why: 'programs' })
    expect(program.ran()).toBe(false)
  })

  test('a file .lfsconfig of a commit runs nothing', async () => {
    const program = trap('program')

    world.odd({ '.lfsconfig': `[core]\n\tsshCommand = ${program.file}\n[credential]\n\thelper = !${program.file}\n[lfs]\n\turl = ${address}\n` })
    // Written first, so that git-lfs could read it.
    write('.lfsconfig', `[core]\n\tsshCommand = ${program.file}\n[credential]\n\thelper = !${program.file}\n[lfs]\n\turl = ${address}\n`)
    world.git(copy, 'add', '.lfsconfig')
    world.git(copy, 'commit', '--quiet', '-m', 'x')
    world.git(copy, 'push', '--quiet', '--force', 'origin', 'HEAD:main')
    world.odd({
      '.gitattributes': '*.bin filter=lfs\n',
      'x.bin': `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12\n`
    })
    expect(await pull(own())).toMatchObject({ status: 'stopped' })
    expect(program.ran()).toBe(false)
    expect(status()).toBe('')
  })
})

test('without git-lfs the network step reads none of these, and they stop nothing', async () => {
  world.git(copy, 'config', 'core.sshCommand', '/nowhere/ssh')
  world.git(copy, 'config', 'credential.helper', 'store')
  world.commit({ 'README.md': 'two\n' })
  expect(await pull(own())).toEqual({ commits: 1, status: 'pulled' })
})
