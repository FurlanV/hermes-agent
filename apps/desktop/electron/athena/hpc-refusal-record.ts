// Athena HPC cluster (F19 slice 21): where a command main refused on the cluster is recorded.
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
// - As in the Guard's lines (athena_guard/record.py), the same decision (tool, rule, subject) is written once in
//   ten minutes: an agent that tries `sudo` five times leaves one line, not five.
// - The deny list cannot be turned off, so `mode` is always `enforce`.

import path from 'node:path'

import type { HpcCommandRefusal } from './hpc-deny-list'
import { POLICY_DECISIONS_FILE, PolicyDecisionLog } from './policy-decisions'

/** The agent's tools a refusal is recorded for: a command, and a session's environment setup. */
export type HpcRefusedTool = 'hpc_run' | 'hpc_session'

export type HpcRefusalRecorder = (tool: HpcRefusedTool, refusal: HpcCommandRefusal) => void

export interface HpcRefusalRecorderOptions {
  /** `$HERMES_HOME/athena`: the policy-decisions file lives here. */
  athenaDir: string
  /** How long the same decision is not written again (default 10 min, the Guard's). */
  coalesceMs?: number
  log?: (line: string) => void
  now?: () => number
}

const COALESCE_MS = 600_000

/** More decisions than are remembered for coalescing; past it the old ones are dropped. */
const MAX_REMEMBERED = 500

export function hpcRefusalRecorder(options: HpcRefusalRecorderOptions): HpcRefusalRecorder {
  const now = options.now ?? Date.now
  const coalesceMs = options.coalesceMs ?? COALESCE_MS
  const written = new Map<string, number>()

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

    if (decisions.record({ action: 'refused', id: tool, kind: 'tool', mode: 'enforce', surface: 'hpc', target })) {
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
