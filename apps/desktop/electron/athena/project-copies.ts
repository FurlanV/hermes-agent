// Athena's Project section (F39 slice 13): one file of a project copied between the HPC and this computer.
//
// - **Copy here**: the user asks for a file of the HPC. **Send**: they dropped a small file and said where it goes.
//   **Results**: once a run of an approved plan ended well, the results its slice names come by themselves (`after`).
// - **Nothing is replaced.** Where another file has the name, the user is asked, and keeping both gives the second a number.
//   The same file is told by its content. A copy is written under a hidden name beside its place, is held to the size the
//   login node said, and only then gets its name, while nothing has it (hpc-transfer.ts).
// - **Refused, whoever asks**: a file whose name says it holds a password or a key, a name Athena cannot spell, anything
//   outside the project's folder once links are followed, and the folders `hpc.denied_paths` names.
// - **Results** are off for a project whose folder a service syncs, until the user says yes: a result can hold patient
//   data. Each is at most the size of the rule, 50 MB at most, and a run's together 200 MB. The rule is read again before
//   each file. What did not come, and why, is kept, and the page shows it with **Copy here**.
// - **Where it came from** is written down before a copy has its name (project-origins.ts): some models may not have it.
// - **The record** is `$HERMES_HOME/athena/project-copies.json`, readable by the user only: the rules, and what was copied
//   after each run for 90 days. It has the names of files, so no log line here has one.

import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, createReadStream, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { Client } from 'ssh2'

import type { HpcCluster } from './hpc-cluster'
import { deniedFolderOf, insideFolder } from './hpc-cluster-types'
import { hpcResolve } from './hpc-files'
import { HPC_ATHENA_FOLDER, hpcFilesStep, hpcNodeScript, lineValue } from './hpc-files-node'
import { hpcDownload, type HpcTransferResult, hpcUpload } from './hpc-transfer'
import {
  COPY_MAX_BYTES,
  type CopyProblem,
  type CopyResult,
  type MeasureResult,
  RESULT_LIMITS_MB,
  RESULT_MAX_BYTES,
  type ResultsRule,
  type ResultsView,
  type ResultWait,
  RUN_RESULTS_MAX_BYTES,
  type RunResultFile,
  type RunResults
} from './project-bring-types'
import { freeBytes } from './project-git-here'
import {
  type Computer,
  freeName,
  isInGit,
  isProtectedHere,
  isRelative,
  markFromElsewhere,
  measured,
  PART,
  placeForCopy,
  realPath,
  sweepCopies,
  syncedBy
} from './project-here'
import { recordFromHpc } from './project-origins'
import { isId, mainFolders, namedResults, placeOf, type ProjectPlace, projectPlaces } from './project-places'
import type { ProjectRun } from './project-run-types'
import { readProjectRuns } from './project-runs'
import { looksSecret } from './project-secret-names'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_COPIES_FILE = 'project-copies.json'

const VERSION = 1
const DAYS = 90

/** A run that ended longer ago than this is not copied from any more. */
const LATE_MS = 14 * 86_400_000

const STEP_MS = 30_000
const SWEEP_MS = 3600_000
const COPY_MS = 20 * 60_000

/** Room that is left free on this computer. */
const SPARE_BYTES = 100 * 1024 * 1024

/** The most results one run has copied by itself, and the most files one look at the cluster asks about. */
const MAX_RESULTS = 50

/** What a file did not come for, and may come the next time. */
const LATER: readonly (null | ResultWait)[] = [
  'connection_lost',
  'disk_full',
  'not_connected',
  'synced',
  'timed_out'
]

const DEFAULT_RULE: ResultsRule = { copy: true, maxMb: 50, synced: false }

