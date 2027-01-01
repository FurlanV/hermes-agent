// F39 slice 13: a file copied between a login node that runs real commands and a made-up computer, over the window's
// channels: Copy here, a dropped file, and the results of a run that ended, by the rule and its sizes.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import {
  COPY_MAX_BYTES,
  type CopyAsk,
  type CopyResult,
  type MeasureResult,
  RESULT_MAX_BYTES,
  type ResultsView,
  RUN_RESULTS_MAX_BYTES
} from './project-bring-types'
import { type BringWorld, bringWorld, PROJECT } from './project-bring.test-helper'
import { freeName, isNameHere, isRelative, placeForCopy, syncedBy } from './project-here'
import { FILE_ORIGINS_FILE } from './project-origins'

const posix = process.platform !== 'win32'
const MB = 1024 * 1024

let world: BringWorld

const made: BringWorld[] = []

const start = async (setup?: Parameters<typeof bringWorld>[0]) => {
  world = await bringWorld(setup)
  made.push(world)
}

afterEach(async () => {
  await Promise.all(made.splice(0).map(one => one.close()))
})

const inResults = (name = '') => path.join(world.main, 'hpc-results', name)
const copy = (file: string, more: Partial<CopyAsk> = {}) => world.ask<CopyResult>('copy', { location: 'l_lab', path: file, ...more })

const logged = () => world.h.log.filter(line => line.includes('project')).join('\n')

/** A file of this size on the cluster that takes no room. */
const sized = (file: string, bytes: number) => {
  world.write(file, '')
  truncateSync(file, bytes)
}

/** Every file in the folder of the copies, also the hidden ones. */
const left = (folder = inResults()): string[] =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)))
        .sort()
    : []

