/**
 * The decision a tool call was about (F39 slice 16), read from its result: `project_decide` answers with the question and
 * the answer once the user's words were found in the chat. Any other answer of it is no decision, and has no card. Pure.
 */

import { effectiveToolCall } from '@/lib/tool-media-renderers'

export interface DecisionCall {
  answer: string
  ask: string
  /** The user's message, by its key in the store. */
  message: string
  project: string
  /** The user's words that settled it, as the model gave them. */
  quote: string
  /** False: Athena may not save it by itself, and the card asks. */
  saved: boolean
  ticket: string
}

export const DECIDE_TOOL = 'project_decide'

type Fields = Record<string, unknown>

function fields(value: unknown): Fields {
  if (typeof value !== 'string') {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {}
  }

  try {
    return fields(JSON.parse(value) as unknown)
  } catch {
    // Not an answer of this tool.
    return {}
  }
}

export function decisionCallOf(part: { args?: unknown; result?: unknown; toolName?: string }): DecisionCall | null {
  if ((part.toolName !== DECIDE_TOOL && part.toolName !== 'tool_call') || !part.result) {
    return null
  }

  // A tool that the model had to look up first is called through the gateway's `tool_call`.
  const { args, toolName } = effectiveToolCall(part)
  const { answer, ask, message, project, saved, ticket } = toolName === DECIDE_TOOL ? fields(fields(part.result).decision) : {}

  return typeof answer === 'string' &&
    typeof ask === 'string' &&
    typeof message === 'string' &&
    typeof project === 'string' &&
    typeof ticket === 'string'
    ? { answer, ask, message, project, quote: String(fields(args).quote ?? ''), saved: saved === true, ticket }
    : null
}