const SCRIPT = hpcNodeScript(String.raw`
case $S in
stat)
  # $1... files: what each is, and its size.
  for f; do
    f=$(d "$f"); k=$(kind "$f"); n=
    [ "$k" = link ] && [ -f "$f" ] && k=file
    [ "$k" = file ] && n=$(wc -c < "$f" 2>/dev/null | tr -d ' ')
    out "stat:$k:$n"
  done
  out done
  ;;
sum)
  # $1 a file: the SHA-256 of its content.
  f=$(d "$1")
  if command -v sha256sum >/dev/null 2>&1; then s=$(sha256sum < "$f" 2>/dev/null); else s=$(shasum -a 256 < "$f" 2>/dev/null); fi
  out "sum:$(printf %s "$s" | cut -d ' ' -f 1)"
  ;;
esac
`)

interface File {
  /** The file is there and cannot be read: nothing is copied by itself until the user sets the rule again. */
  broken?: true
  rules: Record<string, Partial<ResultsRule>>
  runs: (RunResults & { project: string })[]
}

interface Seen {
  kind: string
  size: null | number
}

export interface ProjectCopiesOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  cluster: Pick<HpcCluster, 'client' | 'signInQuietly'>
  computer: Computer
  /** `hpc.denied_paths` as the signed client config says now. */
  deniedPaths: () => readonly string[]
  log?: (line: string) => void
  /** Files of a project were copied. */
  onChange?: (project: string) => void
  /** Whether results may be copied by themselves now: the rows are on, and the user did not pause Athena's access. */
  on: () => boolean
}

const problem = (why: CopyProblem): CopyResult => ({ status: 'problem', why })

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const isTrue = (value: unknown): value is boolean | undefined => value === undefined || typeof value === 'boolean'

/** A path on the HPC, `..` and `.` worked out; null when it is none. */
function fullPath(file: string): null | string {
  return file.startsWith('/') && !file.split('/').includes('..') ? path.posix.normalize(file) : null
}

/** A name that says it may hold a password or a key, or a file of git's own folder: `.git/config` can hold a token. */
const isSecret = (file: string): boolean => looksSecret(file) || isInGit(file)

/** How one transfer went, as the page has it. `diskError`: what this computer's disk said. */
function transferred(result: HpcTransferResult, diskError: string | undefined): CopyProblem | null {
  const status = result.status

  if (status === 'downloaded' || status === 'uploaded') {
    return null
  }

  const words: Partial<Record<HpcTransferResult['status'], CopyProblem>> = {
    changed: 'changed',
    connection_lost: 'connection_lost',
    // Less came than the login node said.
    incomplete: 'connection_lost',
    is_folder: 'not_a_file',
    not_a_file: 'not_a_file',
    not_found: 'missing',
    timed_out: 'timed_out',
    too_large: 'too_large',
    unreadable: 'unreadable'
  }

  return status === 'local_failed' && /^(?:ENOSPC|EDQUOT)$/.test(diskError ?? '')
    ? 'disk_full'
    : (words[status] ?? 'failed')
}

function localSum(file: string): Promise<null | string> {
  return new Promise(resolve => {
    const hash = createHash('sha256')

    createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('error', () => resolve(null))
      .on('end', () => resolve(hash.digest('hex')))
  })
}

export class ProjectCopies {
  private looking: null | Promise<void> = null
  private again = false
  private swept = 0

  constructor(private readonly options: ProjectCopiesOptions) {}

  private get home(): string {
    return path.dirname(this.options.athenaDir)
  }

  // ── the cluster ───────────────────────────────────────────────────────────

  private async client(): Promise<Client | null> {
    const failure = await this.options.cluster.signInQuietly()

    return failure ? null : this.options.cluster.client
  }

  private async stat(client: Client, files: readonly string[]): Promise<null | Seen[]> {
    const answer = await hpcFilesStep(client, 'stat', files, { script: SCRIPT, timeoutMs: STEP_MS })

    if ('failure' in answer || !answer.lines.includes('done')) {
      return null
    }

    return answer.lines
      .filter(line => line.startsWith('stat:'))
      .map(line => {
        const [, kind = 'missing', size = ''] = line.split(':')

        return { kind, size: size === '' ? null : Number(size) }
      })
  }

