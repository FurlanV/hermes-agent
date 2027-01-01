// Athena's Project section (F39 slice 05): the jobs Athena would run in a project that does not let it start any. The
// agent's `hpc_submit` is refused there (hpc-jobs.ts, `project_level`), and the job it asked for is written down here, so
// the user finds it on the project's page and can submit it.
//
// - **The file** is `$HERMES_HOME/athena/project-proposals.json`, readable by the user only, written whole and renamed
//   into place, the newest first:
//
//     { "v": 1, "proposals": [{ "token": 16 hex, "project": id, "session": the chat's id,
//       "place": "hpc", "script", "scriptSha256" (hex) or null, "folder" or null, "values": HpcWireJob, "reason",
//       "at": ISO }] }
//
//   Only main writes it. The plugin `athena_projects` reads it and makes the tickets.
//   One for Expedition (F39 slice 18) has `"place": "expedition"`, `"expedition": {projectId, projectName}`, the values
//   by Expedition's names, and `script` as the path in that project.
// - **It is not a run.** Nothing of it reaches the cluster, and it is not in the record of the runs. When the user
//   submits its ticket, project-runs.ts takes the script and the folder from here, as it takes them from the run a ticket
//   repeats, and checks them as it always does.
// - **The script may be another one by then.** Its SHA-256 is taken as it is proposed, and Submit is answered
//   `script_changed` when it differs, also when it could not be taken (no session, no connection).
// - The same script asked for again by the same chat takes the place of the one before, with a new token.

import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { HpcWireJob } from './hpc-jobs'
import type { ProjectRun, ProjectRunOnExpedition, ProjectRunPlace, ProjectRunValues } from './project-run-types'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_PROPOSALS_FILE = 'project-proposals.json'

const VERSION = 1

/** The most proposals kept, and for how many days. */
export const PROJECT_PROPOSALS_KEPT = 100
export const PROJECT_PROPOSALS_DAYS = 90

export interface ProjectProposal {
  at: string
  /** For a job on Expedition only. */
  expedition?: ProjectRunOnExpedition
  /** The session's working directory on the cluster; null when the chat had no session. */
  folder: null | string
  place: ProjectRunPlace
  project: string
  /** The agent's own words. */
  reason: string
  script: string
  /** The script's SHA-256 as it was proposed; null when it could not be read. */
  scriptSha256: null | string
  /** Hermes's id of the chat; null for a request that named none. */
  session: null | string
  token: string
  values: HpcWireJob | ProjectRunValues
}

/** The proposals, the newest first. Empty when there is no file, or none this build can read. */
export function readProjectProposals(athenaDir: string): ProjectProposal[] {
  try {
    const data = JSON.parse(readFileSync(path.join(athenaDir, PROJECT_PROPOSALS_FILE), 'utf8')) as {
      proposals?: unknown
      v?: unknown
    }

    return data.v === VERSION && Array.isArray(data.proposals)
      ? data.proposals.filter(
          (given): given is ProjectProposal =>
            typeof given?.token === 'string' &&
            typeof given.project === 'string' &&
            typeof given.script === 'string' &&
            Boolean(given.values) &&
            typeof given.values === 'object'
        )
      : []
  } catch {
    return []
  }
}

/** Write a proposal down. Throws when it cannot be. */
export function keepProjectProposal(
  athenaDir: string,
  job: { place?: ProjectRunPlace } & Omit<ProjectProposal, 'at' | 'place' | 'token'>,
  now: number = Date.now()
): ProjectProposal {
  const known = readProjectProposals(athenaDir)

  const before = known.find(
    other =>
      other.project === job.project &&
      other.session === job.session &&
      other.script === job.script &&
      other.place === (job.place ?? 'hpc')
  )

  const proposal: ProjectProposal = {
    ...job,
    at: new Date(now).toISOString(),
    place: job.place ?? 'hpc',
    token: randomBytes(8).toString('hex')
  }

  const since = now - PROJECT_PROPOSALS_DAYS * 86_400_000

  const proposals = [proposal, ...known.filter(other => other !== before && Date.parse(other.at) >= since)].slice(
    0,
    PROJECT_PROPOSALS_KEPT
  )

  const file = path.join(athenaDir, PROJECT_PROPOSALS_FILE)
  const tmp = `${file}.${process.pid}.tmp`

  mkdirSync(athenaDir, { recursive: true })
  writeFileSync(tmp, `${JSON.stringify({ proposals, v: VERSION }, null, 2)}\n`, { mode: 0o600 })

  try {
    chmodSync(tmp, 0o600)
  } catch {
    // Windows has no mode bits; the file is in the user's own profile.
  }

  renameSync(tmp, file)

  return proposal
}

/**
 * What puts a job the agent asked for on the project's page. Answers whether it is there: not for a chat main cannot
 * place, and not when it cannot be written down.
 */
export function projectProposer(options: {
  athenaDir: string
  log: (line: string) => void
  projectOf: (chat: null | string) => null | string
  /** A proposal was written down. */
  told: () => void
}): (
  job: { chat: null | string; place?: ProjectRunPlace } & Pick<
    ProjectProposal,
    'expedition' | 'folder' | 'reason' | 'script' | 'scriptSha256' | 'values'
  >
) => boolean {
  return ({ chat, ...job }) => {
    const project = options.projectOf(chat)

    if (project === null) {
      return false
    }

    try {
      keepProjectProposal(options.athenaDir, { ...job, project, session: chat })
    } catch (error) {
      options.log(`[athena] project proposals: not kept: ${error instanceof Error ? error.message : String(error)}`)

      return false
    }

    options.told()

    return true
  }
}

/** A proposal as the run a ticket's Submit starts from (project-runs.ts); undefined when there is none. */
export function proposedRun(athenaDir: string, token: string): ProjectRun | undefined {
  const proposal = readProjectProposals(athenaDir).find(known => known.token === token)

  return (
    proposal && {
      asked: true,
      end: null,
      ...(proposal.expedition ? { expedition: proposal.expedition } : {}),
      folder: proposal.folder,
      intendedAt: proposal.at,
      item: null,
      jobId: null,
      origin: 'chat',
      output: null,
      place: proposal.place,
      previous: null,
      project: proposal.project,
      script: proposal.script,
      // Not known: no script is that one, so the user confirms the one that is there.
      scriptSha256: proposal.scriptSha256 ?? '',
      session: proposal.session,
      slice: null,
      state: 'not_submitted',
      submittedAt: null,
      token,
      usage: null,
      values: proposal.values
    }
  )
}
