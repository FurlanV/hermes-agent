/**
 * The job dialog of the HPC cluster (F19 slice 27, "Job resources").
 *
 * The agent proposes a job with what it needs and why, and Electron main asks this window to show it: the script,
 * where it runs, the agent's reason, and each number in a field the user can change, with Submit and Decline.
 *
 * - Submit sends the values as the user left them to main (`answerHpcJob`), which checks them again and submits the
 *   job with them. Decline, Escape and the dialog's X all answer Decline: nothing is submitted. A click outside the
 *   dialog does nothing, so a job is not turned down by accident.
 * - The dialog checks with main's own rules (`checkHpcJobValues`) only to say sooner what main would refuse, and to
 *   show what the numbers add up to as the user types: for an array, the tasks, how many at once, what they hold at
 *   the same time and the most CPU-hours.
 * - It gives no start time: the cluster's guess (`sbatch --test-only`) named months ahead for a ten-minute job on the
 *   real cluster (slice 07).
 * - It shows one request at a time, the oldest first, and says how many more are waiting.
 * - Nothing here is a credential, and the dialog has no password field.
 * - "Do not ask again in this chat for jobs of this size or smaller" (slice 33), not ticked: with it ticked, main
 *   submits later jobs of the same chat at or under these numbers, with the same account and partition, with no
 *   dialog, until the app quits.
 * - A workflow run (slice 28) is shown as its command, the file where the workflow sets its jobs' resources, and what
 *   the agent declared the run will submit at most: those numbers are not fields, because they live in the
 *   workflow's own files. It says that Athena does not check each job of the run, and has Submit and Decline only.
 * - The layout is the session dialog's (hpc-field.tsx).
 * - Local scratch (F23 slice 04): a field under the wall time, only when main offers it (`offersScratch`, row F23 on).
 *   Empty asks for none, which gets the cluster's small default. Without the offer the dialog is as before F23.
 * - The wall-time tier (F23 slice 07): with the cluster's tiers from main (`tiers`, row F23 on, read on this
 *   connection), one line under the wall time names the tier the time falls in, its longest time and how many of the
 *   user's jobs it runs at once, and follows the time as the user edits it. A time longer than every tier says so; an
 *   array with more tasks than the tier takes submitted from one user says the cluster will refuse it. Only for a job
 *   in the cluster's default partition (the partition field empty, or naming it): the tiers were seen only there. The
 *   line is part of the wall-time field's description, so a screen reader reads it with the field. Without tiers (row
 *   F23 off, the read failed or is not done, a workflow run) there is no line, as before F23.
 * - An earlier try of the same job may be running (`earlier`, F39 slice 02): said before anything else, as part of the
 *   dialog's description. Main opens the dialog for it also after "Do not ask again".
 * - The job of a slice of a plan (`slice`, F39 slice 11): which slice, the most it may use, and what is in the script,
 *   which Athena wrote. A job of more than that is told with the first Submit, and sent with a second one.
 * - The script has lines that Athena does not check (`otherLines`, F39 slice 17): whether Slurm reads them.
 * - Why Athena asks for a slice's job in a project where small jobs run without asking (`asksWhy`, F39 slice 17).
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LogView } from '@/components/ui/log-view'
import { cn } from '@/lib/utils'

import {
  checkHpcJobValues,
  hpcJobArray,
  type HpcJobField,
  hpcJobMemoryText,
  type HpcJobProblem,
  type HpcJobProblems,
  hpcJobTexts,
  hpcJobTime,
  hpcJobTimeText,
  hpcJobTotalsText,
  hpcWorkflowTotalsText
} from '../../../electron/athena/hpc-job-types'
import { hpcClusterTiersOf, hpcTierFor, hpcTiersHold, hpcTierTimeText } from '../../../electron/athena/hpc-tier-types'
import type { SliceOver } from '../../../electron/athena/project-slice-types'
import { mostWords, overWords, SLICE_TEXT } from '../projects/slice-words'
import { SMALL_WHY } from '../projects/small-words'

import { DialogChat } from './dialog-chat'
import { HpcCallout, HpcField, HpcFieldGroup, HpcFieldRow } from './hpc-field'
import { $hpcJobRequests, answerHpcJob, connectHpcJobs, type HpcJobRequest } from './hpc-job'
import { clockWords } from './job-time'

export const HPC_JOB_DIALOG = {
  account: 'Slurm account',
  accountHint: 'Leave empty for the session’s.',
  array: 'Array tasks',
  arrayHint: 'Slurm’s list, such as 0-99 or 1,3,5. Leave empty for one job.',
  arrayParallel: 'At once',
  arrayParallelHint: 'How many array tasks may run at the same time. Leave empty for no limit.',
  cpusPerTask: 'CPUs per task',
  decline: 'Decline',
  dontAskAgain: 'Do not ask again in this chat for jobs of this size or smaller',
  dontAskAgainHint: 'Until you quit Athena. A larger job, or one in another chat, still asks.',
  earlier: (at: string) =>
    `This chat submitted this job script before, at ${clockWords(at)}, and Athena does not know whether the HPC took it. That job may be waiting or running. If you submit now, it may run twice. Look at your jobs on the HPC page first.`,
  failed: 'Athena could not take your answer. Try again.',
  gpus: 'GPUs per node',
  groupArray: 'Array',
  groupResources: 'Resources',
  groupSlurm: 'Slurm',
  intro: 'Athena wants to submit this job on the HPC cluster.',
  introNote: 'Change any number that is not right. Nothing is submitted until you press Submit.',
  memory: 'Memory per node',
  memoryHint: 'Such as 16G or 500M.',
  linesRead:
    'Slurm also reads lines of this script that Athena does not check, such as #PBS or #SLURM lines, so the job may get more than the numbers here.',
  more: (count: number) => (count === 1 ? '1 more job is waiting.' : `${count} more jobs are waiting.`),
  partition: 'Slurm partition',
  partitionHint: 'Leave empty for the session’s.',
  reason: 'Why these numbers',
  scratch: 'Local scratch per node',
  scratchHint:
    'Such as 20G or 500M: the job’s own space on the node, exactly this size, gone when the job ends. Leave empty for the cluster’s small default. A large amount can mean a longer wait.',
  script: 'Job script',
  scriptText: 'What the script does',
  slice: 'Slice of the plan',
  submitAbove: 'Submit with more than the plan',
  startsIn: 'Runs from',
  submit: 'Submit',
  tasks: 'Tasks',
  tier: (name: string, longest: string, running: null | number) =>
    running === null
      ? `Tier ${name} (up to ${longest}): no limit on how many of your jobs run at once.`
      : `Tier ${name} (up to ${longest}): up to ${running} of your jobs run at once.`,
  tierBeyond: (name: string, longest: string) => `Longer than the cluster’s longest tier, ${name} (up to ${longest}).`,
  tierRefused: (submitted: number) =>
    `The cluster will refuse this array: this tier takes at most ${submitted} submitted jobs from you, and each task counts.`,
  time: 'Wall time',
  timeHint: 'Such as 2:00:00 or 1-12:00:00 (days-hours:minutes:seconds).',
  title: 'Submit a job on the HPC cluster',
  workflowCommand: 'Command',
  workflowConfig: 'Job settings in',
  workflowConfigNone: 'Not named by the agent',
  workflowDeclared: 'What the run will submit at most, as the agent declared it',
  workflowIntro: 'Athena wants to start a workflow run on the HPC cluster. The run submits jobs of its own.',
  workflowLargest: 'Largest job',
  workflowMaxJobs: 'Jobs at once',
  workflowNote:
    'Athena shows what the agent declared. It does not check each job of this run: the workflow’s settings and your Slurm account’s limits do. To change the numbers, decline and ask the agent to change the workflow’s settings. To stop the run later, ask the agent to interrupt it, then cancel its jobs.',
  workflowTitle: 'Start a workflow run on the HPC cluster',
  totals: 'In all',
  totalsUnknown: 'Correct the numbers to see what the job holds.'
} as const

/** What the dialog says of a value main would refuse. */
export const HPC_JOB_PROBLEMS: Readonly<Record<HpcJobProblem, string>> = {
  invalid: 'That is not a value Slurm takes here.',
  required: 'Enter a value.',
  too_large: 'That is far more than any job here can have.'
}

