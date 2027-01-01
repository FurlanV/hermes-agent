// Athena's Project section (F39 slice 10): what the plugin that writes plans may ask of the HPC and of Expedition.
//
// Four operations on the place's own local socket (hpc-socket.ts, expedition-socket.ts), each about one folder of a
// project (`at`, and it must be one: main reads hermes's own file, project-chats.ts):
//
// - `project_names`: the names and sizes of its files, at most 5,000 (slice 12's list, without what is never read);
// - `project_read`: one file: a script's or a document's text, a table's columns (project-read-rules.ts);
// - `project_runs` (HPC): what the last job of a script asked for;
// - `project_prints`: whether some files are what they were. **It says nothing of what is in them**, so it is the one
//   that needs no model: the user's own "Check again" asks it.
//
// The first three answer text of the place, so the socket's own rule holds them: the request carries the route of the
// model that will get the answer, and main refuses it unless the signed config allows that model for the place (F26,
// F28). No chat asks, so no chat is marked: the plugin puts the place's label on the ticket and the plan instead.
//
// All need rows F39 and F39c. The pause of the place stops them, as every request of the socket. One runs at a time on
// each place (project-turns.ts), and none runs for longer than 20 s.

import path from 'node:path'

import type { AthenaClientConfig } from './client-config'
import type { Expedition } from './expedition'
import { EXPEDITION_PARAMETERS } from './expedition-http'
import { featureStates } from './feature-registry'
import type { HpcCluster } from './hpc-cluster'
import { projectFolder } from './hpc-cluster-types'
import { HpcSocketError, type HpcSocketOp } from './hpc-socket-types'
import { isProjectLocation } from './project-chats'
import type { ProjectFilesResult } from './project-file-types'
import { expeditionFiles, hpcFiles } from './project-files'
import { expeditionPrints, expeditionRead } from './project-read-expedition'
import { hpcPrints, hpcRead, type HpcReads } from './project-read-hpc'
import { mayBeAsked, type ProjectPrint, type ProjectRead } from './project-read-rules'
import { lastRunOfScript } from './project-read-runs'
import { PROJECTS_FEATURE } from './project-run-types'
import { inTurn } from './project-turns'

const PLANS_FEATURE = 'F39c'

/** The operation that answers no text of the place, and so takes a request of no model. */
export const PROJECT_PRINTS_OP = 'project_prints'

/** The most files of one `project_prints`: on the workbench each is a call. */
export const PROJECT_PRINTS_MAX = { expedition: 60, hpc: 200 } as const

/** A request waits for the one before it, and then takes 20 s at most. */
const DEADLINE_MS = 90_000

interface Options {
  athenaDir: string
  clientConfig: () => null | Pick<AthenaClientConfig, 'snapshot'>
}

const isText = (value: unknown): value is string => typeof value === 'string'

/** The files a request names; those that may not be asked about are answered here, and never sent. */
async function eachAllowed(
  files: readonly string[],
  ask: (allowed: readonly string[]) => Promise<HpcReads<ProjectPrint>>
): Promise<Record<string, unknown>> {
  const allowed = files.filter(mayBeAsked)
  const said = allowed.length > 0 ? await ask(allowed) : { files: [] }

  if ('trouble' in said) {
    return { status: said.trouble }
  }

  const prints = new Map(allowed.map((file, at) => [file, said.files[at]!]))

  return { files: files.map(file => prints.get(file) ?? { state: 'refused' }), status: 'answered' }
}

const oneOf = (said: HpcReads<ProjectRead>): Record<string, unknown> =>
  'trouble' in said ? { status: said.trouble } : { file: said.files[0], status: 'answered' }

function namesOf(result: ProjectFilesResult): Record<string, unknown> {
  if (result.status !== 'listed') {
    return { status: result.status === 'trouble' ? result.trouble : 'failed' }
  }

  return {
    files: result.files
      .filter(file => file.exact && file.kind === 'file' && mayBeAsked(file.path))
      .map(({ path: name, size }) => ({ path: name, size })),
    more: result.more,
    status: 'answered'
  }
}