describe.skipIf(!posix)('Copy here', { timeout: 60_000 }, () => {
  test('puts one file in the project’s folder, out of git, and opens with the cluster gone', async () => {
    await start()

    const figure = Buffer.from([...Array(3 * MB).keys()].map(at => at % 251))

    world.write(path.join(world.lab, 'figures/age größe.png'), figure)

    const target = inResults('figures/age größe.png')

    expect(await copy('figures/age größe.png')).toEqual({ path: target, status: 'copied' })
    world.h.node.drop()
    expect(readFileSync(target).equals(figure)).toBe(true)
    expect(statSync(target).mode & 0o077).toBe(0)
    expect(readFileSync(inResults('.gitignore'), 'utf8')).toMatch(/^\*$/m)
    expect(left()).toEqual(['.gitignore', 'figures/age größe.png'])
    expect(world.told()).toEqual([PROJECT])
    expect(logged()).not.toContain('age')
  })

  test('writes down that it came from the HPC before it has its name; without that it does not come', async () => {
    await start()
    world.write(path.join(world.lab, 'age.csv'), 'one')
    await copy('age.csv')

    const file = path.join(world.h.athenaDir, FILE_ORIGINS_FILE)

    expect(world.origins()).toEqual([
      { at: expect.any(Number), how: 'copy', path: inResults('age.csv'), places: ['hpc'], sha256: createHash('sha256').update('one').digest('hex') }
    ])
    expect(statSync(file).mode & 0o777).toBe(0o600)

    world.write(path.join(world.lab, 'age.csv'), 'two')
    await copy('age.csv', { keepBoth: true })
    expect(world.origins().map(line => line.path)).toEqual([inResults('age.csv'), inResults('age 2.csv')])

    rmSync(file)
    mkdirSync(file)
    world.write(path.join(world.lab, 'b.csv'), 'three')
    expect(await copy('b.csv')).toEqual({ status: 'problem', why: 'failed' })
    expect(left()).toEqual(['.gitignore', 'age 2.csv', 'age.csv'])
  })

  test('on Windows a name that leads out, or that Windows cannot have, is refused before anything is written', async () => {
    await start({ platform: 'win32' })

    for (const name of ['..\\..\\..\\AppData\\x.bat', 'a:b', 'con', 'sub/aux.txt', 'x.']) {
      world.write(path.join(world.lab, name), 'a')
      expect(await copy(name)).toEqual({ status: 'problem', why: 'name' })
    }

    expect(existsSync(inResults())).toBe(false)
    world.write(path.join(world.lab, 'sub/context.csv'), 'a')
    expect(await copy('sub/context.csv')).toMatchObject({ status: 'copied' })
    expect(['a b.csv', '.x', 'CON.txt', 'com1', 'lpt²', 'nul .x', 'a|b', 'x ', 'console'].map(name => isNameHere(name, 'win32'))).toEqual([
      true, true, false, false, false, false, false, false, true
    ])
    expect(isNameHere('..\\x', 'linux')).toBe(true)
  })

  test('refuses what is in git’s own folder, both ways', async () => {
    await start()

    const here = path.join(world.here, 'code/.git/config')

    world.write(path.join(world.lab, '.git/config'), 'x')
    world.write(here, 'x')
    symlinkSync(here, path.join(world.here, 'settings.txt'))
    expect(await copy('.git/config')).toEqual({ status: 'problem', why: 'secret' })
    expect(await world.sendTo({ file: here, location: 'l_lab', project: PROJECT })).toEqual({ status: 'problem', why: 'secret' })
    expect(await world.sendTo({ file: path.join(world.here, 'settings.txt'), location: 'l_lab', project: PROJECT })).toEqual({
      status: 'problem',
      why: 'secret'
    })
    world.write(path.join(world.here, 'a.txt'), 'x')
    expect(await world.sendTo({ file: path.join(world.here, 'a.txt'), location: 'l_lab', project: PROJECT, to: '.git/hooks/post-merge' })).toEqual({
      status: 'problem',
      why: 'secret'
    })
    expect(await world.ask('measure', { paths: [here] })).toMatchObject({ files: [{ secret: true }] })
  })

  test.skipIf(process.platform !== 'darwin')('is marked as one from elsewhere', async () => {
    await start()
    world.write(path.join(world.lab, 'age.docx'), 'one')
    await copy('age.docx')
    expect(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', inResults('age.docx')], { encoding: 'utf8' })).toMatch(
      /^0081;[0-9a-f]+;Athena;/
    )
  })

  test('what a copy left that was cut off with the app is removed at the next look, in every folder', async () => {
    await start()

    const old = inResults('figures/.athena-part-0a1b2c3d4e5f')
    const long = new Date(Date.now() - 3600_000)

    world.write(old, 'half')
    utimesSync(old, long, long)
    world.write(inResults('figures/.athena-part-now'), 'half')
    world.write(path.join(world.here, 'elsewhere/.athena-part-x'), 'mine')
    utimesSync(path.join(world.here, 'elsewhere/.athena-part-x'), long, long)
    symlinkSync(path.join(world.here, 'elsewhere'), inResults('link'))
    await world.look()
    expect(readdirSync(inResults('figures'))).toEqual(['.athena-part-now'])
    expect(readdirSync(path.join(world.here, 'elsewhere'))).toEqual(['.athena-part-x'])
  })

  test('never replaces: the same file is there already, another one is asked about, and both can be kept', async () => {
    await start()
    world.write(path.join(world.lab, 'age.csv'), 'one')
    await copy('age.csv')
    expect(await copy('age.csv')).toEqual({ already: true, path: inResults('age.csv'), status: 'copied' })
    // The same size, other content.
    world.write(path.join(world.lab, 'age.csv'), 'two')
    expect(await copy('age.csv')).toEqual({ path: inResults('age.csv'), status: 'exists' })
    expect(readFileSync(inResults('age.csv'), 'utf8')).toBe('one')
    expect(await copy('age.csv', { keepBoth: true })).toEqual({ path: inResults('age 2.csv'), status: 'copied' })
    expect(readFileSync(inResults('age.csv'), 'utf8')).toBe('one')
    expect(readFileSync(inResults('age 2.csv'), 'utf8')).toBe('two')
  })

  test('has a limit of 100 MB, and what is no file or gone is said', async () => {
    await start()
    sized(path.join(world.lab, 'edge.bin'), COPY_MAX_BYTES)
    sized(path.join(world.lab, 'over.bin'), COPY_MAX_BYTES + 1)
    world.write(path.join(world.lab, 'sub/a.csv'), 'a')
    expect(await copy('edge.bin')).toMatchObject({ status: 'copied' })
    expect(statSync(inResults('edge.bin')).size).toBe(COPY_MAX_BYTES)
    expect(await copy('over.bin')).toEqual({ status: 'problem', why: 'too_large' })
    expect(await copy('sub')).toEqual({ status: 'problem', why: 'not_a_file' })
    expect(await copy('gone.csv')).toEqual({ status: 'problem', why: 'missing' })
    expect(left()).toEqual(['.gitignore', 'edge.bin'])
  })

  test('refuses a secret, a denied folder, a link that leads out and a name that is no name', async () => {
    await start({ denied: ['LAB/closed'] })
    world.write(path.join(world.lab, 'closed/a.csv'), 'a')
    world.write(path.join(world.lab, 'keys/lab.pem'), 'a')
    world.write(path.join(world.h.clusterHome, 'other.csv'), 'a')
    symlinkSync(path.join(world.h.clusterHome, 'other.csv'), path.join(world.lab, 'out.csv'))
    symlinkSync(path.join(world.lab, 'closed'), path.join(world.lab, 'open'))
    symlinkSync(path.join(world.lab, 'keys/lab.pem'), path.join(world.lab, 'plain.txt'))
    expect(await copy('keys/lab.pem')).toEqual({ status: 'problem', why: 'secret' })

    for (const file of ['closed/a.csv', 'open/a.csv', 'out.csv', 'plain.txt']) {
      expect(await copy(file)).toEqual({ status: 'problem', why: 'refused' })
    }

    for (const ask of [
      { path: '../a.csv' },
      { path: '/etc/hosts' },
      { path: 'caf\\xE9.csv' },
      { path: '' },
      { location: 'l_home', path: 'a.csv' },
      { location: 'l_exp', path: 'a.csv' },
      { location: 'l_other', path: 'a.csv' },
      { path: 'a.csv', project: 'p_2' }
    ]) {
      expect(await world.ask('copy', { location: 'l_lab', ...ask })).toEqual({ status: 'bad_request' })
    }

    expect(left()).toEqual([])
  })

  test('writes through no link on this computer', async () => {
    await start()
    world.write(path.join(world.lab, 'a.csv'), 'a')
    world.write(path.join(world.here, 'elsewhere/x'), '')
    symlinkSync(path.join(world.here, 'elsewhere'), inResults())
    expect(await copy('a.csv')).toEqual({ status: 'problem', why: 'no_folder' })
    expect(readdirSync(path.join(world.here, 'elsewhere'))).toEqual(['x'])
  })

  test('that is cut off in the middle leaves no half file', async () => {
    await start()
    world.write(path.join(world.lab, 'a.bin'), Buffer.alloc(8 * MB, 1))
    world.program('head', 'if [ "$1" = -c ] && [ "$2" -gt 1000000 ]; then /usr/bin/head -c 3000000; sleep 20; else exec /usr/bin/head "$@"; fi')

    const running = copy('a.bin')

    await expect.poll(() => left().some(file => file.startsWith('.athena-part-')), { timeout: 20_000 }).toBe(true)
    world.h.node.drop()
    expect(await running).toEqual({ status: 'problem', why: 'connection_lost' })
    expect(left()).toEqual(['.gitignore'])
  })

  test('on a disk that takes nothing leaves nothing', async () => {
    await start()
    world.write(path.join(world.lab, 'a.bin'), Buffer.alloc(1000, 1))
    await copy('a.bin')
    world.write(path.join(world.lab, 'b.bin'), Buffer.alloc(1000, 1))
    chmodSync(inResults(), 0o500)
    expect(await copy('b.bin')).toEqual({ status: 'problem', why: 'failed' })
    chmodSync(inResults(), 0o700)
    expect(left()).toEqual(['.gitignore', 'a.bin'])
  })

  test('asks first in a folder that is synced, with the name of the service', async () => {
    await start({ main: 'OneDrive - Lab/Cohort' })
    world.write(path.join(world.lab, 'a.csv'), 'a')
    expect(await copy('a.csv')).toEqual({ service: 'OneDrive', status: 'synced' })
    expect(left()).toEqual([])
    expect(await copy('a.csv', { synced: true })).toMatchObject({ status: 'copied' })
  })

  test('says that the HPC is not connected, and answers nothing with a row off', async () => {
    await start({ signedIn: false })
    expect(await copy('a.csv')).toEqual({ status: 'problem', why: 'not_connected' })

    for (const row of ['F39e', 'F39', 'F19']) {
      world.rows({ [row]: 'off' })
      await expect(copy('a.csv')).rejects.toThrow()
      world.rows({ [row]: 'on' })
    }

    // What is on this computer alone needs no row of the HPC.
    world.rows({ F19: 'off' })
    expect(await world.ask('measure', { paths: [] })).toEqual({ files: [], left: 0, status: 'measured' })
  })
})

