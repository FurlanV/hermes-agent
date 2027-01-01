// Athena's Project section (F39 slice 10): the files of a project on Expedition, for a plan.
//
// One call of the workbench for each file, one after the other, with 20 s for a request. The workbench gives no time of
// a change and no part but the first: so the first 256 KB of a file are read, and it is known again by the SHA-256 of
// its content when that is all of it, or by its size and the SHA-256 of that part (`start`). A change further on in a
// large file that leaves its size as it is goes unseen; the plugin says so. The tables of Expedition are not files and
// are not read. No path and no text is logged.

import { createHash } from 'node:crypto'

import type { Expedition } from './expedition'
import { expeditionOpDownload } from './expedition-call'
import { wholeText } from './hpc-files'
import type { ProjectFilesTrouble } from './project-file-types'
import { EXPEDITION_TROUBLES } from './project-files'
import type { HpcReads } from './project-read-hpc'
import { kindOf, PROJECT_READ_BYTES, type ProjectPrint, type ProjectRead, saidOf } from './project-read-rules'

const LOOK_MS = 20_000

type Workbench = Pick<Expedition, 'download' | 'scrubber'>

/** What the workbench says of one file; a word for a trouble that ends the whole request. */
async function readOne(
  expedition: Workbench,
  project: string,
  file: string,
  timeoutMs: number
): Promise<{ trouble: ProjectFilesTrouble } | ProjectRead> {
  const answer = await expeditionOpDownload(expedition, 'downloadFile', {
    limits: { maxBytes: PROJECT_READ_BYTES, timeoutMs },
    params: { path: file, project_id: project }
  }).catch(() => ({ failure: 'workbench_error' as const }))

  if ('failure' in answer) {
    return answer.failure === 'not_found'
      ? { state: 'missing' }
      : answer.failure === 'workbench_error'
        ? { state: 'unreadable' }
        : { trouble: EXPEDITION_TROUBLES[answer.failure] }
  }

  const whole = !answer.truncated
  const hash = createHash('sha256').update(answer.bytes).digest('hex')
  const scrubber = expedition.scrubber()
  const clean = Buffer.concat([scrubber.push(answer.bytes), scrubber.end()])
  const size = whole ? answer.bytes.length : answer.size

  return {
    fingerprint: whole ? hash : `${size ?? ''}:${hash}`,
    method: whole ? 'sha256' : 'start',
    modified: null,
    size,
    state: 'seen',
    ...saidOf(file, kindOf(file), wholeText(clean, false, !whole)?.text ?? null, whole)
  }
}

/** One file, with what may be read of it. Never rejects. */
export async function expeditionRead(
  expedition: Workbench,
  project: string,
  file: string,
  timeoutMs = LOOK_MS
): Promise<HpcReads<ProjectRead>> {
  const read = await readOne(expedition, project, file, timeoutMs)

  return 'trouble' in read ? read : { files: [read] }
}

/** What each of these files is now, with nothing of what is in it. Never rejects. */
export async function expeditionPrints(
  expedition: Workbench,
  project: string,
  files: readonly string[]
): Promise<HpcReads<ProjectPrint>> {
  const ends = Date.now() + LOOK_MS
  const prints: ProjectPrint[] = []

  for (const file of files) {
    const left = ends - Date.now()
    const read = left <= 0 ? { state: 'late' as const } : await readOne(expedition, project, file, left)

    if ('trouble' in read) {
      return read
    }

    prints.push(
      read.state === 'seen'
        ? {
            fingerprint: read.fingerprint,
            method: read.method,
            modified: read.modified,
            size: read.size,
            state: read.state
          }
        : read
    )
  }

  return { files: prints }
}
