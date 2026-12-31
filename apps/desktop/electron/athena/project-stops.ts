// Athena's Project section (F39 slice 05): whether main asks the user before the agent cancels a job on the HPC or stops a
// run on Expedition, and the question. It asks at every level, in a chat of a project and in one main cannot place, and in
// any chat about a job of a ticket or of another chat of a project: what a project started is the user's to stop. What
// it asks and who answers is project-asks.ts. Everywhere else, and with row F39 off, the plugins' hooks ask as before.

import { readExpeditionKeptJobs } from './expedition-kept-jobs'
import { readHpcKeptJobs } from './hpc-jobs'
import type { ProjectQuestion } from './project-ask-types'
import type { ProjectAskRefusal, ProjectAsks } from './project-asks'
import type { ProjectRules } from './project-rules'
import { readProjectRuns } from './project-runs'

/** Where a job is from, as main wrote it down. */
interface From {
  chat?: null | string
  script?: string
  ticket?: boolean
}

export interface ProjectStopsOptions {
  /** `$HERMES_HOME/athena`. */
  athenaDir: string
  asks: Pick<ProjectAsks, 'ask' | 'waitMs'>
  rules: Pick<ProjectRules, 'forChat' | 'on' | 'shown'>
}

export class ProjectStops {
  constructor(private readonly options: ProjectStopsOptions) {}

  /** The job of the HPC a request names (also one task of an array): Athena's record of it, empty for another job. */
  hpcJob(jobId: string): From {
    const id = jobId.split('_')[0]
    const kept = readHpcKeptJobs(this.options.athenaDir).find(job => job.id === id)
    const run = readProjectRuns(this.options.athenaDir).find(one => one.jobId === id && one.place !== 'expedition')

    return { chat: kept?.session ?? run?.session, script: kept?.script ?? run?.script, ticket: Boolean(run?.project) }
  }

  expeditionJob(projectId: string, jobId: string): From {
    const kept = readExpeditionKeptJobs(this.options.athenaDir).find(job => job.id === jobId && job.projectId === projectId)

    const run = readProjectRuns(this.options.athenaDir).find(
      one => one.jobId === jobId && one.expedition?.projectId === projectId
    )

    return { chat: kept?.chat ?? run?.session, script: kept?.script ?? run?.script, ticket: Boolean(run?.project) }
  }

  /** Whether main asks. */
  needed(chat: null | string, { chat: from, ticket }: From): boolean {
    const { rules } = this.options

    return rules.on() && (rules.forChat(chat) !== null || Boolean(ticket) || (Boolean(from) && rules.forChat(from!) !== null))
  }

  /** Ask the user; null when they said yes. */
  async refused(
    question: Pick<ProjectQuestion, 'kind' | 'name' | 'subject'>,
    { script }: From,
    chat: null | string,
    { callMs, signal }: { callMs: number; signal: AbortSignal }
  ): Promise<null | ProjectAskRefusal> {
    const { asks, rules } = this.options
    const said = await asks.ask({ ...question, ...(script ? { from: script } : {}) }, rules.shown(chat), callMs, signal)

    return said === 'yes' ? null : said
  }

  /** How long a call that may ask can take, with the time the question waits. */
  deadlineMs(callMs: number): number {
    return callMs + (this.options.rules.on() ? this.options.asks.waitMs(callMs) : 0)
  }
}
