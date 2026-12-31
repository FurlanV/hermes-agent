// Athena's Project section (F39 slice 11): main's own record of what the user approved of a plan.
//
// The plugin's database says what a plan has now: the SHA-256 of each script and the most each slice may use. A terminal
// command of the agent's can write to it, so it is not enough to say "you approved this". The window tells main when the
// user approves, and project-slices.ts compares this record with the plan each time it reads one: only a slice where both
// agree is `confirmed`. That holds for every slice with a job, on the HPC and on Expedition, and at every level.
//
// - **The file** is `$HERMES_HOME/athena/project-approvals.json`, readable by the user only, written whole, flushed to disk
//   and renamed into place:
//
//     { "v": 1, "approved": [SliceApproved], "sig": 64 hex }
//
//   Only main writes it. It is signed with the key of main's note (project-note.ts), so a change by a program that runs as
//   the user is seen. Where the system has no secret store there is no key, so no approval is confirmed.
// - **Main reads it once**, and goes by what it holds from then on. A file that is gone, cannot be read or has another
//   signature confirms nothing. The next approval makes it anew.
// - **What is not confirmed is never an error**: a window shows the script and says so, and a Submit names the script it
//   showed (project-submit.ts).
// - **What is taken** (`approve`): a slice whose plan has what the window showed, in a version that waits for the approval.
//   In a version that was approved before, only one whose script main showed in this run of the app: so nothing that was
//   changed since counts as approved without having been seen.
//
// The scripts that may run without a dialog (project-small-jobs.ts) are another thing, for one job each, and not in here.

import { timingSafeEqual } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { SliceMost, SlicesApproveResult } from './project-slice-types'
import type { SliceWork } from './project-slices'
import { isRecord } from './project-submit'

/** In `$HERMES_HOME/athena`. */
export const APPROVALS_FILE = 'project-approvals.json'

const VERSION = 1

/** The most slices whose approval is kept: the newest. One that is left out is not confirmed. */
const MAX_APPROVED = 1000

/** The most scripts main remembers to have shown. */
const MAX_SHOWN = 500

/** The most slices of one plan that are taken from a window. */
const MAX_SLICES = 100

const ID = /^[A-Za-z0-9_.:-]{1,128}$/
const SHA256 = /^[0-9a-f]{64}$/
const COUNTS = ['cpus', 'gpus', 'memoryMb', 'minutes'] as const

/** What the user approved of a slice, with its plan. `sha256`: its script's; null when the plan has none to compare. */
export interface SliceApproved {
  most: SliceMost
  plan: string
  project: string
  sha256: null | string
  slice: string
}

const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)
const isHash = (value: unknown): value is null | string => value === null || (typeof value === 'string' && SHA256.test(value))

const isMost = (value: unknown): value is SliceMost =>
  isRecord(value) && COUNTS.every(name => Number.isSafeInteger(value[name]) && Number(value[name]) >= 0)

const mostOf = ({ cpus, gpus, memoryMb, minutes }: SliceMost): SliceMost => ({ cpus, gpus, memoryMb, minutes })

const approvedOf = (value: unknown): null | SliceApproved =>
  isRecord(value) && isMost(value.most) && isId(value.plan) && isId(value.project) && isId(value.slice) && isHash(value.sha256)
    ? { most: mostOf(value.most), plan: value.plan, project: value.project, sha256: value.sha256, slice: value.slice }
    : null

/** The first word keeps it apart from the other texts that are signed with this key. */
const signed = (approved: readonly SliceApproved[]): string =>
  JSON.stringify([
    'approvals',
    VERSION,
    approved.map(({ most, plan, project, sha256, slice }) => [plan, project, slice, sha256, ...COUNTS.map(name => most[name])])
  ])

const same = (a: string, b: string): boolean => {
  const [one, other] = [Buffer.from(a), Buffer.from(b)]

  return one.length === other.length && timingSafeEqual(one, other)
}

/** The slice, held to what the user approved of it. The smaller of the two worst cases counts. */
export function comparedWith(slice: SliceWork, approved: null | SliceApproved): SliceWork {
  if (!approved) {
    return { ...slice, confirmed: false }
  }

  const { planned, script } = slice
  const less = (name: keyof SliceMost) => Math.min(planned[name], approved.most[name])

  return {
    ...slice,
    confirmed: approved.sha256 === (script?.sha256 ?? null) && COUNTS.every(name => planned[name] === approved.most[name]),
    most: { cpus: less('cpus'), gpus: less('gpus'), memoryMb: less('memoryMb'), minutes: less('minutes') }
  }
}

/** What each file said when it was first asked, and what main wrote since. */
const held = new Map<string, readonly SliceApproved[]>()

/** The next question reads the file again, as after a start of the app (tests). */
export const forgetApprovals = (athenaDir: string): void => {
  held.delete(athenaDir)
}

