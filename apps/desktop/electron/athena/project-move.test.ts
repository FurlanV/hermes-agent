// F39 slice 13: moving a folder of a project out of the scratch space of a login node that runs real commands: a rename on
// one file system; between two, a program there that copies, compares and only then puts the original in the trash; and
// each way it stops leaves the original where it was and no half copy.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import type { MoveResult, MovesResult, ProjectMove } from './project-bring-types'
import { type BringWorld, bringWorld } from './project-bring.test-helper'

const posix = process.platform !== 'win32'

let world: BringWorld

afterEach(() => world.close())

const move = (file: string, over: object = {}) =>
  world.ask<MoveResult>('move', { from: { location: 'l_scratch', path: file }, to: 'l_lab', ...over })

const moves = async (): Promise<ProjectMove[]> => {
  const answer = await world.ask<MovesResult>('moves')

  if (answer.status !== 'ok') {
    throw new Error(answer.status)
  }

  return answer.moves
}

const over = async (): Promise<ProjectMove> => {
  await expect.poll(async () => (await moves())[0]?.state, { interval: 200, timeout: 30_000 }).not.toBe('moving')

  return (await moves())[0]!
}

/** The scratch space is a file system of its own, as `stat` tells it. */
function apart() {
  world.program(
    'stat',
    `[ "$2" = %d ] || exec /usr/bin/stat "$@"; for last; do :; done; case $last in ${world.scratch}*) echo 99 ;; / | ${world.lab}*) echo 1 ;; *) exec /usr/bin/stat "$@" ;; esac`
  )
}

const trash = () => path.join(world.scratch, '.athena', 'trash')

const reads = () => {
  world.write(path.join(world.scratch, 'reads/a b.fastq'), 'x'.repeat(5000))
  world.write(path.join(world.scratch, 'reads/sub/größe.txt'), 'y')
  mkdirSync(path.join(world.scratch, 'reads/empty'))
  symlinkSync('a b.fastq', path.join(world.scratch, 'reads/link'))
}

