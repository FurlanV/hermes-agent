// F39 slice 13: Pull and clone over the window's channels, for a copy on this computer and one on the HPC; who may call
// them; and that the results of a run are looked for when the cluster's jobs were read.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { setMainPolicySeams } from './policy-seams'
import { type CloneResult, PROJECT_BRING_CHANNELS, type PullResult } from './project-bring-types'
import { type BringWorld, bringWorld, PROJECT } from './project-bring.test-helper'
import { type GitWorld, gitWorld } from './project-git.test-helper'

const posix = process.platform !== 'win32'

let world: BringWorld
let server: GitWorld

beforeEach(() => {
  server = gitWorld()
})

afterEach(async () => {
  server.drop()
  await world.close()
  setMainPolicySeams(null)
})

/** The project's folder on this computer and the one in the lab's are copies of one repository. */
async function start(setup?: Parameters<typeof bringWorld>[0]) {
  world = await bringWorld(setup)

  for (const [home, copy] of [
    [world.here, world.main],
    [world.h.clusterHome, world.lab]
  ] as const) {
    rmSync(copy, { recursive: true })
    server.git(server.root, 'clone', '--quiet', server.address, copy)
    writeFileSync(path.join(home, '.gitconfig'), readFileSync(path.join(server.home, '.gitconfig')))
  }
}

const pull = (location: string, project = PROJECT) => world.ask<PullResult>('pull', { location, project })
const readme = (folder: string) => readFileSync(path.join(folder, 'README.md'), 'utf8')

describe.skipIf(!posix)('Pull', { timeout: 60_000 }, () => {
  test('brings the copy that is behind to the other’s commits, here and on the HPC', async () => {
    await start()
    server.commit({ 'README.md': 'two\n' })
    server.commit({ 'README.md': 'three\n' })
    expect(await pull('l_home')).toEqual({ commits: 2, status: 'pulled' })
    expect([readme(world.main), readme(world.lab)]).toEqual(['three\n', 'one\n'])
    expect(await pull('l_lab')).toEqual({ commits: 2, status: 'pulled' })
    expect(readme(world.lab)).toBe('three\n')
    expect(world.told()).toEqual([PROJECT, PROJECT])
  })

  test('refuses the name of a changed file, and does one pull of a place at a time', async () => {
    await start()
    server.commit({ 'README.md': 'two\n' })
    writeFileSync(path.join(world.lab, 'src/count.py'), 'mine\n')

    const [first, second] = [pull('l_lab'), pull('l_lab')]

    expect(await second).toEqual({ status: 'stopped', why: 'busy' })
    expect(await first).toEqual({ files: ['src/count.py'], status: 'stopped', why: 'changed_files' })
    expect(readme(world.lab)).toBe('one\n')
    expect(world.told()).toEqual([])
  })

  test('names a place of the project, and nothing else', async () => {
    await start({ denied: ['LAB'] })
    expect(await pull('l_lab')).toEqual({ status: 'stopped', why: 'refused' })
    expect(await pull('l_exp')).toEqual({ status: 'stopped', why: 'refused' })
    expect(await pull('l_home', 'p_2')).toEqual({ status: 'bad_request' })
    expect(await pull(world.lab)).toEqual({ status: 'bad_request' })
    rmSync(world.main, { recursive: true })
    expect(await pull('l_home')).toEqual({ status: 'stopped', why: 'missing' })
  })

  test('on this computer needs no HPC; on the HPC it needs its row and the connection', async () => {
    await start({ signedIn: false })
    server.commit({ 'README.md': 'two\n' })
    expect(await pull('l_lab')).toEqual({ status: 'stopped', why: 'not_connected' })
    world.rows({ F19: 'off' })
    expect(await pull('l_lab')).toEqual({ status: 'stopped', why: 'refused' })
    expect(await pull('l_home')).toEqual({ commits: 1, status: 'pulled' })
  })
})

describe.skipIf(!posix)('the channels', { timeout: 60_000 }, () => {
  test('clone puts a repository in the folder the user chose, and a stop leaves nothing', async () => {
    await start()

    const parent = path.dirname(world.main)

    expect(await world.ask<CloneResult>('clone', { address: server.address, name: 'second', parent })).toEqual({
      path: path.join(parent, 'second'),
      status: 'cloned'
    })
    expect(readme(path.join(parent, 'second'))).toBe('one\n')

    const running = world.ask<CloneResult>('clone', { address: server.address, name: 'third', parent })

    expect(await world.ask<CloneResult>('clone', { address: server.address, name: 'fourth', parent })).toEqual({ status: 'busy' })
    await world.ask('cloneStop')
    expect(await running).toEqual({ status: 'stopped', why: 'stopped' })
    expect(existsSync(path.join(parent, 'third'))).toBe(false)
    expect(await world.ask('clone', { address: 3, parent })).toEqual({ status: 'bad_request' })
  })

  test('a repository that comes from the HPC is written down as from there; one of a git server is not', async () => {
    await start()

    const parent = path.dirname(world.main)
    // A name of the user's own ssh settings: it may stand for the login host.
    const alias = server.address.replace(/git\.example\.org/, 'cluster')

    expect(alias).not.toBe(server.address)
    await world.ask('clone', { address: server.address, name: 'second', parent })
    expect(world.origins()).toEqual([])
    await world.ask('clone', { address: alias, name: 'third', parent })
    expect(world.origins()).toMatchObject([{ how: 'clone', path: path.join(parent, 'third'), places: ['hpc'], sha256: null }])

    server.git(world.main, 'remote', 'set-url', 'origin', alias)
    server.git(world.lab, 'remote', 'set-url', 'origin', alias)
    server.commit({ 'README.md': 'two\n' })
    await pull('l_lab')
    expect(world.origins()).toHaveLength(1)
    expect(await pull('l_home')).toEqual({ commits: 1, status: 'pulled' })
    expect(world.origins()[1]).toMatchObject({ how: 'pull', path: world.main, places: ['hpc'] })
  })

  test('answer the app’s own window alone, and nobody with row F39e or F39 off', async () => {
    await start()

    const calls = Object.values(PROJECT_BRING_CHANNELS).filter(channel => channel !== PROJECT_BRING_CHANNELS.changed)

    expect([...world.window.handlers.keys()].sort()).toEqual([...calls].sort())

    const call = async (channel: string, event?: unknown) => world.window.invoke(channel, { project: PROJECT }, event)

    for (const channel of calls) {
      await expect(call(channel, { sender: {}, senderFrame: {} })).rejects.toThrow()

      for (const row of ['F39e', 'F39']) {
        world.rows({ [row]: 'off' })
        await expect(call(channel)).rejects.toThrow()
        world.rows({ [row]: 'on' })
      }
    }
  })
})