  /** Whether a file on the cluster has the content of one here. */
  private async isSame(client: Client, there: string, here: string): Promise<boolean> {
    const answer = await hpcFilesStep(client, 'sum', [there], { script: SCRIPT, timeoutMs: 5 * 60_000 })
    const sum = 'failure' in answer ? '' : lineValue(answer, 'sum')

    return Boolean(sum) && sum === (await localSum(here))
  }

  /** Where a file of a place on the cluster really is, held to the place and to the admin's folders. */
  private async placed(client: Client, place: ProjectPlace, file: string): Promise<CopyProblem | { path: string }> {
    const folders = { workingDirectory: place.path, write: [place.path] }
    const found = await hpcResolve(client, 'follow', file, folders, STEP_MS, this.options.deniedPaths())

    if ('failure' in found) {
      return found.failure
    }

    const real = found.path
    const root = found.write[0]

    if (!real || !root) {
      return 'missing'
    }

    return deniedFolderOf(real, found.denied) ||
      !insideFolder(real, root) ||
      insideFolder(real, `${root}/${HPC_ATHENA_FOLDER}`) ||
      isSecret(real)
      ? 'refused'
      : { path: real }
  }

  // ── one file to this computer ─────────────────────────────────────────────

  /** Bring one file of a place on the cluster into the project's folder. Every way here ends in this. */
  private async bring(
    client: Client,
    main: string,
    place: ProjectPlace,
    file: string,
    limit: number,
    keepBoth: boolean
  ): Promise<CopyResult> {
    if (isSecret(file)) {
      return problem('secret')
    }

    const asked = `${place.path.replace(/\/$/, '')}/${file}`
    const placed = await this.placed(client, place, asked)

    if (typeof placed === 'string') {
      return problem(placed)
    }

    const [seen] = (await this.stat(client, [placed.path])) ?? []

    if (!seen) {
      return problem('connection_lost')
    }

    if (seen.kind !== 'file' || seen.size === null) {
      return problem(seen.kind === 'missing' ? 'missing' : seen.kind === 'file' ? 'unreadable' : 'not_a_file')
    }

    if (seen.size > limit) {
      return problem('too_large')
    }

    let spot: ReturnType<typeof placeForCopy>

    try {
      spot = placeForCopy(main, file, this.options.computer.platform)
    } catch (error) {
      return problem(/^(?:ENOSPC|EDQUOT)$/.test((error as NodeJS.ErrnoException).code ?? '') ? 'disk_full' : 'failed')
    }

    if ('why' in spot) {
      return problem(spot.why)
    }

    let target = spot.path

    const there = lstatSync(target, { throwIfNoEntry: false })

    if (there) {
      if (there.isFile() && there.size === seen.size && (await this.isSame(client, placed.path, target))) {
        return { already: true, path: target, status: 'copied' }
      }

      const next = keepBoth
        ? await freeName(target, name => lstatSync(name, { throwIfNoEntry: false }) !== undefined)
        : null

      if (!next) {
        return { path: target, status: 'exists' }
      }

      target = next
    }

    const free = await freeBytes(path.dirname(target))

    if (free !== null && free < seen.size + SPARE_BYTES) {
      return problem('disk_full')
    }

    let diskError: string | undefined

    const result = await hpcDownload(
      client,
      {
        file: target,
        limit,
        overwrite: false,
        part: path.join(path.dirname(target), `${PART}${randomBytes(6).toString('hex')}`),
        path: asked,
        source: placed.path
      },
      {
        beforeName: async part => {
          recordFromHpc(this.options.athenaDir, { how: 'copy', path: target, sha256: await localSum(part) })
          await markFromElsewhere(part)
        },
        onLocalError: code => (diskError = code),
        signal: new AbortController().signal,
        timeoutMs: COPY_MS
      }
    )

    if (result.status === 'local_exists') {
      return { path: target, status: 'exists' }
    }

    const why = transferred(result, diskError)

    return why ? problem(why) : { path: target, status: 'copied' }
  }