describe.skipIf(!posix)('a move on the HPC', { timeout: 60_000 }, () => {
  test('on one file system is a rename', async () => {
    world = await bringWorld()
    reads()

    const answer = await move('reads')

    expect(answer).toMatchObject({
      move: { from: path.join(world.scratch, 'reads'), original: null, problem: null, state: 'moved', to: path.join(world.lab, 'reads') },
      status: 'started'
    })
    expect(readFileSync(path.join(world.lab, 'reads/sub/größe.txt'), 'utf8')).toBe('y')
    expect(readdirSync(world.scratch)).toEqual([])
  })

  test('has its paths as the project names them, also through a link', async () => {
    world = await bringWorld({ linked: true })
    reads()

    const named = { from: path.join(path.dirname(world.scratch), '../fast/reads'), to: path.join(world.lab, 'reads') }

    expect(await move('reads')).toMatchObject({ move: { ...named, state: 'moved' }, status: 'started' })
    expect(await moves()).toMatchObject([named])
  })

  test('between two is copied there, compared, and the original goes to the trash', async () => {
    world = await bringWorld()
    apart()
    reads()

    const before = new Date('2026-03-01T10:00:00Z')

    utimesSync(path.join(world.scratch, 'reads/a b.fastq'), before, before)
    expect(await move('reads')).toMatchObject({ move: { state: 'moving' }, status: 'started' })
    expect(await over()).toMatchObject({ original: 'trash', problem: null, size: 5001, state: 'moved' })
    expect(readdirSync(world.lab)).toEqual(['reads'])
    expect(readdirSync(path.join(world.lab, 'reads')).sort()).toEqual(['a b.fastq', 'empty', 'link', 'sub'])
    expect(readFileSync(path.join(world.lab, 'reads/a b.fastq'), 'utf8')).toBe('x'.repeat(5000))
    expect(readdirSync(world.scratch)).toEqual(['.athena'])

    const [stamp] = readdirSync(trash())

    expect(readdirSync(path.join(trash(), stamp!)).sort()).toEqual(['.athena-origin', 'reads'])
    expect(readFileSync(path.join(trash(), stamp!, '.athena-origin'), 'utf8').trim()).toBe(path.join(world.scratch, 'reads'))
  })

  test('goes on when the connection is lost', async () => {
    world = await bringWorld()
    apart()
    reads()
    world.program('cp', 'sleep 2; exec /bin/cp "$@"')
    expect(await move('reads')).toMatchObject({ status: 'started' })
    expect(await move('reads')).toMatchObject({ move: { state: 'moving' }, status: 'started' })
    world.h.node.drop()
    await new Promise(resolve => setTimeout(resolve, 3000))
    expect(existsSync(path.join(world.lab, 'reads/a b.fastq'))).toBe(true)
    await expect.poll(async () => (await world.ask<MovesResult>('moves')).status, { timeout: 20_000 }).toBe('ok')
    expect(await over()).toMatchObject({ original: 'trash', state: 'moved' })
  })

  test('of a file whose original cannot go to the trash leaves it, and says so', async () => {
    world = await bringWorld()
    apart()
    world.write(path.join(world.scratch, 'a.csv'), 'abc')
    world.write(path.join(world.h.clusterHome, 'elsewhere/x'), '')
    symlinkSync(path.join(world.h.clusterHome, 'elsewhere'), path.join(world.scratch, '.athena'))
    await move('a.csv')
    expect(await over()).toMatchObject({ original: 'kept', size: 3, state: 'moved' })
    expect(readFileSync(path.join(world.lab, 'a.csv'), 'utf8')).toBe('abc')
    expect(readFileSync(path.join(world.scratch, 'a.csv'), 'utf8')).toBe('abc')
  })

  test.each<[string, string, () => void]>([
    ['the disk fills', 'disk_full', () => world.program('cp', 'mkdir -p "$4"; echo half > "$4/half"; echo "cp: x: No space left on device" >&2; exit 1')],
    ['there is no room to begin with', 'disk_full', () => world.program('df', 'echo head; echo "x 1 1 0 1% /"')],
    ['the copy is not the same', 'different', () => world.program('cp', '/bin/cp "$@"; echo more >> "$4/a b.fastq"')],
    ['a file is written meanwhile', 'changed', () => world.program('cp', `/bin/cp "$@"; sleep 1; echo z > '${world.scratch}/reads/sub/größe.txt'`)],
    ['something takes its place meanwhile', 'exists', () => world.program('cp', `/bin/cp "$@"; mkdir '${world.lab}/reads'`)]
  ])('stops when %s: %s', async (_, why, make) => {
    world = await bringWorld()
    apart()
    reads()
    make()
    await move('reads')
    expect(await over()).toMatchObject({ original: null, problem: why, state: 'stopped' })
    expect(readdirSync(world.lab)).toEqual(why === 'exists' ? ['reads'] : [])
    expect(readdirSync(path.join(world.scratch, 'reads')).sort()).toEqual(['a b.fastq', 'empty', 'link', 'sub'])
    expect(readdirSync(world.scratch)).toEqual(['reads'])
  })

  test('compares a file whose name ends in “ total” too', async () => {
    world = await bringWorld()
    apart()
    world.write(path.join(world.scratch, 'reads/sum total'), 'x'.repeat(5000))
    world.write(path.join(world.scratch, 'reads/a.txt'), 'y')
    world.program('cp', `/bin/cp "$@"; for last; do :; done; printf z > "$last/sum total"`)
    await move('reads')
    expect(await over()).toMatchObject({ problem: 'different', size: 5001, state: 'stopped' })
    expect(readdirSync(world.lab)).toEqual([])
  })

  test('a folder that comes to be there in the last moment does not take it in', async () => {
    world = await bringWorld()
    reads()
    // An mv that knows no -T, and a job that makes the folder right before it.
    world.program(
      'mv',
      `case " $* " in *' -T '* | *' --version '*) exit 1 ;; esac
for last; do :; done; [ "$last" = '${world.lab}/reads' ] && mkdir "$last" 2>/dev/null; exec /bin/mv "$@"`
    )
    expect(await move('reads')).toEqual({ status: 'problem', why: 'exists' })
    expect(readdirSync(path.join(world.lab, 'reads'))).toEqual([])
    expect(readdirSync(path.join(world.scratch, 'reads')).sort()).toEqual(['a b.fastq', 'empty', 'link', 'sub'])
  })

  test('clears nothing where its folder is a link', async () => {
    world = await bringWorld()
    apart()
    reads()
    await move('reads')
    await over()

    const all = path.join(world.h.clusterHome, '.athena/moves')
    const [id] = readdirSync(all)
    const mine = path.join(world.h.clusterHome, 'mine')

    rmSync(path.join(all, id!), { recursive: true })
    world.write(path.join(mine, 'notes.txt'), 'x')
    symlinkSync(mine, path.join(all, id!))
    rmSync(path.join(world.lab, 'reads'), { recursive: true })
    reads()
    expect(await move('reads')).toEqual({ status: 'problem', why: 'failed' })
    expect(readdirSync(mine)).toEqual(['notes.txt'])
  })

  test('that was cut off is told, what it wrote is removed, and it can begin again', async () => {
    world = await bringWorld()
    apart()
    reads()
    await move('reads')
    await over()

    const [id] = readdirSync(path.join(world.h.clusterHome, '.athena/moves'))
    const state = path.join(world.h.clusterHome, '.athena/moves', id!)
    const long = new Date(Date.now() - 3600_000)

    rmSync(path.join(world.lab, 'reads'), { recursive: true })
    reads()
    writeFileSync(path.join(state, 'state'), 'moving\n')
    utimesSync(path.join(state, 'beat'), long, long)
    world.write(path.join(world.lab, `.athena-part-${id}`, 'half'), 'x')
    expect(await moves()).toMatchObject([{ problem: 'cut_off', state: 'stopped' }])
    expect(readdirSync(world.lab)).toEqual([])
    await move('reads')
    expect(await over()).toMatchObject({ state: 'moved' })
  })

  test('is refused for what is not the user’s to move, and never takes the place of something', async () => {
    world = await bringWorld({ denied: ['SCRATCH/reads/sub', 'LAB/closed'] })
    reads()
    world.write(path.join(world.scratch, 'key.pem'), 'x')
    world.write(path.join(world.scratch, 'a.csv'), 'x')
    world.write(path.join(world.lab, 'a.csv'), 'mine')
    world.write(path.join(world.h.clusterHome, 'other/x'), 'x')
    symlinkSync(path.join(world.h.clusterHome, 'other'), path.join(world.scratch, 'out'))
    world.write(path.join(world.scratch, '.athena/trash/1/x'), 'x')

    // A denied folder is in it.
    expect(await move('reads')).toEqual({ status: 'problem', why: 'refused' })
    expect(await move('reads/sub')).toEqual({ status: 'problem', why: 'refused' })
    expect(await move('key.pem')).toEqual({ status: 'problem', why: 'refused' })
    expect(await move('out')).toEqual({ status: 'problem', why: 'refused' })
    expect(await move('out/x')).toEqual({ status: 'problem', why: 'refused' })
    expect(await move('.athena/trash')).toEqual({ status: 'problem', why: 'refused' })
    expect(await move('gone')).toEqual({ status: 'problem', why: 'missing' })
    expect(await move('a.csv')).toEqual({ status: 'problem', why: 'exists' })
    expect(readFileSync(path.join(world.lab, 'a.csv'), 'utf8')).toBe('mine')

    for (const ask of [{ to: 'l_scratch' }, { to: 'l_home' }, { to: 'l_other' }, { from: { location: 'l_home', path: 'a' } }, { from: { location: 'l_scratch', path: '../x' } }]) {
      expect(await move('a.csv', ask)).toEqual({ status: 'bad_request' })
    }

    expect(await moves()).toEqual([])
    expect(realpathSync(path.join(world.scratch, 'reads'))).toBe(path.join(world.scratch, 'reads'))
  })

  test('tells the project only of its own', async () => {
    world = await bringWorld()
    reads()
    await move('reads')

    const [id] = readdirSync(path.join(world.h.clusterHome, '.athena/moves'))

    writeFileSync(path.join(world.h.clusterHome, '.athena/moves', id!, 'to'), '/somewhere/else')
    expect(await moves()).toEqual([])
  })
})