describe.skipIf(!posix)('files the user dropped', { timeout: 60_000 }, () => {
  test('are measured: kind, size, what may be secret, and a table of 2 GB', async () => {
    await start()

    const drop = path.join(world.here, 'Downloads')

    world.write(path.join(drop, 'reads/a.csv'), 'abc')
    world.write(path.join(drop, 'reads/sub/b.csv'), 'de')
    world.write(path.join(drop, 'code/.git/HEAD'), 'x')
    world.write(path.join(drop, '.env'), 'x')
    sized(path.join(drop, 'table.csv'), 2048 * MB)

    const answer = await world.ask<MeasureResult>('measure', {
      paths: ['reads', 'code', '.env', 'table.csv', 'gone'].map(name => path.join(drop, name))
    })

    expect(answer.left).toBe(1)
    expect(answer.files.map(({ count, kind, more, name, secret, size }) => [name, kind, count, size, more, secret])).toEqual([
      ['reads', 'folder', 2, 5, false, false],
      ['code', 'repository', 1, 1, false, false],
      ['.env', 'file', null, 1, false, true],
      ['table.csv', 'file', null, 2048 * MB, false, false]
    ])
  })

  test('go to the HPC one by one, only small ones, and never over another', async () => {
    await start()

    const file = path.join(world.here, 'Downloads/age.csv')
    const send = (more: object = {}) => world.ask<CopyResult>('send', { location: 'l_lab', path: file, ...more })

    world.write(file, 'one')
    expect(await send()).toEqual({ path: path.join(world.lab, 'age.csv'), status: 'copied' })
    expect(await send()).toMatchObject({ already: true })
    world.write(file, 'two')
    expect(await send()).toEqual({ path: path.join(world.lab, 'age.csv'), status: 'exists' })
    expect(await send({ keepBoth: true })).toEqual({ path: path.join(world.lab, 'age 2.csv'), status: 'copied' })
    expect(readFileSync(path.join(world.lab, 'age.csv'), 'utf8')).toBe('one')
    expect(readFileSync(path.join(world.lab, 'age 2.csv'), 'utf8')).toBe('two')

    sized(path.join(world.here, 'big.csv'), 2048 * MB)
    world.write(path.join(world.here, 'id_rsa'), 'x')
    world.write(path.join(world.here, 'Library/Preferences/x.plist'), 'x')
    expect(await send({ path: path.join(world.here, 'big.csv') })).toEqual({ status: 'problem', why: 'too_large' })
    expect(await send({ path: path.join(world.here, 'id_rsa') })).toEqual({ status: 'problem', why: 'secret' })
    expect(await send({ path: path.join(world.here, 'Library/Preferences/x.plist') })).toEqual({ status: 'problem', why: 'protected' })
    expect(await send({ path: world.here })).toEqual({ status: 'problem', why: 'not_a_file' })
    expect(readdirSync(world.lab).sort()).toEqual(['age 2.csv', 'age.csv'])
  })
})