  /** The user's **Copy here**. */
  async copy(input: unknown): Promise<CopyResult> {
    const { keepBoth, location, path: file, project, synced } = isRecord(input) ? input : {}
    const at = isRelative(file) && isTrue(keepBoth) && isTrue(synced) ? placeOf(this.home, project, location) : null

    if (!at || at.place.place !== 'hpc') {
      return { status: 'bad_request' }
    }

    const { main } = at.project

    if (!main || !realPath(main)) {
      return problem('no_folder')
    }

    if (isSecret(file as string)) {
      return problem('secret')
    }

    const service = synced || this.rule(at.project.id).synced ? null : syncedBy(main, this.options.computer)

    if (service) {
      return { service, status: 'synced' }
    }

    const client = await this.client()

    if (!client) {
      return problem('not_connected')
    }

    const result = await this.bring(client, main, at.place, file as string, COPY_MAX_BYTES, keepBoth === true)

    if (result.status === 'copied') {
      this.brought(at.project.id, at.place.id, file as string)
      this.options.onChange?.(at.project.id)
    }

    return result
  }

  // ── one file to the cluster ───────────────────────────────────────────────

  /** What the files are that the user dropped. */
  measure(input: unknown): MeasureResult | { status: 'bad_request' } {
    const paths = isRecord(input) && Array.isArray(input.paths) ? input.paths.slice(0, 100) : null

    if (!paths || !paths.every((file): file is string => typeof file === 'string')) {
      return { status: 'bad_request' }
    }

    const files = paths.flatMap(file => measured(file) ?? [])

    return { files, left: paths.length - files.length, status: 'measured' }
  }

  /** The user dropped a file and said that it goes to the cluster. */
  async send(input: unknown): Promise<CopyResult> {
    const { keepBoth, location, path: file, project } = isRecord(input) ? input : {}

    return typeof file === 'string' && isTrue(keepBoth)
      ? this.sendTo({ file, keepBoth, location, project })
      : { status: 'bad_request' }
  }

  /**
   * Copy one file of this computer to a place on the cluster, for main itself too: the script of a slice that is still
   * here. `to`: its path from the place's folder, whose folders are made; left out, its own name. A file with the same
   * content that is there already is `copied`, with `already`; another one is `exists`, and is never replaced.
   */
  async sendTo(ask: {
    file: string
    keepBoth?: boolean
    location: unknown
    project: unknown
    to?: string
  }): Promise<CopyResult> {
    const { file, keepBoth, location, project, to } = ask
    const at = placeOf(this.home, project, location)

    if (!at || at.place.place !== 'hpc' || (to !== undefined && !isRelative(to))) {
      return { status: 'bad_request' }
    }

    const said = measured(file)
    const real = realPath(file)

    if (!said || !real) {
      return problem('missing')
    }

    if (said.kind !== 'file') {
      return problem('not_a_file')
    }

    if (said.secret || isSecret(real) || (to !== undefined && isSecret(to))) {
      return problem('secret')
    }

    if (isProtectedHere(real, this.options.athenaDir, this.options.computer.homeDir)) {
      return problem('protected')
    }

    if (said.size > COPY_MAX_BYTES) {
      return problem('too_large')
    }

    const client = await this.client()

    if (!client) {
      return problem('not_connected')
    }

    const result = await this.put(client, at.place, { name: to ?? said.name, real, size: said.size }, keepBoth === true)

    if (result.status === 'copied') {
      this.options.onChange?.(at.project.id)
    }

    return result
  }

