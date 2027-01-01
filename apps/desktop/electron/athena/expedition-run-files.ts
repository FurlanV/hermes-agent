// Athena's Project section (F39 slice 18): the files of a job on Expedition that main reads: its script, before the user
// is asked, and what a slice of a plan said it would make, once the job ended.
//
// - They are named from the workbench project's own folder, where a job runs. A name that leaves it, or is in `.athena`,
//   is none.
// - Nothing is kept on this computer. A small text or picture is shown to the user when they open the result, with the
//   key taken out; it goes to no model.
// - The workbench does not say when a file was written. So main looks at the named files before the job is created too
//   (`fingerprints`): one whose content is the same after it counts as from before.

import { createHash } from 'node:crypto'

import type { Expedition } from './expedition'
import { type ExpeditionCallFailure, expeditionOpDownload } from './expedition-call'
import { expeditionFilePath, expeditionWhatIsAt, insideAthenaFolder } from './expedition-files'
import { wholeText } from './hpc-files'
import { COUNTED_BYTES, isResultName, MAX_NAMES, PICTURE_BYTES, pictureOf, TEXT_BYTES } from './project-results'
import type { ProjectResultFile, ProjectRunFile } from './project-slice-types'
import { SCRIPT_MAX_BYTES } from './project-slices'

type Files = Pick<Expedition, 'call' | 'download' | 'scrubber'>

/** A workbench's file, whole. `missing`: nothing is there. `unread`: no text, too long, or not Athena's to read. */
export type ExpeditionScript = 'missing' | 'unread' | { failure: ExpeditionCallFailure } | { sha256: string; text: string }

const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** The place in the project a file name means; null for one main does not read. */
function placeOf(name: string): null | string {
  const checked = expeditionFilePath(name.replace(/^\/home\/cdsw\//, ''))

  return 'path' in checked && checked.path !== '' && !insideAthenaFolder(checked.path) ? checked.path : null
}

/** A job's script as it is there now. */
export async function readExpeditionScript(expedition: Files, projectId: string, file: string): Promise<ExpeditionScript> {
  const path = placeOf(file)

  if (path === null) {
    return 'unread'
  }

  const answer = await expeditionOpDownload(expedition, 'downloadFile', {
    limits: { maxBytes: SCRIPT_MAX_BYTES },
    params: { path, project_id: projectId }
  })

  if ('failure' in answer) {
    return answer.failure === 'not_found' ? 'missing' : answer
  }

  const said = answer.truncated || answer.bytes.includes(0) ? null : wholeText(answer.bytes, false, false)

  return said ? { sha256: hashOf(answer.bytes), text: expedition.scrubber().text(said.text) } : 'unread'
}

/** The SHA-256 of a script, also of one that is no text; null for one that is not read whole. */
export async function expeditionScriptHash(
  expedition: Files,
  projectId: string,
  file: string
): Promise<'missing' | { failure: ExpeditionCallFailure } | { sha256: null | string }> {
  const path = placeOf(file)

  if (path === null) {
    return { sha256: null }
  }

  const answer = await expeditionOpDownload(expedition, 'downloadFile', {
    limits: { maxBytes: COUNTED_BYTES },
    params: { path, project_id: projectId }
  })

  return !('failure' in answer)
    ? { sha256: answer.truncated ? null : hashOf(answer.bytes) }
    : answer.failure === 'not_found'
      ? 'missing'
      : answer
}

interface Looked {
  /** Of its content; null for a file too long to be read. */
  hash: null | string
  lines: null | number
  path: string
  size: number
}

/** One named file; null when it is not there. */
async function look(expedition: Files, projectId: string, name: string): Promise<{ failure: ExpeditionCallFailure } | Looked | null> {
  const path = isResultName(name) ? placeOf(name) : null

  if (path === null) {
    return null
  }

  const at = await expeditionWhatIsAt(expedition, path, projectId)

  if (at === null) {
    return null
  }

  if ('failure' in at) {
    return at
  }

  if (at.kind !== 'file') {
    return null
  }

  if (at.size !== null && at.size > COUNTED_BYTES) {
    return { hash: null, lines: null, path, size: at.size }
  }

  const answer = await expeditionOpDownload(expedition, 'downloadFile', {
    limits: { maxBytes: COUNTED_BYTES },
    params: { path, project_id: projectId }
  })

  if ('failure' in answer) {
    return answer.failure === 'not_found' ? null : answer
  }

  const { bytes, truncated } = answer
  const ends = bytes.length === 0 || bytes.at(-1) === 0x0a

  return {
    hash: truncated ? null : hashOf(bytes),
    lines: truncated || bytes.includes(0) ? null : bytes.reduce((count, byte) => count + (byte === 0x0a ? 1 : 0), ends ? 0 : 1),
    path,
    size: at.size ?? bytes.length
  }
}

const markOf = ({ hash, size }: Looked): string => hash ?? `${size} bytes`

/** What the named files are now, for `findExpeditionResults` to compare with; those not there are left out. */
export async function fingerprints(
  expedition: Files,
  projectId: string,
  names: readonly string[]
): Promise<{ failure: ExpeditionCallFailure } | { files: Record<string, string> }> {
  const files: Record<string, string> = {}

  for (const name of names.slice(0, MAX_NAMES)) {
    const file = await look(expedition, projectId, name)

    if (file === null) {
      continue
    }

    if ('failure' in file) {
      return file
    }

    files[name] = markOf(file)
  }

  return { files }
}

/** What became of the named files, in their order; null when the workbench did not say. */
export async function findExpeditionResults(
  expedition: Files,
  projectId: string,
  names: readonly string[],
  before: Readonly<Record<string, string>>
): Promise<null | ProjectRunFile[]> {
  const files: ProjectRunFile[] = []

  for (const [at, name] of names.entries()) {
    const file = at < MAX_NAMES ? await look(expedition, projectId, name) : null

    if (file === null) {
      files.push({ lines: null, name, old: false, path: null, size: null })
    } else if (!('failure' in file)) {
      const { lines, path, size } = file

      files.push({ lines, name, old: before[name] === markOf(file), path, size })
    } else if (file.failure === 'not_permitted') {
      files.push({ lines: null, name, old: false, path: null, size: null })
    } else {
      return null
    }
  }

  return files
}

/** One of the found files, small enough to be shown. */
export async function readExpeditionResult(expedition: Files, projectId: string, file: string): Promise<ProjectResultFile> {
  const path = placeOf(file)

  if (path === null) {
    return { status: 'not_shown' }
  }

  const picture = pictureOf(path)
  const most = picture ? PICTURE_BYTES : TEXT_BYTES

  const answer = await expeditionOpDownload(expedition, 'downloadFile', {
    limits: { maxBytes: most },
    params: { path, project_id: projectId }
  })

  if ('failure' in answer) {
    return answer.failure === 'not_found' ? { status: 'missing' } : { failure: answer.failure, status: 'expedition' }
  }

  if (answer.truncated) {
    return { status: 'not_shown' }
  }

  if (picture) {
    return { picture: `data:${picture};base64,${answer.bytes.toString('base64')}`, status: 'ok' }
  }

  const whole = answer.bytes.includes(0) ? null : wholeText(answer.bytes, false, false)

  return whole ? { status: 'ok', text: expedition.scrubber().text(whole.text) } : { status: 'not_shown' }
}