/** What every operation checks first, and the turn it then waits for. */
function operation(
  options: Options,
  place: { is: (at: string) => boolean; kind: 'expedition' | 'hpc'; owner: object },
  run: (at: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
): HpcSocketOp {
  return {
    deadlineMs: DEADLINE_MS,
    run: async (args, call) => {
      const snapshot = options.clientConfig()?.snapshot() ?? null
      const states = snapshot && featureStates(snapshot.config)

      if (!states?.flag(PROJECTS_FEATURE) || !states.flag(PLANS_FEATURE)) {
        throw new HpcSocketError('unavailable')
      }

      const { at } = args

      if (!isText(at) || !place.is(at)) {
        throw new HpcSocketError('bad_request')
      }

      if (!isProjectLocation(path.dirname(options.athenaDir), place.kind, at)) {
        return { status: 'not_in_a_project' }
      }

      return inTurn(place.owner, async () => {
        // The one who asked left while others were served.
        call.signal.throwIfAborted()

        return run(at, args)
      })
    }
  }
}

function fileOf(args: Record<string, unknown>): string {
  if (!isText(args.file)) {
    throw new HpcSocketError('bad_request')
  }

  return args.file
}

function filesOf(args: Record<string, unknown>, most: number): string[] {
  if (!Array.isArray(args.files) || args.files.length > most || !args.files.every(isText)) {
    throw new HpcSocketError('bad_request')
  }

  return args.files
}

const REFUSED = { file: { state: 'refused' }, status: 'answered' }

/** The operations of the HPC socket. */
export function hpcProjectReads(
  options: {
    cluster: Pick<HpcCluster, 'client' | 'scrubber' | 'signInQuietly'>
    /** `hpc.denied_paths` as the signed client config says now. */
    deniedPaths: () => readonly string[]
  } & Options
): Record<string, HpcSocketOp> {
  const { cluster, deniedPaths } = options
  const place = { is: (at: string) => 'folder' in projectFolder(at), kind: 'hpc' as const, owner: cluster }

  return {
    [PROJECT_PRINTS_OP]: operation(options, place, (at, args) =>
      eachAllowed(filesOf(args, PROJECT_PRINTS_MAX.hpc), files => hpcPrints(cluster, at, files, deniedPaths()))
    ),
    project_names: operation(options, place, async at =>
      namesOf(await hpcFiles(cluster, { again: true, commits: [], path: at }, deniedPaths, true))
    ),
    project_read: operation(options, place, async (at, args) => {
      const file = fileOf(args)

      return mayBeAsked(file) ? oneOf(await hpcRead(cluster, at, file, deniedPaths())) : REFUSED
    }),
    project_runs: operation(options, place, async (at, args) => {
      const script = fileOf(args)
      const failure = await cluster.signInQuietly()

      if (failure || !cluster.client) {
        return { status: 'not_connected' }
      }

      return { run: mayBeAsked(script) ? await lastRunOfScript(cluster.client, at, script) : null, status: 'answered' }
    })
  }
}

/** The operations of the Expedition socket. */
export function expeditionProjectReads(
  options: { expedition: Pick<Expedition, 'call' | 'download' | 'scrubber'> } & Options
): Record<string, HpcSocketOp> {
  const { expedition } = options

  const place = {
    is: (at: string) => EXPEDITION_PARAMETERS.project_id(at),
    kind: 'expedition' as const,
    owner: expedition
  }

  return {
    [PROJECT_PRINTS_OP]: operation(options, place, (at, args) =>
      eachAllowed(filesOf(args, PROJECT_PRINTS_MAX.expedition), files => expeditionPrints(expedition, at, files))
    ),
    project_names: operation(options, place, async at =>
      namesOf(await expeditionFiles(expedition, { again: true, commits: [], path: at }))
    ),
    project_read: operation(options, place, async (at, args) => {
      const file = fileOf(args)

      return mayBeAsked(file) ? oneOf(await expeditionRead(expedition, at, file)) : REFUSED
    })
  }
}