  private async put(
    client: Client,
    place: ProjectPlace,
    file: { name: string; real: string; size: number },
    keepBoth: boolean
  ): Promise<CopyResult> {
    const folder = place.path.replace(/\/$/, '')
    let asked = `${folder}/${file.name}`
    const kindOf = async (name: string) => (await this.stat(client, [name]))?.[0]
    const there = await kindOf(asked)

    if (!there) {
      return problem('connection_lost')
    }

    if (there.kind !== 'missing') {
      if (there.kind === 'file' && there.size === file.size && (await this.isSame(client, asked, file.real))) {
        return { already: true, path: asked, status: 'copied' }
      }

      const next = keepBoth ? await freeName(asked, async name => (await kindOf(name))?.kind !== 'missing') : null

      if (!next) {
        return { path: asked, status: 'exists' }
      }

      asked = next
    }

    const placed = await this.placed(client, place, asked)

    if (typeof placed === 'string') {
      return problem(placed)
    }

    const result = await hpcUpload(
      client,
      { file: file.real, overwrite: false, path: asked, size: file.size, target: placed.path },
      { signal: new AbortController().signal, timeoutMs: COPY_MS }
    )

    if (result.status === 'exists') {
      return { path: asked, status: 'exists' }
    }

    const why = transferred(result, undefined)

    return why ? problem(why) : { path: asked, status: 'copied' }
  }

  // ── results after a run ───────────────────────────────────────────────────

  /**
   * Look for runs that ended well and whose results are not here yet, and copy these. Called when a run may have ended,
   * when the cluster is reached again, and when the rule changed. One look at a time; it never rejects.
   */
  look(): Promise<void> {
    if (this.looking) {
      this.again = true

      return this.looking
    }

    const turn = async () => {
      try {
        do {
          this.again = false
          await this.once()
        } while (this.again)
      } catch {
        this.options.log?.('[athena] project results: not copied: the record or the project cannot be read')
      } finally {
        this.looking = null
      }
    }

    this.looking = turn()

    return this.looking
  }

  private async once(): Promise<void> {
    if (!this.options.on()) {
      return
    }

    this.sweep()

    const since = Date.now() - LATE_MS
    const kept = this.read().runs

    for (const run of readProjectRuns(this.options.athenaDir)) {
      const before = kept.filter(one => one.token === run.token)

      if (
        run.state !== 'ended' ||
        run.place === 'expedition' ||
        !/^(?:\d+ )?COMPLETED$/.test(run.end?.state ?? '') ||
        !run.slice ||
        !run.project ||
        Date.parse(run.end!.at) < since
      ) {
        continue
      }

      const names = before.length > 0 ? this.waiting(run.project, before) : namedResults(this.home, run.slice)

      if (names.length > 0) {
        await this.after(run, names)
      }
    }
  }

  /** What a copy left that was cut off with the app: looked for at the first look, and then not more than once an hour. */
  private sweep(): void {
    if (Date.now() - this.swept < SWEEP_MS) {
      return
    }

    this.swept = Date.now()

    for (const main of mainFolders(this.home)) {
      const real = realPath(main)

      if (real) {
        sweepCopies(real)
      }
    }
  }

  /** The results of a run that did not come and are to be tried again, by their full paths. */
  private waiting(project: string, before: readonly RunResults[]): string[] {
    const rule = this.rule(project)
    const places = projectPlaces(this.home, project)?.places ?? []

    return before.flatMap(({ files, location }) => {
      const folder = places.find(place => place.id === location)?.path

      return folder && rule.copy
        ? files
            .filter(({ wait }) => LATER.includes(wait) && (wait !== 'synced' || rule.synced))
            .map(file => `${folder.replace(/\/$/, '')}/${file.path}`)
        : []
    })
  }

