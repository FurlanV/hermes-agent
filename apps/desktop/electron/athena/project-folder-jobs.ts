// Athena's Project section (F39 slice 05): the user's jobs that wait or run in a project's folders on the HPC, whoever
// started them. The Compute tab shows those Athena did not submit, marked as started by hand.
//
// One command on the login node, as main's other reads of the queue (hpc-queue.ts): the folders with their links
// followed, and the folder of each of the user's own jobs. It reads and changes nothing. A job that ended is not found:
// the queue has only those that are not over.

import { hpcWindowChannel } from './hpc-agent-session'
import type { HpcCluster } from './hpc-cluster'
import { HPC_CLUSTER_FEATURE, projectFolder } from './hpc-cluster-types'
import { marked, runScript } from './hpc-queue'
import { type InstallOptions, liveWindows, whileRow } from './project-locations'
import { PROJECT_RULE_CHANNELS, type ProjectFolderJobsResult } from './project-rule-types'
import { PROJECTS_FEATURE } from './project-run-types'

const READ_MS = 20_000
const MAX_FOLDERS = 32
const SEP = '\u001f'

/** `$1`: the folders, one a line, as base64. */
const FOLDER_JOBS = String.raw`printf '%s' "$1" | base64 -d | while IFS= read -r folder; do
  printf 'folder:%s\n' "$( (cd -- "$folder" 2>/dev/null && pwd -P) || printf '%s' "$folder")"
done
if jobs=$(squeue -h -u "$(id -un)" -o "%i$(printf '\037')%Z" 2>/dev/null); then
  printf '%s\n' "$jobs" | sed 's/^/job:/'
  echo done:
fi`

const foldersOf = (payload: unknown): null | string[] => {
  const folders = (payload && typeof payload === 'object' ? payload : {}) as { folders?: unknown }

  return Array.isArray(folders.folders) &&
    folders.folders.length <= MAX_FOLDERS &&
    folders.folders.every(folder => typeof folder === 'string' && 'folder' in projectFolder(folder))
    ? folders.folders
    : null
}

/** The ids of the user's jobs in the queue that run in one of these folders, or below one. Never rejects. */
export async function jobsInFolders(
  cluster: Pick<HpcCluster, 'client'>,
  payload: unknown
): Promise<ProjectFolderJobsResult> {
  const asked = foldersOf(payload)
  const { client } = cluster

  if (!asked) {
    return { status: 'bad_request' }
  }

  // The window asks at its own pace: nothing signs in for this.
  if (!client) {
    return { status: 'not_connected' }
  }

  const lines = Buffer.from(`${asked.join('\n')}\n`, 'utf8').toString('base64')
  const result = asked.length > 0 ? await runScript(client, FOLDER_JOBS, [lines], READ_MS) : null

  if (asked.length > 0 && (!result || marked(result, 'done').length === 0)) {
    return { status: 'no_answer' }
  }

  const folders = result ? marked(result, 'folder') : []

  const jobs = (result ? marked(result, 'job') : []).flatMap(line => {
    const [id = '', at = ''] = line.split(SEP)

    // The array's id for each of its tasks: `%A` is another number for one that runs.
    const job = /^\d+/.exec(id)?.[0]

    return job && folders.some(folder => at === folder || at.startsWith(`${folder}/`)) ? [job] : []
  })

  return { jobs: [...new Set(jobs)], status: 'ok' }
}

export function installProjectFolderJobs(options: InstallOptions & { cluster: Pick<HpcCluster, 'client'> }): void {
  const channel = PROJECT_RULE_CHANNELS.folderJobs
  const guarded = hpcWindowChannel(options.clientConfig, liveWindows(options), PROJECTS_FEATURE)
  const read = (payload: unknown) => jobsInFolders(options.cluster, payload)

  options.ipcMain.handle(channel, guarded(channel, whileRow(options, HPC_CLUSTER_FEATURE, channel, read)))
}
