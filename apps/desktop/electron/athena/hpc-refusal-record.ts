// Athena HPC cluster (F19 slices 21 and 22): where what main refused on the cluster is recorded.
//
// A refusal of the deny list (hpc-deny-list.ts) is a policy decision, so it goes where the Guard plugin's refusals
// go: one line in `$HERMES_HOME/athena/policy-decisions.jsonl` (policy-decisions.ts), which the Shipper turns into
// an `athena:policy_decision` event for the console:
//
//   {"ts": …, "source": "desktop", "kind": "tool", "id": "hpc_run", "action": "refused", "mode": "enforce",
//    "surface": "hpc", "target": "<rule>:<program or shell startup file>"}
//
// - `id` is the agent's tool, as in the Guard's lines. `target` is the rule's word and what the rule is about, both
//   from the lists in the Desktop's code or the admin's list. It is never the command or an argument: those are
//   content.
// - A refusal of the file tool (slice 22, hpc-files.ts: a path outside the session's folders) is written the same
//   way, with `id` `hpc_files` and `target` the rule and the action (`outside_write_folders:write`). Never the path.
// - A refusal of the file transfer (slice 38, hpc-transfer.ts) is written the same way, with `id` `hpc_transfer`
//   and `target` the rule and the direction (`outside_write_folders:upload`). Never a path, on either side.
// - As in the Guard's lines (athena_guard/record.py), the same decision (tool, rule, subject) is written once in
//   ten minutes: an agent that tries `sudo` five times leaves one line, not five.
// - A cancel of another user's job (slice 29, hpc-job-list.ts) is written with `id` `hpc_cancel` and `target`
//   `other_user:job`. Never the job's id.
// - A request from a model the client config does not allow to use the HPC tools (F26, hpc-model-route.ts) is
//   written with `id` the agent's tool and `target` `model_not_allowed:<operation>`. Never the model or the address.
// - The deny list cannot be turned off, so `mode` is always `enforce`.
// - The recorder is not the HPC's alone (F28 slice 15): `surface` names another tool set's refusals
//   (`expedition`, expedition-level.ts), with the same line, the same coalescing and the same rule: never content.

import path from 'node:path'

import { POLICY_DECISIONS_FILE, PolicyDecisionLog } from './policy-decisions'

/** What is recorded of a refusal: the rule's word and what the rule is about. Never an argument or a path. */
export interface HpcRecordedRefusal {
  code: string
  /** The program a command's refusal names. Not recorded: the subject says what the rule is about. */
  program?: null | string
  subject: string
}

/** The agent's tools a refusal is recorded for: a command, a session's environment setup, a file, and a transfer. */
export type HpcRefusedTool =
  'hpc_cancel' | 'hpc_files' | 'hpc_jobs' | 'hpc_run' | 'hpc_session' | 'hpc_status' | 'hpc_submit' | 'hpc_transfer'

export type HpcRefusalRecorder<Tool extends string = HpcRefusedTool> = (tool: Tool, refusal: HpcRecordedRefusal) => void

export interface HpcRefusalRecorderOptions {
  /** `$HERMES_HOME/athena`: the policy-decisions file lives here. */
  athenaDir: string
  /** How long the same decision is not written again (default 10 min, the Guard's). */
  coalesceMs?: number
  log?: (line: string) => void
  now?: () => number
  /** The line's `surface` (default `hpc`; F28 slice 15: the Expedition tools record with `expedition`). */
  surface?: string
}

const COALESCE_MS = 600_000

/** More decisions than are remembered for coalescing; past it the old ones are dropped. */
const MAX_REMEMBERED = 500

export function hpcRefusalRecorder<Tool extends string = HpcRefusedTool>(
  options: HpcRefusalRecorderOptions
): HpcRefusalRecorder<Tool> {
  const now = options.now ?? Date.now
  const coalesceMs = options.coalesceMs ?? COALESCE_MS
  const written = new Map<string, number>()
  const surface = options.surface ?? 'hpc'

  // The file's own writer, with its coalescing off: it would take two rules of one tool for the same decision.
  const decisions = new PolicyDecisionLog({
    coalesceMs: 0,
    file: path.join(options.athenaDir, POLICY_DECISIONS_FILE),
    log: options.log,
    now
  })

  return (tool, refusal) => {
    const target = `${refusal.code}:${refusal.subject}`
    const key = `${tool}\u0000${target}`
    const at = now()
    const last = written.get(key)

    if (last !== undefined && at - last < coalesceMs) {
      return
    }

    if (decisions.record({ action: 'refused', id: tool, kind: 'tool', mode: 'enforce', surface, target })) {
      written.set(key, at)
    }

    if (written.size > MAX_REMEMBERED) {
      for (const [entry, when] of written) {
        if (at - when >= coalesceMs) {
          written.delete(entry)
        }
      }
    }
  }
}