type Values = Record<HpcJobField, string>

/** The fields as main is sent them: without the scratch line when main did not offer it (F23 slice 04). */
function answered(values: Values, request: HpcJobRequest): Partial<Values> {
  if (request.offersScratch) {
    return values
  }

  const { scratch: _scratch, ...rest } = values

  return rest
}

function JobForm({ request, waiting }: { request: HpcJobRequest; waiting: number }) {
  const [values, setValues] = useState<Values>(() => hpcJobTexts(request.values))
  const [problems, setProblems] = useState<HpcJobProblems>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [dontAskAgain, setDontAskAgain] = useState(false)
  /** What of these values is more than the slice's worst case, as main said. */
  const [over, setOver] = useState<null | readonly SliceOver[]>(null)
  const form = useRef<HTMLFormElement>(null)
  const [refused, setRefused] = useState(0)

  // After a Submit that was refused, bring the first field with a problem into view and put the cursor in it.
  useEffect(() => {
    if (refused === 0) {
      return
    }

    const first = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')

    first?.scrollIntoView?.({ block: 'center' })
    first?.focus()
  }, [refused])

  // What the numbers add up to, as they stand in the fields.
  const totals = useMemo(() => {
    const checked = checkHpcJobValues(values)

    return 'values' in checked ? hpcJobTotalsText(checked.values) : null
  }, [values])

  // The wall-time tier (F23 slice 07): which one the time falls in, as the fields stand.
  const tier = useMemo(() => {
    const known = hpcClusterTiersOf(request.tiers)
    const seconds = hpcJobTime(values.time)

    if (!known || !hpcTiersHold(values.partition, known.defaultPartition) || typeof seconds !== 'number') {
      return null
    }

    const found = hpcTierFor(known.tiers, seconds)

    if (!found) {
      const longest = known.tiers.reduce((a, b) => (b.maxSeconds > a.maxSeconds ? b : a))

      return { beyond: true, text: HPC_JOB_DIALOG.tierBeyond(longest.name, hpcTierTimeText(longest.maxSeconds)) }
    }

    const array = hpcJobArray(values.array)
    const tasks = array !== null && typeof array === 'object' ? array.tasks : 0

    return {
      beyond: false,
      refused:
        found.maxSubmitted !== null && tasks > found.maxSubmitted
          ? HPC_JOB_DIALOG.tierRefused(found.maxSubmitted)
          : null,
      text: HPC_JOB_DIALOG.tier(found.name, hpcTierTimeText(found.maxSeconds), found.maxRunning)
    }
  }, [request.tiers, values.array, values.partition, values.time])

  const tierLine = tier ? (
    tier.beyond ? (
      <HpcCallout data-testid="athena-hpc-job-tier">{tier.text}</HpcCallout>
    ) : (
      <div className="grid gap-1.5">
        <p
          className="max-w-prose text-label leading-(--conversation-caption-line-height) text-foreground"
          data-testid="athena-hpc-job-tier"
        >
          {tier.text}
        </p>
        {tier.refused ? <HpcCallout data-testid="athena-hpc-job-tier-refused">{tier.refused}</HpcCallout> : null}
      </div>
    )
  ) : null

  const refuse = (found: HpcJobProblems) => {
    setProblems(found)
    setRefused(count => count + 1)
  }

  const change = (field: HpcJobField, value: string) => {
    setFailed(false)
    // It was said of the numbers before.
    setOver(null)
    setProblems(current => ({ ...current, [field]: undefined }))
    setValues(current => ({ ...current, [field]: value }))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    const checked = checkHpcJobValues(answered(values, request))

    if ('problems' in checked) {
      refuse(checked.problems)

      return
    }

    setBusy(true)
    setFailed(false)

    // The values as typed: main is the one that checks them and submits the job with them.
    const result = await answerHpcJob({
      action: 'submit',
      dontAskAgain,
      id: request.id,
      ...(over ? { overPlan: true as const } : {}),
      values: answered(values, request)
    })

    setBusy(false)

    if (!result) {
      setFailed(true)
    } else if (!result.ok && 'problems' in result) {
      refuse(result.problems)
    } else if (!result.ok && result.reason === 'over_plan') {
      setOver(result.over)
    }
  }

  const field = (name: HpcJobField) => ({
    disabled: busy,
    name: `athena-hpc-job-${name}`,
    onChange: (value: string) => change(name, value),
    problem: problems[name] && HPC_JOB_PROBLEMS[problems[name]],
    problemTestId: `athena-hpc-job-problem-${name}`,
    value: values[name]
  })

  const { slice } = request

  const facts = [
    ...(slice
      ? [
          {
            label: HPC_JOB_DIALOG.slice,
            mono: false,
            testId: 'athena-hpc-job-slice',
            value: `${slice.position}. ${slice.title}\n${mostWords(slice.most)}`
          }
        ]
      : []),
    { label: HPC_JOB_DIALOG.script, mono: true, testId: 'athena-hpc-job-script', value: request.script },
    { label: HPC_JOB_DIALOG.startsIn, mono: true, testId: 'athena-hpc-job-folder', value: request.workingDirectory },
    { label: HPC_JOB_DIALOG.reason, mono: false, testId: 'athena-hpc-job-reason', value: request.reason }
  ]

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-testid="athena-hpc-job-form"
      noValidate
      onSubmit={event => void submit(event)}
      ref={form}
    >
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{HPC_JOB_DIALOG.title}</DialogTitle>
        <DialogDescription asChild className="text-body text-(--ui-text-secondary)">
          <div>
            {HPC_JOB_DIALOG.intro}
            <DialogChat request={request} />
            <span className="block text-(--ui-text-tertiary)">{HPC_JOB_DIALOG.introNote}</span>
            {request.asksWhy ? (
              <p className="mt-3 text-(--status-warning)" data-testid="athena-hpc-job-asks">
                {SMALL_WHY[request.asksWhy]}
              </p>
            ) : null}
            {request.otherLines ? (
              <p
                className={cn('mt-3', request.otherLines === 'read' && 'text-(--status-warning)')}
                data-testid="athena-hpc-job-lines"
              >
                {request.otherLines === 'read' ? HPC_JOB_DIALOG.linesRead : SLICE_TEXT.linesIgnored}
              </p>
            ) : null}
            {request.earlier ? (
              <div className="mt-3">
                <HpcCallout data-testid="athena-hpc-job-earlier">{HPC_JOB_DIALOG.earlier(request.earlier)}</HpcCallout>
              </div>
            ) : null}
          </div>
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 pb-4" data-testid="athena-hpc-job-body">
        <dl className="grid">
          {facts.map(({ label, mono, testId, value }) => (
            <div
              className="grid gap-x-4 gap-y-0.5 border-(--ui-stroke-tertiary) py-1.5 not-first:border-t @md:grid-cols-[9rem_minmax(0,1fr)]"
              key={label}
            >
              <dt className="text-label text-(--ui-text-tertiary)">{label}</dt>
              <dd
                className={
                  mono
                    ? 'min-w-0 whitespace-pre-wrap break-all font-mono text-label text-foreground'
                    : 'min-w-0 whitespace-pre-wrap text-label text-foreground'
                }
                data-testid={testId}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {request.scriptText === undefined ? null : (
          <HpcFieldGroup title={HPC_JOB_DIALOG.scriptText}>
            <LogView
              aria-label={HPC_JOB_DIALOG.scriptText}
              className="max-h-56"
              data-testid="athena-hpc-job-script-text"
              role="group"
              tabIndex={0}
            >
              {request.scriptText}
            </LogView>
          </HpcFieldGroup>
        )}
        <HpcFieldGroup title={HPC_JOB_DIALOG.groupResources}>
          <HpcFieldRow>
            <HpcField {...field('tasks')} label={HPC_JOB_DIALOG.tasks} width="name" />
            <HpcField {...field('cpusPerTask')} label={HPC_JOB_DIALOG.cpusPerTask} width="name" />
          </HpcFieldRow>
          <HpcFieldRow>
            <HpcField {...field('memory')} hint={HPC_JOB_DIALOG.memoryHint} label={HPC_JOB_DIALOG.memory} width="name" />
            <HpcField {...field('gpus')} label={HPC_JOB_DIALOG.gpus} width="name" />
          </HpcFieldRow>
          <HpcField
            {...field('time')}
            callout={tierLine}
            hint={HPC_JOB_DIALOG.timeHint}
            label={HPC_JOB_DIALOG.time}
            mono
            width="name"
          />
          {request.offersScratch ? (
            <HpcField
              {...field('scratch')}
              hint={HPC_JOB_DIALOG.scratchHint}
              label={HPC_JOB_DIALOG.scratch}
              optional
              width="name"
            />
          ) : null}
        </HpcFieldGroup>
        <HpcFieldGroup title={HPC_JOB_DIALOG.groupArray}>
          <HpcFieldRow>
            <HpcField {...field('array')} hint={HPC_JOB_DIALOG.arrayHint} label={HPC_JOB_DIALOG.array} mono optional width="name" />
            <HpcField
              {...field('arrayParallel')}
              hint={HPC_JOB_DIALOG.arrayParallelHint}
              label={HPC_JOB_DIALOG.arrayParallel}
              optional
              width="name"
            />
          </HpcFieldRow>
        </HpcFieldGroup>
        <HpcFieldGroup title={HPC_JOB_DIALOG.groupSlurm}>
          <HpcFieldRow>
            <HpcField {...field('account')} hint={HPC_JOB_DIALOG.accountHint} label={HPC_JOB_DIALOG.account} optional width="name" />
            <HpcField
              {...field('partition')}
              hint={HPC_JOB_DIALOG.partitionHint}
              label={HPC_JOB_DIALOG.partition}
              optional
              width="name"
            />
          </HpcFieldRow>
        </HpcFieldGroup>
        <div className="grid gap-1 text-label" data-testid="athena-hpc-job-totals">
          <p className="font-medium text-foreground">
            {HPC_JOB_DIALOG.totals}: <span className="font-normal">{totals ?? HPC_JOB_DIALOG.totalsUnknown}</span>
          </p>
        </div>
        {request.alwaysAsk ? null : (
          <label className="flex items-start gap-2 text-label text-foreground">
            <Checkbox
              checked={dontAskAgain}
              data-testid="athena-hpc-job-dont-ask"
              disabled={busy}
              onCheckedChange={value => setDontAskAgain(value === true)}
            />
            <span className="grid gap-0.5">
              {HPC_JOB_DIALOG.dontAskAgain}
              <span className="text-(--ui-text-tertiary)">{HPC_JOB_DIALOG.dontAskAgainHint}</span>
            </span>
          </label>
        )}
      </div>
      <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-5 py-3">
        {failed ? (
          <p className="text-label text-destructive" data-testid="athena-hpc-job-error" role="alert">
            {HPC_JOB_DIALOG.failed}
          </p>
        ) : null}
        {over && slice ? (
          <p className="max-w-prose text-label text-(--status-warning)" data-testid="athena-hpc-job-over" role="alert">
            {overWords(over, slice.most)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p
            className="min-w-0 text-label text-(--ui-text-tertiary)"
            data-testid={waiting > 0 ? 'athena-hpc-job-more' : undefined}
          >
            {waiting > 0 ? HPC_JOB_DIALOG.more(waiting) : null}
          </p>
          <DialogFooter className="flex-row justify-end">
            <Button
              disabled={busy}
              onClick={() => void answerHpcJob({ action: 'decline', id: request.id })}
              type="button"
              variant="outline"
            >
              {HPC_JOB_DIALOG.decline}
            </Button>
            <Button disabled={busy} type="submit">
              {over ? HPC_JOB_DIALOG.submitAbove : HPC_JOB_DIALOG.submit}
            </Button>
          </DialogFooter>
        </div>
      </div>
    </form>
  )
}

/** A workflow run (slice 28): what the agent declared, read-only, with Submit and Decline. */
function WorkflowForm({ request, waiting }: { request: HpcJobRequest; waiting: number }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const run = request.workflow!
  const { values } = request

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    setBusy(true)
    setFailed(false)

    const result = await answerHpcJob({ action: 'submit', id: request.id, values: hpcJobTexts(values) })

    setBusy(false)

    if (!result) {
      setFailed(true)
    }
  }

  const largest = [
    `${values.tasks * values.cpusPerTask} CPU${values.tasks * values.cpusPerTask === 1 ? '' : 's'}`,
    `${hpcJobMemoryText(values.memoryMb)} of memory`,
    ...(values.gpus > 0 ? [`${values.gpus} GPU${values.gpus === 1 ? '' : 's'}`] : []),
    `up to ${hpcJobTimeText(values.timeSeconds)}`
  ].join(', ')

  const facts = [
    { label: HPC_JOB_DIALOG.workflowCommand, mono: true, testId: 'athena-hpc-job-command', value: run.command },
    { label: HPC_JOB_DIALOG.startsIn, mono: true, testId: 'athena-hpc-job-folder', value: request.workingDirectory },
    {
      label: HPC_JOB_DIALOG.workflowConfig,
      mono: run.configFile !== null,
      testId: 'athena-hpc-job-config',
      value: run.configFile ?? HPC_JOB_DIALOG.workflowConfigNone
    },
    { label: HPC_JOB_DIALOG.reason, mono: false, testId: 'athena-hpc-job-reason', value: request.reason }
  ]

  const declared = [
    { label: HPC_JOB_DIALOG.workflowMaxJobs, testId: 'athena-hpc-job-max-jobs', value: String(run.maxJobs) },
    { label: HPC_JOB_DIALOG.workflowLargest, testId: 'athena-hpc-job-largest', value: largest },
    ...(values.account ? [{ label: HPC_JOB_DIALOG.account, testId: 'athena-hpc-job-account', value: values.account }] : []),
    ...(values.partition
      ? [{ label: HPC_JOB_DIALOG.partition, testId: 'athena-hpc-job-partition', value: values.partition }]
      : [])
  ]

  const rows = (items: { label: string; mono?: boolean; testId: string; value: string }[]) => (
    <dl className="grid">
      {items.map(({ label, mono, testId, value }) => (
        <div
          className="grid gap-x-4 gap-y-0.5 border-(--ui-stroke-tertiary) py-1.5 not-first:border-t @md:grid-cols-[9rem_minmax(0,1fr)]"
          key={label}
        >
          <dt className="text-label text-(--ui-text-tertiary)">{label}</dt>
          <dd
            className={
              mono
                ? 'min-w-0 whitespace-pre-wrap break-all font-mono text-label text-foreground'
                : 'min-w-0 whitespace-pre-wrap text-label text-foreground'
            }
            data-testid={testId}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  )

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-testid="athena-hpc-job-form"
      noValidate
      onSubmit={event => void submit(event)}
    >
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{HPC_JOB_DIALOG.workflowTitle}</DialogTitle>
        <DialogDescription className="text-body text-(--ui-text-secondary)">
          {HPC_JOB_DIALOG.workflowIntro}
          <DialogChat request={request} />
          <span className="block text-(--ui-text-tertiary)">{HPC_JOB_DIALOG.introNote}</span>
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 pb-4" data-testid="athena-hpc-job-body">
        {rows(facts)}
        <HpcFieldGroup title={HPC_JOB_DIALOG.workflowDeclared}>{rows(declared)}</HpcFieldGroup>
        <div className="grid gap-1 text-label" data-testid="athena-hpc-job-totals">
          <p className="font-medium text-foreground">
            {HPC_JOB_DIALOG.totals}: <span className="font-normal">{hpcWorkflowTotalsText(values, run.maxJobs)}</span>
          </p>
        </div>
        <HpcCallout data-testid="athena-hpc-job-workflow-note">{HPC_JOB_DIALOG.workflowNote}</HpcCallout>
      </div>
      <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-5 py-3">
        {failed ? (
          <p className="text-label text-destructive" data-testid="athena-hpc-job-error" role="alert">
            {HPC_JOB_DIALOG.failed}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p
            className="min-w-0 text-label text-(--ui-text-tertiary)"
            data-testid={waiting > 0 ? 'athena-hpc-job-more' : undefined}
          >
            {waiting > 0 ? HPC_JOB_DIALOG.more(waiting) : null}
          </p>
          <DialogFooter className="flex-row justify-end">
            <Button
              disabled={busy}
              onClick={() => void answerHpcJob({ action: 'decline', id: request.id })}
              type="button"
              variant="outline"
            >
              {HPC_JOB_DIALOG.decline}
            </Button>
            <Button disabled={busy} type="submit">
              {HPC_JOB_DIALOG.submit}
            </Button>
          </DialogFooter>
        </div>
      </div>
    </form>
  )
}

/** Mounted once per window (src/app/contrib/wiring.tsx). Renders nothing until main has a job to show. */
export function AthenaHpcJobDialog() {
  const requests = useStore($hpcJobRequests)
  const request = requests[0]

  useEffect(() => connectHpcJobs(), [])

  return (
    <Dialog
      // Escape and the X: the user declined the job.
      onOpenChange={next => {
        if (!next && request) {
          void answerHpcJob({ action: 'decline', id: request.id })
        }
      }}
      open={Boolean(request)}
    >
      {request ? (
        <DialogContent
          bodyClassName="flex flex-col gap-0 overflow-hidden p-0"
          className="max-w-2xl"
          data-testid="athena-hpc-job-dialog"
          // A click beside the dialog is not an answer.
          onInteractOutside={event => event.preventDefault()}
        >
          {/* Another request: the dialog starts from its values. */}
          {request.workflow ? (
            <WorkflowForm key={request.id} request={request} waiting={requests.length - 1} />
          ) : (
            <JobForm key={request.id} request={request} waiting={requests.length - 1} />
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
