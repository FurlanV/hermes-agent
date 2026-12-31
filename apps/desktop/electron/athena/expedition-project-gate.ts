// Athena's Project section (F39 slice 05): the operations that write to Expedition, behind the level of the chat's Athena
// project.
//
// - Where the project does not let Athena write there, the answer is `project_level` with the project's name, before
//   anything else is looked at, and nothing is done.
// - Where Athena asks first, main asks the user itself (project-asks.ts) before each write, delete, restore and upload:
//   after the session's own checks, and not for a call that will be refused. The level and the session are looked at once
//   more after the yes. A job (`submit`) has its own dialog. The plugin's hook, which asks about the same call first, is
//   told `go`: the user is asked once.
// - A job that is refused because Athena may only suggest there is put on the project's page (F39 slice 18): `proposed`
//   says whether it is there. Nothing is created.
// - A chat that moved to a project with a higher level, and was not accepted there, has no session: that is its answer.
// - While the user has paused the project (F39 slice 11) nothing new starts: `project_paused`, for what `starts` work.
// - In a chat of no project main asks too while there is a project: a request can name another chat than the one it comes
//   from, so without that a chat at "Only suggests" could write as one of no project. With no project, and with row F39
//   off, an operation is as it was.

import { expeditionChatOf, type ExpeditionSocketCall } from './expedition-agent-session'
import type { ExpeditionSocketOp } from './expedition-socket'
import { hpcDeadlineOf } from './hpc-socket-types'
import type { ProjectAsks } from './project-asks'
import { type ProjectAnswer, projectAnswer } from './project-rule-types'
import type { ProjectRules } from './project-rules'

export interface ExpeditionProjectGateOptions {
  asks: Pick<ProjectAsks, 'ask' | 'waitMs'>
  rules: Pick<ProjectRules, 'any' | 'forChat' | 'on' | 'pausedIn' | 'shown'>
  /** The gate of the chat's session, for an operation that needs one. */
  session: (op: ExpeditionSocketOp) => ExpeditionSocketOp
  /** Put the job a refused call asked for on the project's page. Whether it is there. */
  suggest?: (args: Record<string, unknown>) => boolean
}

export function expeditionProjectGate(
  op: ExpeditionSocketOp,
  { asks, rules, session, suggest }: ExpeditionProjectGateOptions
): ExpeditionSocketOp {
  const behind = session(op)

  if (!op.writes) {
    return behind
  }

  const callMs = hpcDeadlineOf(op)

  const found = (args: Record<string, unknown>): { answer: ProjectAnswer; project: string } => {
    if (args.direction === 'download' && op.writes === 'upload') {
      return { answer: 'own', project: '' }
    }

    const rule = rules.forChat(expeditionChatOf(args))

    if (!rule) {
      // The request may name another chat than the one it comes from.
      return { answer: rules.any() ? 'asks' : 'own', project: '' }
    }

    return { answer: rule.moved ? 'own' : projectAnswer(rule.level, 'expedition'), project: rule.project?.name ?? '' }
  }

  const asking = session({
    ...op,
    run: async (args, call) => {
      const question = (await op.question?.(args, call)) ?? null

      if (!question) {
        return op.run(args, call)
      }

      const said = await asks.ask(question, rules.shown(expeditionChatOf(args)), callMs, call.signal)

      if (said !== 'yes') {
        return { status: said }
      }

      const { answer, project } = found(args)

      return answer === 'never' ? { project, status: 'project_level' } : behind.run(args, { signal: call.signal })
    }
  })

  return {
    ...behind,
    deadlineMs: () => callMs + (op.question && rules.on() ? asks.waitMs(callMs) : 0),
    run: async (args: Record<string, unknown>, call: ExpeditionSocketCall) => {
      const paused = op.starts ? rules.pausedIn(expeditionChatOf(args)) : null

      if (paused) {
        return { project: paused.name, status: 'project_paused' }
      }

      const { answer, project } = found(args)

      if (answer === 'never') {
        return { project, status: 'project_level', ...(op.suggests && suggest ? { proposed: suggest(args) } : {}) }
      }

      return answer === 'own' ? behind.run(args, call) : op.ask ? { status: 'go' } : asking.run(args, call)
    }
  }
}
