// Athena Expedition (F28 slice 21): what the session dialog offers, read from the workbench when the agent proposes a
// session: the projects the key's user can see (expedition-projects.ts), the workbench's CPU and memory profiles
// (`GET /api/v2/cpuprofiles`), its GPU profiles (`GET /api/v2/nodelabels`), its runtimes (`GET /api/v2/runtimes`) and
// the user's quota (`GET /api/v2/usersquota`), each from the closed list (expedition-http.ts), read at once.
//
// - The projects are needed: without them there is nothing to accept, so a failure to list them is the proposal's
//   answer (`no_key`, `key_refused`, `unreachable`, …). The others only help the user choose: one that fails is
//   offered empty (the quota as unknown), and the dialog says the workbench did not list them.
// - A project the agent names that the cut list does not hold is read on its own (`GET /api/v2/projects/{id}`).
// - Each item is kept field by field, and only what the dialog shows: a profile's CPU and memory, a GPU profile's
//   name and the most GPUs one job may take of it (only an available one), a runtime's image identifier, its kernel
//   (slice 46: what decides whether the run wrapper serves it) and a name made of its editor, kernel, edition and
//   version, and the quota's configured and used CPU, memory and GPUs.

import type { Expedition } from './expedition'
import { type ExpeditionCallFailure, expeditionOpCall, isRecord } from './expedition-call'
import type { ExpeditionCall } from './expedition-http'
import { expeditionProjectOf, listExpeditionProjects } from './expedition-projects'
import type {
  ExpeditionCpuProfile,
  ExpeditionGpuProfile,
  ExpeditionQuota,
  ExpeditionRuntime,
  ExpeditionSessionOptions,
  ExpeditionSessionProject
} from './expedition-session-types'

/** The most items of each list offered: more than a workbench has. */
export const EXPEDITION_SESSION_OPTIONS_CAP = 100

const MAX_TEXT = 256

// eslint-disable-next-line no-control-regex -- a control character is never shown.
const CONTROL = /[\u0000-\u001f\u007f]/

const text = (value: unknown, max = MAX_TEXT): null | string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max && !CONTROL.test(value) ? value.trim() : null

/** A count the workbench writes as a number or as the text of one (int64 fields are strings). */
const count = (value: unknown): null | number => {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,6}$/.test(value) ? Number(value) : NaN

  return Number.isFinite(number) && number >= 0 ? number : null
}

const positive = (value: unknown): null | number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

/** The items of one list answer (`field`), or null when the call failed or the answer is not the list. */
async function listOf(
  expedition: Pick<Expedition, 'call'>,
  call: Extract<ExpeditionCall, 'listCpuProfiles' | 'listGpuProfiles' | 'listRuntimes' | 'listUsersQuota'>,
  field: string
): Promise<null | unknown[]> {
  const answer = await expeditionOpCall(expedition, call, { query: { page_size: EXPEDITION_SESSION_OPTIONS_CAP } })

  if ('failure' in answer || !isRecord(answer.body)) {
    return null
  }

  const items = answer.body[field]

  return Array.isArray(items) ? items.slice(0, EXPEDITION_SESSION_OPTIONS_CAP) : null
}

export function cpuProfileOf(value: unknown): ExpeditionCpuProfile | null {
  if (!isRecord(value)) {
    return null
  }

  const cpu = positive(value.cpu)
  const memory = positive(value.memory)

  return cpu === null || memory === null ? null : { cpu, memory }
}

export function gpuProfileOf(value: unknown): ExpeditionGpuProfile | null {
  if (!isRecord(value) || value.availability === false) {
    return null
  }

  const label = text(value.label_value) ?? text(value.label_key)
  const maxGpu = count(value.max_gpu_per_workload)

  return label === null || maxGpu === null || maxGpu < 1 ? null : { label, maxGpu }
}

export function runtimeOf(value: unknown): ExpeditionRuntime | null {
  if (!isRecord(value)) {
    return null
  }

  const id = text(value.image_identifier, 512)

  if (id === null || (typeof value.status === 'string' && /^(deprecated|disabled)$/i.test(value.status))) {
    return null
  }

  const parts = [text(value.editor), text(value.kernel), text(value.edition), text(value.full_version)].filter(
    (part): part is string => part !== null
  )

  const kernel = text(value.kernel)

  return { id, ...(kernel ? { kernel } : {}), label: parts.length > 0 ? parts.join(' · ') : id }
}

/** The quota of the key's user: the entry that names them, or the one entry there is. Null when neither. */
export function quotaOf(items: readonly unknown[], username: null | string): ExpeditionQuota | null {
  const entries = items.filter(isRecord)

  const mine =
    entries.find(entry => isRecord(entry.user) && username !== null && entry.user.user_name === username) ??
    (entries.length === 1 ? entries[0] : undefined)

  if (!mine) {
    return null
  }

  const quota = (value: unknown) => {
    const given = isRecord(value) ? value : {}

    return { cpu: text(given.cpu, 32), gpu: text(given.nvidia_gpu, 32), memory: text(given.memory, 32) }
  }

  return { configured: quota(mine.quota_configured), usage: quota(mine.quota_usage) }
}

/**
 * What the dialog offers, with `projectId` (the agent's) among the projects when the user can see it; or why there is
 * nothing to offer. `username` is the key's user, as the workbench named it, to find the quota.
 */
export async function readExpeditionSessionOptions(
  expedition: Pick<Expedition, 'call'>,
  projectId: null | string,
  username: null | string
): Promise<{ failure: ExpeditionCallFailure } | { options: ExpeditionSessionOptions }> {
  const [listed, cpu, gpu, runtimes, quota] = await Promise.all([
    listExpeditionProjects(expedition),
    listOf(expedition, 'listCpuProfiles', 'cpu_resource_profiles'),
    listOf(expedition, 'listGpuProfiles', 'accelerator_node_label'),
    listOf(expedition, 'listRuntimes', 'runtimes'),
    listOf(expedition, 'listUsersQuota', 'user_quota')
  ])

  if (listed.status !== 'listed') {
    return { failure: listed.status }
  }

  const projects: ExpeditionSessionProject[] = listed.projects.map(({ id, name, permission }) => ({
    id,
    name,
    permission
  }))

  // The agent named a project the cut list does not hold: read it on its own, if the user can see it.
  if (projectId !== null && !projects.some(project => project.id === projectId)) {
    const answer = await expeditionOpCall(expedition, 'getProject', { params: { project_id: projectId } })
    const project = 'failure' in answer ? null : expeditionProjectOf(answer.body)

    if (project && project.id === projectId) {
      projects.push({ id: project.id, name: project.name, permission: project.permission })
    }
  }

  const only = <T>(items: null | unknown[], of: (value: unknown) => null | T): T[] =>
    (items ?? []).map(of).filter((item): item is T => item !== null)

  return {
    options: {
      cpuProfiles: only(cpu, cpuProfileOf).sort((a, b) => a.cpu - b.cpu || a.memory - b.memory),
      gpuProfiles: only(gpu, gpuProfileOf),
      projects,
      projectsTruncated: listed.truncated,
      quota: quota === null ? null : quotaOf(quota, username),
      runtimes: only(runtimes, runtimeOf)
    }
  }
}