describe.skipIf(!posix)('a script main brings to the cluster for a slice', { timeout: 60_000 }, () => {
  test('goes to its path from the place, is not sent twice, and never takes the place of another', async () => {
    await start()

    const file = path.join(world.main, 'slurm/age.sh')
    const send = (more: object = {}) => world.sendTo({ file, location: 'l_lab', project: PROJECT, to: 'slurm/jobs/age.sh', ...more })
    const there = path.join(world.lab, 'slurm/jobs/age.sh')

    world.write(file, '#!/bin/bash\n')
    expect(await send()).toEqual({ path: there, status: 'copied' })
    expect(readFileSync(there, 'utf8')).toBe('#!/bin/bash\n')
    expect(await send()).toEqual({ already: true, path: there, status: 'copied' })
    world.write(file, '#!/bin/bash\necho 2\n')
    expect(await send()).toEqual({ path: there, status: 'exists' })
    expect(readFileSync(there, 'utf8')).toBe('#!/bin/bash\n')

    for (const to of ['../age.sh', '/etc/age.sh', '']) {
      expect(await send({ to })).toEqual({ status: 'bad_request' })
    }

    expect(await send({ location: 'l_home' })).toEqual({ status: 'bad_request' })
    expect(await send({ to: '.ssh/id_rsa' })).toEqual({ status: 'problem', why: 'secret' })
  })
})