export interface ProjectApprovalsOptions {
  athenaDir: string
  log?: (line: string) => void
  /** The signature of a text; null while there is no key, or it cannot be read (`ProjectNote.sign`). */
  sign: (text: string) => null | string
}

export class ProjectApprovals {
  /** The scripts main showed in a window in this run of the app, by their slice. */
  private readonly shown = new Map<string, string>()

  constructor(private readonly options: ProjectApprovalsOptions) {}

  /** What the user approved of this slice, in this version of its plan; null when main has not written that down. */
  of({ id, planId, project }: Pick<SliceWork, 'id' | 'planId' | 'project'>): null | SliceApproved {
    const known = this.known()

    return known === 'later' ? null : (known.find(one => one.slice === id && one.plan === planId && one.project === project) ?? null)
  }

  /** Main gave a window the text of a slice's script. */
  showed(slice: string, sha256: string): void {
    this.shown.delete(slice)
    this.shown.set(slice, sha256)

    if (this.shown.size > MAX_SHOWN) {
      this.shown.delete(this.shown.keys().next().value!)
    }
  }

  /** The user approves these slices, as the window shows them. `sliceOf`: what the plan has now. */
  approve(input: unknown, sliceOf: (id: string) => null | SliceWork): SlicesApproveResult {
    const { item, plan, project, slices } = isRecord(input) ? input : {}

    if (
      ![item, plan, project].every(isId) || Object.keys(input as object).length !== 4 || !Array.isArray(slices) ||
      slices.length > MAX_SLICES || !slices.every(one => isRecord(one) && isId(one.slice) && isHash(one.sha256) && isMost(one.most))
    ) {
      return { status: 'bad_request' }
    }

    const approved = (slices as { most: SliceMost; sha256: null | string; slice: string }[]).flatMap(({ most, sha256, slice: id }) => {
      const slice = this.read(id, sliceOf)

      return slice && slice.item === item && slice.project === project && slice.planId === plan &&
        (slice.script?.sha256 ?? null) === sha256 && COUNTS.every(name => slice.planned[name] === most[name]) &&
        (slice.plan === 'in_review' || (slice.plan === 'approved' && sha256 !== null && this.shown.get(id) === sha256))
        ? [{ most: mostOf(most), plan: slice.planId, project: slice.project, sha256, slice: id }]
        : []
    })

    return approved.length === 0 || this.keep(approved)
      ? { approved: approved.map(({ slice }) => slice), status: 'ok' }
      : { status: 'not_saved' }
  }

  private read(id: string, sliceOf: (id: string) => null | SliceWork): null | SliceWork {
    try {
      return sliceOf(id)
    } catch {
      return null
    }
  }

  /** Whether it is on disk; when it is not, all stays as it was. Never throws. */
  private keep(more: readonly SliceApproved[]): boolean {
    const known = this.known()

    // What is in the file is not known while the secret store is locked, and would be lost.
    if (known === 'later') {
      return false
    }

    const next = [...known.filter(old => !more.some(({ slice }) => slice === old.slice)), ...more].slice(-MAX_APPROVED)

    try {
      this.write(next)
      held.set(this.options.athenaDir, next)

      return true
    } catch (error) {
      this.options.log?.(`[athena] approvals: not written down: ${error instanceof Error ? error.message : String(error)}`)

      return false
    }
  }

  /** `later`: it is there and cannot be checked yet, with a locked secret store. Asked again then. */
  private known(): 'later' | readonly SliceApproved[] {
    const { athenaDir } = this.options
    const known = held.get(athenaDir) ?? this.load()

    if (known !== 'later') {
      held.set(athenaDir, known)
    }

    return known
  }

  private load(): 'later' | readonly SliceApproved[] {
    try {
      const data: unknown = JSON.parse(readFileSync(path.join(this.options.athenaDir, APPROVALS_FILE), 'utf8'))
      const all = isRecord(data) && data.v === VERSION && Array.isArray(data.approved) ? data.approved.map(approvedOf) : [null]

      if (all.includes(null)) {
        return []
      }

      const approved = all as SliceApproved[]
      const own = this.options.sign(signed(approved))
      const { sig } = data as Record<string, unknown>

      return own === null ? 'later' : typeof sig === 'string' && same(sig, own) ? approved : []
    } catch {
      return []
    }
  }

  private write(approved: readonly SliceApproved[]): void {
    const sig = this.options.sign(signed(approved))

    if (sig === null) {
      throw new Error('there is no key to sign it with')
    }

    const file = path.join(this.options.athenaDir, APPROVALS_FILE)
    const tmp = `${file}.${process.pid}.tmp`

    mkdirSync(this.options.athenaDir, { recursive: true })

    const handle = openSync(tmp, 'w', 0o600)

    try {
      writeFileSync(handle, `${JSON.stringify({ approved, sig, v: VERSION }, null, 2)}\n`)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }

    try {
      chmodSync(tmp, 0o600)
    } catch {
      // Windows has no mode bits; the file is in the user's own profile.
    }

    renameSync(tmp, file)
  }
}
