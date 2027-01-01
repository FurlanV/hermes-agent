// Athena's Project section (F39 slice 11): the files a slice of a plan said it would make, found on the HPC once its job
// ended. The plugin (athena_projects) reads what main found in the record of the runs, and the user sees it beside the
// slice's test.
//
// - Only the files the slice names are looked for, by their exact names, in the folder the job ran in and in the project's
//   folders. Of two with one name the newest is taken. A name with `..` in it is none, and a file that leads out of these folders, or into one of
//   `hpc.denied_paths`, is not there.
// - A small text or picture is shown when the user opens the result. It is read then, and no copy of it is kept here.

import type { Client } from 'ssh2'

import { deniedFolderOf, insideFolder } from './hpc-cluster-types'
import { hpcResolve, wholeText } from './hpc-files'
import { type HpcFilesAnswer, hpcFilesStep, lineValue, pathValue } from './hpc-files-node'
import type { ProjectResultFile, ProjectRunFile } from './project-slice-types'

/** The largest text and the largest picture that are shown. */
export const TEXT_BYTES = 64 * 1024
export const PICTURE_BYTES = 2 * 1024 * 1024

/** The largest file whose lines are counted. */
export const COUNTED_BYTES = 10 * 1024 * 1024

/** The most files of a slice that are looked for, and folders they are looked for in. */
export const MAX_NAMES = 12
const MAX_FOLDERS = 16

/** A file that is this much older than the Submit was there before: the two clocks are not one. */
const CLOCKS_MS = 120_000

const PICTURES: Readonly<Record<string, string>> = { jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png' }

/** The kind of a file that is shown as a picture; undefined for any other. */
export const pictureOf = (file: string): string | undefined => PICTURES[/\.([A-Za-z]+)$/.exec(file)?.[1]?.toLowerCase() ?? '']

export interface ResultPlaces {
  denied: readonly string[]
  /** The folder the job ran in first, then the project's on the HPC. */
  folders: readonly string[]
  timeoutMs: number
}

export const isResultName = (name: string): boolean =>
  name !== '' && name.length <= 1024 && !name.split('/').some(part => part === '..' || part === '.')

const number = (value: string | undefined): null | number => (value && /^\d+$/.test(value) ? Number(value) : null)

/** What a line of the step says of a file: which of the asked ones it is, where, its size, its time and its lines. */
function lineOf(line: string): null | { at: number; lines: null | number; path: string; size: number; time: number } {
  const [word, at, file, size, time, lines] = line.split(':')
  const found = word === 'found' ? pathValue(file ?? '') : null
  const [index, bytes, seconds] = [at, size, time].map(number)

  return found && index != null && bytes != null
    ? { at: index, lines: number(lines), path: found, size: bytes, time: seconds ?? 0 }
    : null
}

/** What became of the named files, in their order; null when the cluster did not say. */
export async function findResults(
  client: Client,
  names: readonly string[],
  since: string,
  { denied, folders, timeoutMs }: ResultPlaces
): Promise<null | ProjectRunFile[]> {
  const wanted = names.filter(isResultName).slice(0, MAX_NAMES)
  const places = [...new Set(folders)].slice(0, MAX_FOLDERS)

  if (wanted.length === 0 || places.length === 0) {
    return names.map(name => ({ lines: null, name, old: false, path: null, size: null }))
  }

  const resolved = await hpcResolve(client, 'follow', places[0]!, { workingDirectory: '/', write: places }, timeoutMs, denied)

  if ('failure' in resolved) {
    return null
  }

  const asked = wanted.flatMap(name => (name.startsWith('/') ? [name] : places.map(folder => `${folder}/${name}`)).map(file => ({ file, name })))
  const answer = await hpcFilesStep(client, 'found', [String(COUNTED_BYTES), ...asked.map(({ file }) => file)], { timeoutMs })

  if ('failure' in answer || !answer.lines.includes('done')) {
    return null
  }

  const found = answer.lines
    .map(lineOf)
    .filter(line => line !== null)
    .filter(({ path }) => resolved.write.some(folder => insideFolder(path, folder)) && !deniedFolderOf(path, resolved.denied))

  return names.map(name => {
    // An old one can lie in the job's folder, and the new one in another of the project's.
    const file = found.filter(({ at }) => asked[at]?.name === name).reduce<(typeof found)[number] | undefined>(
      (newest, one) => (newest && newest.time >= one.time ? newest : one),
      undefined
    )

    return {
      lines: file?.lines ?? null,
      name,
      old: file !== undefined && file.time * 1000 < Date.parse(since) - CLOCKS_MS,
      path: file?.path ?? null,
      size: file?.size ?? null
    }
  })
}

const has = (answer: HpcFilesAnswer, ...words: string[]) => words.some(word => answer.lines.includes(word))

/** One of the found files, small enough to be shown. `clean`: what a text goes through before it leaves main. */
export async function readResult(
  client: Client,
  file: string,
  { denied, folders, timeoutMs }: ResultPlaces,
  clean: (text: string) => string
): Promise<ProjectResultFile> {
  const resolved = await hpcResolve(client, 'follow', file, { workingDirectory: '/', write: [...folders] }, timeoutMs, denied)

  if ('failure' in resolved) {
    return { status: 'failed' }
  }

  if (resolved.kind === 'missing') {
    return { status: 'missing' }
  }

  if (
    resolved.path === null ||
    resolved.kind !== 'file' ||
    !resolved.write.some(folder => insideFolder(resolved.path!, folder)) ||
    deniedFolderOf(resolved.path, resolved.denied)
  ) {
    return { status: 'not_shown' }
  }

  const picture = pictureOf(resolved.path)
  const most = picture ? PICTURE_BYTES : TEXT_BYTES

  const answer = await hpcFilesStep(client, 'read', [resolved.path, file, '0', String(most + 1)], {
    maxBytes: 2 * most + 4096,
    timeoutMs
  })

  if ('failure' in answer || has(answer, 'changed')) {
    return { status: 'failed' }
  }

  if (!answer.payload || Number(lineValue(answer, 'size')) > most) {
    return { status: has(answer, 'missing') ? 'missing' : 'not_shown' }
  }

  if (picture) {
    return { picture: `data:${picture};base64,${answer.payload.toString('base64')}`, status: 'ok' }
  }

  const whole = answer.payload.includes(0) ? null : wholeText(answer.payload, false, false)

  return whole ? { status: 'ok', text: clean(whole.text) } : { status: 'not_shown' }
}
