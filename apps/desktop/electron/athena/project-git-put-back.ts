// Athena's Project section (F39 slice 13): what a Pull does with the files when git stopped in the middle of writing them
// (project-git.ts): the new ones are removed and those of before are put back.
//
// **Only what git wrote is touched.** The user may have saved a file meanwhile, and a commit chooses the names. So:
//
// - A file is removed or written over only when its content is the new version's, whole or cut short. Any other is left
//   as it is, and is named.
// - No link is followed: a file with a link, or a file, in place of one of its folders is not looked at (`blocked`). The
//   host looks once more right before it removes one.
// - What was there before git wrote is never removed.
//
// At the end git is asked what differs from the version the branch is on. That, and what could not be removed, is the answer.

import { createHash } from 'node:crypto'

import type { GitHost, GitRun } from './project-git'

/** What is at a path of the copy. `blocked`: one of its folders is a link or a file, or the path leads out of the copy. */
export type AtPath = 'blocked' | 'file' | 'folder' | 'nothing' | 'other' | { link: string }

/** One file of a commit. */
export interface CommitFile {
  id: string
  mode: string
  size: number
}

export interface Change {
  /** Files that are new. */
  added: Map<string, CommitFile>
  /** Files that were there: `next` is null for one the new commit does not have. */
  before: Map<string, { next: CommitFile | null; old: CommitFile }>
  /** What is written. */
  bytes: number
}

/** What was where git will write, seen before it does. */
export type Seen = ReadonlyMap<string, AtPath>

/** Git reads the names it is given as text: one that is none cannot be given to it, nor one with a line break to the host. */
const isPlain = (name: string): boolean => !/[\n\ufffd]/.test(name)

/** The folders a file is in, the deepest first. */
const foldersOf = (file: string): string[] => {
  const parts = file.split('/').slice(0, -1)

  return parts.map((_, at) => parts.slice(0, parts.length - at).join('/'))
}

async function look(host: GitHost, files: Iterable<string>): Promise<null | Seen> {
  const names = [...new Set(files)].filter(isPlain)
  const seen = names.length > 0 ? await host.look(names) : []

  return seen && new Map(names.map((name, at) => [name, seen[at] ?? 'other']))
}

/** Look at every new file and its folders before git writes. Null: the host did not answer. */
export const seenBefore = (host: GitHost, change: Change): Promise<null | Seen> =>
  look(host, [...change.added.keys()].flatMap(file => [file, ...foldersOf(file)]))

/** Lists of names short enough for one command line. */
function* parts(names: Iterable<string>): Generator<string[]> {
  let part: string[] = []
  let length = 0

  for (const name of names) {
    if (length + name.length > 8000 && part.length > 0) {
      yield part
      part = []
      length = 0
    }

    part.push(name)
    length += name.length + 1
  }

  if (part.length > 0) {
    yield part
  }
}

/** The id git gives the target of a link. */
const linkId = (target: string, like: string): string => {
  const bytes = Buffer.from(target)

  return createHash(like.length === 64 ? 'sha256' : 'sha1')
    .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
    .digest('hex')
}

type Run = (args: readonly string[]) => Promise<GitRun>

/** The id of each file's content, as git would keep it; none for one that git could not read. */
async function idsOf(run: Run, seen: Seen, like: string): Promise<Map<string, string>> {
  const ids = new Map<string, string>()

  for (const [name, at] of seen) {
    if (typeof at === 'object') {
      ids.set(name, linkId(at.link, like))
    }
  }

  for (const part of parts([...seen].filter(([, at]) => at === 'file').map(([name]) => name))) {
    const said = await run(['hash-object', '--', ...part])
    const lines = said.stdout.trim().split('\n')

    if (said.code === 0 && lines.length === part.length) {
      part.forEach((name, at) => ids.set(name, lines[at]!))
    }
  }

  return ids
}

/** The new files git may have written: nothing was there, or a folder whose files the new commit does not have. */
const newOnes = (change: Change, before: Seen): string[] =>
  [...change.added.keys()].filter(name => ['blocked', 'folder', 'nothing'].includes(before.get(name) as string))

/** Remove the new files git wrote, and the folders it made. Answers whether it could look. */
async function removeNew(host: GitHost, run: Run, change: Change, before: Seen): Promise<boolean> {
  const mine = newOnes(change, before)
  const seen = await look(host, mine)

  if (!seen) {
    return false
  }

  const like = [...change.added.values()][0]?.id ?? ''
  const ids = await idsOf(run, seen, like)
  const written: string[] = []

  for (const [name, at] of seen) {
    const { id } = change.added.get(name)!

    if (ids.get(name) === id || (at === 'file' && (await host.begins(name, id)))) {
      written.push(name)
    }
  }

  await host.remove(written)
  await host.removeEmpty(
    [...new Set(mine.flatMap(foldersOf))]
      .filter(folder => before.get(folder) !== undefined && before.get(folder) !== 'folder')
      .sort((a, b) => b.length - a.length)
  )

  return true
}

/** The new files that are there all the same. */
async function stillThere(host: GitHost, change: Change, before: Seen): Promise<null | string[]> {
  const after = await look(host, newOnes(change, before))

  return after && [
    ...[...after].filter(([name, at]) => !['blocked', 'nothing', before.get(name)].includes(at)).map(([name]) => name),
    ...[...change.added.keys()].filter(name => !isPlain(name))
  ]
}

/** Which of the files of before git took away or wrote over: these come back. */
async function takenAway(host: GitHost, run: Run, change: Change): Promise<null | string[]> {
  const seen = await look(host, change.before.keys())

  if (!seen) {
    return null
  }

  const ids = await idsOf(run, seen, [...change.before.values()][0]?.old.id ?? '')
  const back: string[] = []

  for (const [name, at] of seen) {
    const next = change.before.get(name)!.next

    if (
      at === 'nothing' ||
      (next && (ids.get(name) === next.id || (at === 'file' && (await host.begins(name, next.id)))))
    ) {
      back.push(name)
    }
  }

  return back
}

/**
 * Put the files back as they were. `before`: what was where git wrote (`seenBefore`); `changed`: asks git which files differ
 * from the version the branch is on. Answers the files that are not as they were; null when that cannot be told.
 */
export async function putBack(
  host: GitHost,
  run: Run,
  change: Change,
  before: Seen,
  changed: () => Promise<string[]>
): Promise<null | string[]> {
  const back = (await removeNew(host, run, change, before)) && (await takenAway(host, run, change))

  if (!back) {
    return null
  }

  for (const part of parts(back)) {
    await run(['checkout-index', '-f', '-q', '--', ...part])
  }

  const left = await stillThere(host, change, before)

  try {
    return left && [...new Set([...(await changed()), ...left])]
  } catch {
    return null
  }
}