describe.skipIf(!posix)('the results of a run', { timeout: 90_000 }, () => {
  const waits = () => Object.fromEntries(world.record().runs.flatMap(run => run.files.map(file => [file.path, file.wait])))

  test('come by themselves once it ended well: those its plan names, by full path or from the job’s folder', async () => {
    await start()
    world.write(path.join(world.lab, 'figures/age.png'), Buffer.alloc(3 * MB, 7))
    world.write(path.join(world.scratch, 'out/counts.csv'), 'n')
    world.write(path.join(world.lab, 'not-named.csv'), 'x')
    world.run(['figures/age.png', path.join(world.scratch, 'out/counts.csv'), 'gone.csv', '/etc/hosts', '../../x'])
    await world.look()
    expect(left()).toEqual(['.gitignore', 'figures/age.png', 'out/counts.csv'])
    // What is in no folder of the project is written down too, so that it is not looked for at each look.
    expect(waits()).toEqual({
      '../../x': 'no_place',
      '/etc/hosts': 'no_place',
      'figures/age.png': null,
      'gone.csv': 'missing',
      'out/counts.csv': null
    })
    expect(statSync(path.join(world.h.athenaDir, 'project-copies.json')).mode & 0o077).toBe(0)
    expect(logged()).toBe('[athena] project results: 2 of 5 copied')

    // Once: what the user removed does not come back.
    const { rmSync } = await import('node:fs')

    rmSync(inResults('figures/age.png'))
    await world.look()
    expect(left()).toEqual(['.gitignore', 'out/counts.csv'])
  })

  test.each<[string, object]>([
    ['one that failed', { end: { at: new Date().toISOString(), exitCode: '1:0', state: 'FAILED' } }],
    ['one that still runs', { end: null, state: 'running' }],
    ['one of no plan', { slice: null }],
    ['one of a chat', { project: null }]
  ])('%s copies nothing', async (_, over) => {
    await start()
    world.write(path.join(world.lab, 'a.csv'), 'a')
    world.run(['a.csv'], over)
    await world.look()
    expect(left()).toEqual([])
  })

  test('50 MB each: at the edge it comes, over it is only listed, and Copy here brings it', async () => {
    await start()
    sized(path.join(world.lab, 'edge.bin'), RESULT_MAX_BYTES)
    sized(path.join(world.lab, 'over.bin'), RESULT_MAX_BYTES + 1)
    sized(path.join(world.lab, 'sixty.bin'), 60 * MB)
    world.run(['edge.bin', 'over.bin', 'sixty.bin'])
    await world.look()
    expect(waits()).toEqual({ 'edge.bin': null, 'over.bin': 'too_large', 'sixty.bin': 'too_large' })
    expect(left()).toEqual(['.gitignore', 'edge.bin'])
    expect(await copy('sixty.bin')).toMatchObject({ status: 'copied' })
    expect(waits()['sixty.bin']).toBeNull()
  })

  test('200 MB together: the one that would pass it is left, a smaller one after it still comes', async () => {
    await start()

    for (const name of ['a', 'b', 'c']) {
      sized(path.join(world.lab, name), 50 * MB)
    }

    sized(path.join(world.lab, 'd'), 49 * MB)
    sized(path.join(world.lab, 'e'), MB + 1)
    sized(path.join(world.lab, 'f'), MB)
    world.run(['a', 'b', 'c', 'd', 'e', 'f'])
    await world.look()
    expect(waits()).toEqual({ a: null, b: null, c: null, d: null, e: 'run_too_large', f: null })
    expect(left().reduce((sum, file) => sum + (file === '.gitignore' ? 0 : lstatSync(inResults(file)).size), 0)).toBe(
      RUN_RESULTS_MAX_BYTES
    )
  })

  test('go by the rule as it is for each file, also when it changes while they are copied', async () => {
    await start()
    world.write(path.join(world.lab, 'a.csv'), 'a')
    sized(path.join(world.lab, 'b.bin'), 11 * MB)
    sized(path.join(world.lab, 'c.bin'), 10 * MB)
    world.run(['a.csv', 'b.bin', 'c.bin'])
    // The first file is slow; meanwhile the user sets a smaller size.
    world.program('head', `[ "$2" = 1 ] && touch '${world.h.home}/copying' && sleep 2; exec /usr/bin/head "$@"`)

    const looking = world.look()

    await expect.poll(() => existsSync(path.join(world.h.home, 'copying')), { timeout: 20_000 }).toBe(true)
    expect(await world.ask<ResultsView>('resultsRule', { rule: { maxMb: 10 } })).toMatchObject({ rule: { copy: true, maxMb: 10 } })
    await looking
    expect(waits()).toEqual({ 'a.csv': null, 'b.bin': 'too_large', 'c.bin': null })

    await world.ask('resultsRule', { rule: { copy: false } })
    world.write(path.join(world.lab, 'd.csv'), 'd')
    world.run(['d.csv'])
    await world.look()
    expect(waits()['d.csv']).toBe('off')
    expect(existsSync(inResults('d.csv'))).toBe(false)
    expect(await world.ask('resultsRule', { rule: { maxMb: 500 } })).toEqual({ status: 'bad_request' })
  })

  test('wait in a folder that is synced until the user says yes, and then come', async () => {
    await start({ main: 'OneDrive/Cohort' })
    world.write(path.join(world.lab, 'a.csv'), 'a')
    world.run(['a.csv'])
    await world.look()
    expect(waits()).toEqual({ 'a.csv': 'synced' })
    expect(left()).toEqual([])
    expect(await world.ask('results')).toMatchObject({ rule: { copy: true, maxMb: 50, synced: false }, sync: 'OneDrive' })
    await world.ask('resultsRule', { rule: { synced: true } })
    await expect.poll(() => left(), { timeout: 20_000 }).toEqual(['.gitignore', 'a.csv'])
    await world.look()
    expect(waits()).toEqual({ 'a.csv': null })
  })

  test('one that is in no folder of the project is written down once, and not looked for again', async () => {
    await start()
    world.run(['/elsewhere/x.png'])
    await world.look()
    expect(world.record().runs).toMatchObject([{ files: [{ path: '/elsewhere/x.png', wait: 'no_place' }] }])
    expect(world.told()).toHaveLength(1)
    await world.look()
    await world.look()
    expect(world.told()).toHaveLength(1)
  })

  test('never replace a file of the user’s', async () => {
    await start()
    world.write(path.join(world.lab, 'a.csv'), 'theirs')
    world.write(inResults('a.csv'), 'mine')
    world.run(['a.csv'])
    await world.look()
    expect(readFileSync(inResults('a.csv'), 'utf8')).toBe('mine')
    expect(waits()).toEqual({ 'a.csv': 'exists' })
    expect(left()).toEqual(['.gitignore', 'a.csv'])
  })

  test('wait while Athena’s access is paused, and come again after a connection that was lost', async () => {
    await start()
    world.write(path.join(world.lab, 'a.bin'), Buffer.alloc(2 * MB, 1))
    world.run(['a.bin'])
    world.pause(true)
    await world.look()
    expect(left()).toEqual([])
    world.pause(false)
    world.program('head', 'if [ "$1" = -c ] && [ "$2" -gt 1000000 ]; then /usr/bin/head -c 1000000; sleep 20; else exec /usr/bin/head "$@"; fi')

    const looking = world.look()

    await expect.poll(() => left().length, { timeout: 20_000 }).toBeGreaterThan(1)
    world.h.node.drop()
    await looking
    expect(waits()).toEqual({ 'a.bin': 'connection_lost' })
    expect(left()).toEqual(['.gitignore'])
    world.program('head', 'exec /usr/bin/head "$@"')
    await world.look()
    expect(waits()).toEqual({ 'a.bin': null })
    expect(statSync(inResults('a.bin')).size).toBe(2 * MB)
  })

  test('a record that cannot be read copies nothing, and is kept beside the new one', async () => {
    await start()

    const file = path.join(world.h.athenaDir, 'project-copies.json')

    writeFileSync(file, '{ half')
    world.write(path.join(world.lab, 'a.csv'), 'a')
    world.run(['a.csv'])
    await world.look()
    expect(left()).toEqual([])
    expect(await world.ask('resultsRule', { rule: { copy: true } })).toMatchObject({ rule: { copy: true } })
    expect(readFileSync(`${file}.broken`, 'utf8')).toBe('{ half')
  })
})

