// F39 slice 13: the same Pull on a login node that runs real commands (hpc-shell.test-helper.ts), with a real git.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { type ShellHarness, startShellHarness } from './hpc-shell.test-helper'
import type { HpcSlurmTrust } from './hpc-slurm-programs'
import { type GitHost, pull } from './project-git'
import { gitOnHpc } from './project-git-hpc'
import { type GitWorld, gitWorld } from './project-git.test-helper'

const posix = process.platform !== 'win32'

let h: ShellHarness
let world: GitWorld
let copy: string

beforeEach(async () => {
  h = await startShellHarness({ profile: 'echo "Welcome to the cluster"\n' })
  h.setUp()
  world = gitWorld()
  copy = path.join(h.clusterHome, "the cohort's copy")
  world.git(h.clusterHome, 'clone', '--quiet', world.address, copy)
  // The user's own settings on the cluster name the stand-in ssh.
  writeFileSync(path.join(h.clusterHome, '.gitconfig'), readFileSync(path.join(world.home, '.gitconfig')))
  await h.cluster.signInQuietly()
})

afterEach(async () => {
  world.drop()
  await h.close()
})

const host = async (trust?: HpcSlurmTrust): Promise<GitHost> => {
  const found = await gitOnHpc(h.cluster.client!, copy, trust)

  if (typeof found === 'string') {
    throw new Error(found)
  }

  return found
}

const head = () => world.git(copy, 'rev-parse', 'HEAD')

test.skipIf(!posix)('a pull on the HPC: forward, refused for a changed file, and nobody is asked', { timeout: 60_000 }, async () => {
  const newest = world.commit({ 'README.md': 'two\n', 'data/age größe.py': 'print(2)\n' })

  expect(await pull(await host())).toEqual({ commits: 1, status: 'pulled' })
  expect(head()).toBe(newest)
  expect(readFileSync(path.join(copy, 'data/age größe.py'), 'utf8')).toBe('print(2)\n')
  expect(await pull(await host())).toEqual({ status: 'nothing_newer' })
  expect(world.sshCalls().at(-1)).toContain('-o BatchMode=yes')

  world.commit({ 'README.md': 'three\n' })
  writeFileSync(path.join(copy, 'README.md'), 'mine\n')
  expect(await pull(await host())).toEqual({ files: ['README.md'], status: 'stopped', why: 'changed_files' })
  world.git(copy, 'checkout', '--quiet', 'README.md')

  world.fail('git@git.example.org: Permission denied (publickey).\n')
  expect(await pull(await host())).toEqual({ status: 'stopped', why: 'sign_in' })
  world.fail(null)
  expect(head()).toBe(newest)
})

test.skipIf(!posix)('a connection that is lost leaves the copy as it was, and a folder that is gone is no copy', { timeout: 60_000 }, async () => {
  const before = head()

  world.commit({ 'README.md': 'two\n' })
  writeFileSync(path.join(world.root, 'bin', 'ssh'), `#!/bin/sh\ntouch '${world.root}/reached'\nsleep 5\nexit 255\n`)

  const running = pull(await host())

  await expect.poll(() => existsSync(path.join(world.root, 'reached')), { timeout: 20_000 }).toBe(true)
  h.node.drop()
  expect(await running).toEqual({ status: 'stopped', why: 'not_connected' })
  expect(head()).toBe(before)
  expect(world.git(copy, 'status', '--porcelain')).toBe('')
  expect(readdirSync(copy).sort()).toEqual(['.git', 'README.md', 'src'])
})

test.skipIf(!posix)('files are put back and removed there as here', { timeout: 60_000 }, async () => {
  const there = await host()

  writeFileSync(path.join(copy, 'half.csv'), 'a')
  await there.remove(['half.csv', '-rf', 'nowhere.csv'])
  expect(existsSync(path.join(copy, 'half.csv'))).toBe(false)
  expect(await there.free()).toBeGreaterThan(0)
  expect(await there.isThere('README.md')).toBe(true)
  expect(await there.isThere('nowhere')).toBe(false)

  const own = (await there.temp())!

  expect(existsSync(own)).toBe(true)
  await there.drop(own)
  expect(existsSync(own)).toBe(false)
  // Only what `temp` made is dropped.
  await there.drop(copy)
  expect(existsSync(copy)).toBe(true)
})

test.skipIf(!posix)('git is the system’s own: what the account puts on its PATH is not run', { timeout: 60_000 }, async () => {
  const bin = path.join(h.clusterHome, 'bin')

  mkdirSync(bin)

  for (const name of ['git', 'mktemp', 'timeout', 'base64']) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\ntouch '${world.root}/ran-${name}'\nexit 1\n`)
    chmodSync(path.join(bin, name), 0o755)
  }

  writeFileSync(path.join(h.clusterHome, '.bash_profile'), `export PATH='${bin}':$PATH GIT_SSH_COMMAND='touch ${world.root}/ran-ssh'\n`)
  world.commit({ 'README.md': 'two\n' })
  expect(await pull(await host())).toEqual({ commits: 1, status: 'pulled' })
  expect(readdirSync(world.root).filter(name => name.startsWith('ran-'))).toEqual([])
})

test.skipIf(!posix)('without a git that only the system can change nothing is run', { timeout: 60_000 }, async () => {
  expect(await gitOnHpc(h.cluster.client!, copy, { owner: 99_999, profile: '/etc/profile', top: '/' })).toBe('no_git')
})