  /**
   * Copy the results of one run that ended, by the rule of its project. `names`: files as the plan names them, a full path
   * or one from the folder the job ran in, or from a folder of the project. This is the one way a result comes by itself.
   */
  async after(run: Pick<ProjectRun, 'folder' | 'item' | 'project' | 'token'>, names: readonly string[]): Promise<void> {
    const project = run.project && isId(run.project) ? projectPlaces(this.home, run.project) : null
    const places = project?.places.filter(place => place.place === 'hpc') ?? []

    if (!project?.main || !realPath(project.main) || places.length === 0) {
      return
    }

    const client = await this.client()

    if (!client) {
      return
    }

    const before = this.read().runs.filter(kept => kept.token === run.token)
    let left = RUN_RESULTS_MAX_BYTES

    for (const file of before.flatMap(kept => kept.files)) {
      left -= file.wait === null ? (file.size ?? 0) : 0
    }

    const found: (RunResultFile & { location: string })[] = []

    for (const name of [...new Set(names)].slice(0, MAX_RESULTS)) {
      const one = await this.result(client, { main: project.main, places, project: project.id, run }, name, left)

      found.push(one)
      left -= one.wait === null ? (one.size ?? 0) : 0
    }

    // One entry for each place: mostly there is one.
    for (const location of new Set(found.map(file => file.location))) {
      const files = found.filter(file => file.location === location).map(({ path: at, size, wait }) => ({ path: at, size, wait }))

      this.keep({ at: new Date().toISOString(), files, item: run.item, location, project: project.id, token: run.token })
    }

    const came = found.filter(file => file.wait === null).length

    this.options.log?.(`[athena] project results: ${came} of ${found.length} copied`)
    this.options.onChange?.(project.id)
  }

  private async result(
    client: Client,
    at: { main: string; places: ProjectPlace[]; project: string; run: Pick<ProjectRun, 'folder'> },
    name: string,
    left: number
  ): Promise<RunResultFile & { location: string }> {
    const folders = [at.run.folder, ...at.places.map(place => place.path)].filter((one): one is string => Boolean(one))
    const asked = name.startsWith('/') ? [name] : folders.map(folder => `${folder}/${name}`)

    const candidates = asked.flatMap(one => {
      const full = fullPath(one)

      const place =
        full && at.places.filter(p => insideFolder(full, p.path)).sort((a, b) => b.path.length - a.path.length)[0]

      const file = full && place ? full.slice(place.path.replace(/\/$/, '').length + 1) : ''

      return place && isRelative(file) ? [{ file, full: full!, place }] : []
    })

    // Written down all the same: else it would be looked for at each look.
    if (candidates.length === 0) {
      return { location: '', path: name, size: null, wait: 'no_place' }
    }

    const seen = await this.stat(client, candidates.map(one => one.full))
    const index = Math.max(0, seen?.findIndex(one => one.kind === 'file') ?? 0)
    const { file, place } = candidates[index]!
    const size = seen?.[index]?.size ?? null
    const said = (wait: null | ResultWait) => ({ location: place.id, path: file, size, wait })

    if (!seen) {
      return said('connection_lost')
    }

    // Read again for each file: the user may have changed it meanwhile.
    const rule = this.rule(at.project)
    const limit = Math.min(rule.maxMb * 1024 * 1024, RESULT_MAX_BYTES)

    if (!rule.copy || !this.options.on()) {
      return said('off')
    }

    if (!rule.synced && syncedBy(at.main, this.options.computer)) {
      return said('synced')
    }

    if (size !== null && size > limit) {
      return said('too_large')
    }

    if (size !== null && size > left) {
      return said('run_too_large')
    }

    const result = await this.bring(client, at.main, place, file, Math.min(limit, left), false)

    return said(
      result.status === 'copied'
        ? null
        : result.status === 'problem'
          ? result.why
          : result.status === 'exists'
            ? 'exists'
            : 'failed'
    )
  }

  // ── the rule and the record ───────────────────────────────────────────────

  rule(project: string): ResultsRule {
    const { broken, rules } = this.read()
    const kept = rules[project] ?? {}

    return {
      copy: typeof kept.copy === 'boolean' ? kept.copy : !broken && DEFAULT_RULE.copy,
      maxMb: RESULT_LIMITS_MB.find(limit => limit === kept.maxMb) ?? DEFAULT_RULE.maxMb,
      synced: kept.synced === true
    }
  }