describe('names and folders', () => {
  test('a second file gets a number before its end', async () => {
    const taken = ['/x/a.png', '/x/a 2.png']

    expect(await freeName('/x/a.png', file => taken.includes(file))).toBe('/x/a 3.png')
    expect(await freeName('/x/reads.fastq.gz', () => false)).toBe('/x/reads 2.fastq.gz')
    expect(await freeName('/x/Makefile', () => false)).toBe('/x/Makefile 2')
    expect(await freeName('/x/a', () => true)).toBeNull()
  })

  test('a path from the list is one that stays in its folder', () => {
    expect(['a', 'a/b c.csv', 'größe.csv', 'a..b'].map(isRelative)).toEqual([true, true, true, true])
    expect(['', '/a', 'a//b', 'a/', '..', 'a/../b', './a', 'a\0', 'caf\\xE9', 3].map(isRelative)).toEqual(Array(10).fill(false))
  })

  test.each([
    ['darwin', 'Library/CloudStorage/OneDrive-Lab/x', 'OneDrive'],
    ['darwin', 'Library/CloudStorage/GoogleDrive-me/x', 'Google Drive'],
    ['darwin', 'Library/CloudStorage/ShareFile-me/x', 'ShareFile'],
    ['darwin', 'Library/Mobile Documents/com~apple~CloudDocs/x', 'iCloud Drive'],
    ['darwin', 'Dropbox (Lab)/x', 'Dropbox'],
    ['linux', 'OneDrive/x', 'OneDrive'],
    ['darwin', 'Documents/onedrive-notes/x', 'OneDrive'],
    ['darwin', 'Documents/Athena/x', null],
    ['darwin', 'Boxes/x', null]
  ] as const)('%s: %s is synced by %s', (platform, folder, service) => {
    expect(syncedBy(path.join('/home/someone', folder), { env: {}, homeDir: '/home/someone', platform })).toBe(service)
  })

  test('iCloud that keeps the Documents folder, and OneDrive on Windows that has another name', async () => {
    await start()

    const cloud = path.join(world.here, 'Library/Mobile Documents/com~apple~CloudDocs')
    const mac = { env: {}, homeDir: world.here, platform: 'darwin' as const }

    expect(syncedBy(world.main, mac)).toBeNull()
    world.write(path.join(cloud, 'x'), '')
    symlinkSync(path.join(world.here, 'Documents'), path.join(cloud, 'Documents'))
    expect(syncedBy(world.main, mac)).toBe('iCloud Drive')
    expect(syncedBy(world.main, { env: { OneDriveCommercial: path.join(world.here, 'Documents') }, homeDir: world.here, platform: 'win32' })).toBe(
      'OneDrive'
    )
    expect(placeForCopy(path.join(world.here, 'gone'), 'a.csv', 'darwin')).toEqual({ why: 'no_folder' })
  })
})