  /** What was copied after the project's runs, and the rule. */
  view(input: unknown): ResultsView {
    const project = isRecord(input) && isId(input.project) ? projectPlaces(this.home, input.project) : null

    if (!project) {
      return { status: 'bad_request' }
    }

    const { main } = project

    return {
      folder: main && realPath(main) ? main : null,
      rule: this.rule(project.id),
      runs: this.read()
        .runs.filter(run => run.project === project.id)
        .map(({ at, files, item, location, token }) => ({ at, files, item, location, token })),
      status: 'ok',
      sync: main ? syncedBy(main, this.options.computer) : null
    }
  }

  setRule(input: unknown): ResultsView {
    const { project, rule } = isRecord(input) ? input : {}

    if (
      !isRecord(rule) ||
      !isId(project) ||
      !projectPlaces(this.home, project) ||
      Object.keys(rule).some(name => !['copy', 'maxMb', 'synced'].includes(name)) ||
      !isTrue(rule.copy) ||
      !isTrue(rule.synced) ||
      (rule.maxMb !== undefined && !RESULT_LIMITS_MB.some(limit => limit === rule.maxMb))
    ) {
      return { status: 'bad_request' }
    }

    const kept = this.read()

    if (!this.write({ ...kept, rules: { ...kept.rules, [project]: { ...this.rule(project), ...rule } } })) {
      return { status: 'not_saved' }
    }

    void this.look()

    return this.view({ project })
  }

  /** A result the user copied is no longer one that waits. */
  private brought(project: string, location: string, file: string): void {
    const kept = this.read()

    const isIt = (run: File['runs'][number], one: RunResultFile) =>
      run.project === project && run.location === location && one.path === file && one.wait !== null

    if (kept.runs.some(run => run.files.some(one => isIt(run, one)))) {
      this.write({
        ...kept,
        runs: kept.runs.map(run => ({
          ...run,
          files: run.files.map(one => (isIt(run, one) ? { ...one, wait: null } : one))
        }))
      })
    }
  }

  private keep(now: File['runs'][number]): void {
    const kept = this.read()
    const isIt = (run: File['runs'][number]) => run.token === now.token && run.location === now.location
    const before = kept.runs.find(isIt)
    const names = new Set(now.files.map(file => file.path))

    this.write({
      ...kept,
      runs: [
        { ...now, files: [...(before?.files.filter(file => !names.has(file.path)) ?? []), ...now.files] },
        ...kept.runs.filter(run => !isIt(run) && Date.parse(run.at) > Date.now() - DAYS * 86_400_000)
      ]
    })
  }

  private read(): File {
    try {
      const data: unknown = JSON.parse(readFileSync(path.join(this.options.athenaDir, PROJECT_COPIES_FILE), 'utf8'))

      if (isRecord(data) && data.v === VERSION && isRecord(data.rules) && Array.isArray(data.runs)) {
        return { rules: data.rules as File['rules'], runs: data.runs as File['runs'] }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { rules: {}, runs: [] }
      }
    }

    return { broken: true, rules: {}, runs: [] }
  }

  private write({ broken, ...data }: File): boolean {
    const file = path.join(this.options.athenaDir, PROJECT_COPIES_FILE)
    const part = `${file}.${process.pid}.tmp`

    try {
      mkdirSync(this.options.athenaDir, { recursive: true })
      writeFileSync(part, `${JSON.stringify({ v: VERSION, ...data }, null, 2)}\n`, { mode: 0o600 })
      chmodSync(part, 0o600)

      if (broken) {
        renameSync(file, `${file}.broken`)
      }

      renameSync(part, file)

      return true
    } catch (error) {
      this.options.log?.(`[athena] project results: not recorded: ${(error as NodeJS.ErrnoException).code ?? 'failed'}`)

      return false
    }
  }
}
