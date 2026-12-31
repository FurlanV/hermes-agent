/**
 * The job dialog of Expedition (F28 slice 30, design E).
 *
 * The agent proposes a job that runs a script in the session's project, and Electron main asks this window to show
 * it: the script, the agent's reason, and each value of the job in a field the user can change (its name, the
 * runtime, CPU and memory, GPUs, the arguments and a timeout), with the session's largest job and the user's quota
 * beside them, and Submit and Decline.
 *
 * - The choices are the workbench's own, read by main when the job was proposed: its CPU and memory profiles, its GPU
 *   profiles and its runtimes.
 * - Submit sends the values as the user left them to main (`answerExpeditionSubmit`), which checks them again and only
 *   then creates the job with them and starts its run. Decline, Escape and the dialog's X all answer Decline:
 *   nothing is created. A click outside the dialog does nothing, so a job is not turned down by accident.
 * - "Do not ask again in this chat for jobs of this size or smaller", not ticked: with it ticked, main creates later
 *   jobs of the same chat in this project, with the same runtime and no larger, with no dialog, until the app quits.
 * - Slice 46: it names the user's script as what runs, and says that Athena starts it through a small wrapper that
 *   keeps its output in `.athena/runs`, or, for a runtime the wrapper does not serve (it serves Python runtimes, for a
 *   `.py` or `.sh` script), that the job's output cannot be read from Athena. It follows the runtime chosen.
 * - Slice 31: "When it runs": a schedule (a cron line) with its time zone (`America/Toronto` unless the user changes
 *   it), or another job of the project this one runs after, never both. It says the schedule in plain words with the
 *   time zone ("every day at 02:00, America/Toronto time"), or the job by name, and that the job runs again by itself,
 *   without being asked. "Do not ask again" is not offered for such a job: the dialog opens for it every time.
 * - Slice 32: a request to run a job of the project again (`kind: 'run'`) shows the job, its last run's state and the
 *   new run's values, of which only the sizes can change: a run takes its job's sizes, so changed sizes are saved to
 *   the job, as it says. For a job Athena did not create it says so, and "Do not ask again" is not offered.
 * - Slice 33: a change to a job of the project (`kind: 'change'`) is the same form, with a "Changes" table above it
 *   that shows each changed field's old and new value as the user edits, the job's environment variables by name only
 *   (never a value; Athena does not change them), and, for a job Athena did not create, that it may be a pipeline
 *   others rely on. "Do not ask again" is never offered for a change. Nothing changes until Submit.
 * - It shows one request at a time, the oldest first, and says how many more are waiting.
 * - The dialog checks with main's own rules (`checkExpeditionJobValues`) only to say sooner what main would refuse.
 *   Nothing here is a credential, and the dialog has no key field. It looks like the HPC's job dialog (hpc-field.tsx).
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'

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

import { expeditionMaxGpu } from '../../../electron/athena/expedition-session-types'
import type { EXPEDITION_CHANGE_FIELDS } from '../../../electron/athena/expedition-submit-types'
import {
  checkExpeditionCron,
  checkExpeditionJobValues,
  checkExpeditionRunSizes,
  EXPEDITION_DEFAULT_TIMEZONE,
  expeditionJobChanges,
  type ExpeditionJobField,
  type ExpeditionJobProblem,
  type ExpeditionJobProblems,
  expeditionJobRepeats,
  expeditionJobSizeText,
  type ExpeditionJobValues,
  expeditionOutputKept,
  expeditionRepeatText,
  expeditionScheduleWords,
  type ExpeditionSubmitOptions
} from '../../../electron/athena/expedition-submit-types'

import { DialogChat } from './dialog-chat'
import { EXPEDITION_SESSION_DIALOG, SessionSelect } from './expedition-session-dialog'
import {
  $expeditionSubmitRequests,
  answerExpeditionSubmit,
  connectExpeditionSubmits,
  type ExpeditionSubmitRequest
} from './expedition-submit'
import { HpcField, HpcFieldGroup, HpcFieldRow } from './hpc-field'

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`

export const EXPEDITION_SUBMIT_DIALOG = {
  arguments: 'Arguments',
  argumentsHint: 'What the script is started with, as you would type it after its name. Empty for none.',
  cpuMemory: 'CPU and memory',
  cpuMemoryHint: "The choices are the workbench's profiles.",
  decline: 'Decline',
  dontAskAgain: 'Do not ask again in this chat for jobs of this size or smaller',
  dontAskAgainHint:
    'Until you quit Athena. A larger job, one with another runtime, or one in another chat or project, still asks.',
  failed: 'Athena could not take your answer. Try again.',
  gpu: 'GPUs',
  groupJob: 'Job',
  groupRun: 'How it runs',
  groupWhen: 'When it runs',
  intro: (project: string) => `Athena wants to run a job on the workbench, in the project ${project}.`,
  introTicket: (project: string) => `This job runs on the workbench, in the project ${project}. You started it from its ticket.`,
  introNote: 'Change what is not right. Nothing is created on the workbench until you press Submit.',
  more: (count: number) => (count === 1 ? '1 more job is waiting.' : `${count} more jobs are waiting.`),
  name: 'Name',
  nameHint: "The job's name on the workbench.",
  noRuntime: 'The workbench offers no runtime',
  otherScript: (script: string) =>
    `${script} is not the script you approved with the plan. Read it on the workbench before you press Submit.`,
  unconfirmed: (script: string) =>
    `Athena could not confirm that ${script} is the script you approved with the plan. Read it on the workbench before you press Submit.`,
  outputKept: (script: string) =>
    `Athena starts ${script} through a small wrapper it writes in .athena/runs, which keeps what the script prints so Athena can show the end of it. The job runs your script as it is.`,
  outputNotKept:
    "Athena cannot read this job's output: its runtime is not one Athena's wrapper serves (a Python runtime, for a .py or .sh script), so the workbench runs the script directly.",
  project: 'Project',
  overPlan: (minutes: number) =>
    `The plan gives this slice at most ${plural(minutes, 'minute')}. As it is now, the workbench lets this job run longer.`,
  plan: (minutes: number) => `The plan gives this slice at most ${plural(minutes, 'minute')}.`,
  once: 'It runs once now, and again only when someone starts it.',
  reason: 'Why',
  repeats: (when: string) => `This job runs again by itself, without being asked: ${when}.`,
  runsAfter: 'Runs after',
  runsAfterHint: 'Another job of this project: this job runs each time that one ends. Not with a schedule.',
  runsAfterNone: 'No job',
  runtime: 'Runtime',
  runtimeChoose: 'Choose a runtime',
  runtimeHint: 'What the script runs in on the workbench.',
  schedule: 'Schedule',
  scheduleHint:
    'A cron line: minute, hour, day of the month, month, day of the week. 0 2 * * * is every day at 02:00. Empty for none.',
  script: 'Script',
  slice: 'Slice',
  sliceName: (position: number, title: string) => `${position}. ${title}`,
  sessionLargest: (size: string) => `This session's largest job: ${size}.`,
  submit: 'Submit',
  ticket: 'Ticket',
  timeout: 'Timeout (minutes)',
  timeoutHint: 'The workbench stops a run that takes longer. Empty for none.',
  timezone: 'Time zone',
  timezoneHint: 'The time zone the schedule runs in, such as America/Toronto.',
  title: 'Run a job on the workbench'
} as const

/** Slice 33: what the dialog says for a change to a job of the project. */
export const EXPEDITION_CHANGE_DIALOG = {
  changes: 'Changes',
  environment: (names: string) =>
    `Environment variables, by name only: ${names}. Athena does not show their values and does not change them.`,
  field: {
    arguments: 'Arguments',
    cpu: 'CPU',
    gpu: 'GPUs',
    memory: 'Memory',
    name: 'Name',
    runs_after: 'Runs after',
    runtime: 'Runtime',
    schedule: 'Schedule',
    script: 'Script',
    timeout: 'Timeout',
    timezone: 'Time zone'
  },
  intro: (job: string, project: string) => `Athena wants to change the job ${job}, in the project ${project}.`,
  introNote: 'Each change shows its old and new value. Nothing changes on the workbench until you press Submit.',
  noChanges: 'As it is now, this changes nothing.',
  none: 'none',
  notAthena:
    'Athena did not create this job: it may be a pipeline others rely on, and a change applies to all its later runs. Check each change.',
  title: 'Change a job on the workbench'
} as const

type ChangeField = (typeof EXPEDITION_CHANGE_FIELDS)[number]

/** A value of a job in words, for the changes table. */
function changeText(
  field: ChangeField,
  value: ExpeditionJobValues[keyof ExpeditionJobValues] | string,
  options: ExpeditionSubmitOptions
): string {
  if (value === null || value === '') {
    return EXPEDITION_CHANGE_DIALOG.none
  }

  switch (field) {
    case 'cpu':
      return `${value} vCPU`

    case 'memory':
      return `${value} GiB`

    case 'gpu':
      return value === 0 ? 'no GPU' : `${value} GPU${value === 1 ? '' : 's'}`

    case 'timeout':
      return `${value} min`

    case 'runtime':
      return options.runtimes.find(runtime => runtime.id === value)?.label ?? String(value)

    case 'runs_after':
      return options.jobs?.find(job => job.id === value)?.name ?? String(value)
    case 'schedule': {
      const cron = checkExpeditionCron(value)

      return cron ? `${cron} (${expeditionScheduleWords(cron)})` : String(value)
    }

    default:
      return String(value)
  }
}

/** Slice 32: what the dialog says for a new run of a job of the project. */
export const EXPEDITION_RUN_DIALOG = {
  alsoRepeats: (when: string) => `This job also runs by itself, without being asked: ${when}.`,
  intro: (job: string, project: string) => `Athena wants to run the job ${job} again, in the project ${project}.`,
  introNote: 'Change the sizes if they are not right. Nothing runs on the workbench until you press Submit.',
  job: 'Job',
  jobName: (name: string, id: string) => `${name} (${id})`,
  lastRun: 'Last run',
  lastRunNone: 'None yet',
  lastRunState: (state: string, id: string) => `${state.replace(/_/g, ' ')} (run ${id})`,
  notAthena: 'Athena did not create this job, so it asks every time before it runs it.',
  now: (size: string) => `The job asks for ${size} now.`,
  sizesSaved:
    'A run takes its sizes from its job: sizes you change here are saved to the job, so its later runs use them too.',
  title: 'Run a job again on the workbench'
} as const

/** What the dialog says of a value main would refuse. */
export const EXPEDITION_SUBMIT_PROBLEMS: Readonly<
  Record<ExpeditionJobField, Partial<Record<ExpeditionJobProblem, string>>>
> = {
  arguments: {
    invalid: 'The arguments must be one line of text.',
    too_large: 'The arguments are too long.'
  },
  cpu: { invalid: 'Choose the CPU of the job.', too_large: 'That is more CPU than any job can ask for.' },
  gpu: {
    invalid: 'Choose how many GPUs the job asks for.',
    too_large: 'That is more GPUs than the workbench gives one job.'
  },
  memory: { invalid: 'Choose the memory of the job.', too_large: 'That is more memory than any job can ask for.' },
  name: { invalid: 'The name must be one line of at most 200 characters.', required: 'Give the job a name.' },
  runs_after: {
    both: 'A job runs on a schedule or after another job, not both. Empty one of them.',
    invalid: 'Choose a job of this project.',
    not_listed: 'That job is not offered. Choose another one.'
  },
  runtime: {
    invalid: 'That is not a runtime Athena can use.',
    not_listed: 'That runtime is not offered. Choose another one.',
    required: 'Choose a runtime.'
  },
  schedule: {
    invalid: 'The schedule is a cron line of five fields, such as 0 2 * * *, or empty for none.'
  },
  timeout: {
    invalid: 'The timeout is a whole number of minutes, or empty for none.',
    too_large: 'The timeout can be at most a week (10080 minutes).'
  },
  timezone: { invalid: 'That is not a time zone Athena knows. Write it as America/Toronto.' }
}

/** The value of the CPU and memory select for a pair. */
const sizeKey = (cpu: number, memory: number) => `${cpu}|${memory}`

interface Draft {
  arguments: string
  gpu: string
  name: string
  /** Slice 31: the job this one runs after, by id; '' for none. */
  runsAfter: string
  runtime: string
  schedule: string
  /** `<cpu>|<memory>`. */
  size: string
  timeout: string
  timezone: string
}

function SubmitForm({ request, waiting }: { request: ExpeditionSubmitRequest; waiting: number }) {
  const { options } = request

  const [draft, setDraft] = useState<Draft>(() => ({
    arguments: request.values.arguments,
    gpu: String(request.values.gpu),
    name: request.values.name,
    runsAfter: request.values.runs_after ?? '',
    runtime: request.values.runtime ?? '',
    schedule: request.values.schedule ?? '',
    size: sizeKey(request.values.cpu, request.values.memory),
    timeout: request.values.timeout === null ? '' : String(request.values.timeout),
    timezone: request.values.timezone || EXPEDITION_DEFAULT_TIMEZONE
  }))

  const [problems, setProblems] = useState<ExpeditionJobProblems>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [dontAskAgain, setDontAskAgain] = useState(false)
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

  const change = (field: keyof Draft, value: string) => {
    setFailed(false)
    setProblems({})
    setDraft(current => ({ ...current, [field]: value }))
  }

  const [cpu, memory] = draft.size.split('|').map(Number)

  const values = {
    arguments: draft.arguments,
    cpu,
    gpu: Number(draft.gpu),
    memory,
    name: draft.name,
    runs_after: draft.runsAfter === '' ? null : draft.runsAfter,
    runtime: draft.runtime === '' ? null : draft.runtime,
    schedule: draft.schedule.trim() === '' ? null : draft.schedule,
    timeout: draft.timeout.trim() === '' ? null : draft.timeout,
    timezone: draft.timezone
  }

  const refuse = (found: ExpeditionJobProblems) => {
    setProblems(found)
    setRefused(count => count + 1)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    const checked = checkExpeditionJobValues(values, options)

    if ('problems' in checked) {
      refuse(checked.problems)

      return
    }

    setBusy(true)
    setFailed(false)

    // The values as the user left them: main checks them again and creates the job with them.
    // "Do not ask again" never covers a job that runs again by itself (slice 31): the box is not shown for one.
    // Nor a change to a job (slice 33): the box is not shown for one.
    const result = await answerExpeditionSubmit({
      action: 'submit',
      dontAskAgain: dontAskAgain && !repeating && request.kind !== 'change',
      id: request.id,
      values
    })

    setBusy(false)

    if (!result) {
      setFailed(true)
    } else if (!result.ok && 'problems' in result) {
      refuse(result.problems)
    }
  }

  const problem = (field: ExpeditionJobField) => {
    const word = problems[field]

    return word ? EXPEDITION_SUBMIT_PROBLEMS[field][word] : undefined
  }

  const field = (name: 'arguments' | 'name' | 'schedule' | 'timeout' | 'timezone') => ({
    disabled: busy,
    name: `athena-expedition-submit-${name}`,
    onChange: (value: string) => change(name, value),
    problem: problem(name),
    problemTestId: `athena-expedition-submit-problem-${name}`,
    value: draft[name]
  })

  const maxGpu = expeditionMaxGpu(options)
  // Slice 31: whether the job runs again by itself, said in words while the user edits (a schedule must be a cron line).
  const jobs = options.jobs ?? []
  const schedule = values.schedule === null ? null : checkExpeditionCron(values.schedule)

  const repeats = expeditionRepeatText(
    { runs_after: values.runs_after, schedule, timezone: values.timezone.trim() || EXPEDITION_DEFAULT_TIMEZONE },
    jobs.find(job => job.id === values.runs_after)?.name
  )

  const repeating = values.schedule !== null || values.runs_after !== null
  // Slice 46: whether the runtime chosen lets Athena keep the run's output (its wrapper serves Python runtimes).
  const kept = expeditionOutputKept(options.runtimes, values.runtime, request.script)
  // The proposed size, when it is no profile of the workbench's: offered first, as proposed.
  const proposedSize = sizeKey(request.values.cpu, request.values.memory)
  const otherSize = !options.cpuProfiles.some(profile => sizeKey(profile.cpu, profile.memory) === proposedSize)

  // Slice 33: a change shows each changed field's old and new value, from the values as the user leaves them.
  const changing = request.kind === 'change' && request.job ? request.job : null
  const typed = checkExpeditionJobValues(values)
  const after = 'values' in typed ? typed.values : request.values

  const changes = changing
    ? expeditionJobChanges(changing.current, after, { after: request.script, before: changing.script }).map(name => ({
        after: changeText(name, name === 'script' ? request.script : after[name], options),
        before: changeText(name, name === 'script' ? changing.script : changing.current[name], options),
        name
      }))
    : []

  const facts = [
    ...(changing
      ? [
          {
            label: EXPEDITION_RUN_DIALOG.job,
            mono: false,
            testId: 'athena-expedition-submit-job',
            value: EXPEDITION_RUN_DIALOG.jobName(changing.name, changing.id)
          }
        ]
      : []),
    {
      label: EXPEDITION_SUBMIT_DIALOG.script,
      mono: true,
      testId: 'athena-expedition-submit-script',
      value: request.script
    },
    {
      label: EXPEDITION_SUBMIT_DIALOG.project,
      mono: false,
      testId: 'athena-expedition-submit-project',
      value: request.projectName
    },
    ...(request.slice
      ? [
          {
            label: EXPEDITION_SUBMIT_DIALOG.slice,
            mono: false,
            testId: 'athena-expedition-submit-slice',
            value: EXPEDITION_SUBMIT_DIALOG.sliceName(request.slice.position, request.slice.title)
          }
        ]
      : []),
    request.ticket === undefined
      ? {
          label: EXPEDITION_SUBMIT_DIALOG.reason,
          mono: false,
          testId: 'athena-expedition-submit-reason',
          value: request.reason
        }
      : {
          label: EXPEDITION_SUBMIT_DIALOG.ticket,
          mono: false,
          testId: 'athena-expedition-submit-ticket',
          value: request.ticket
        }
  ]

  // F39 slice 18: a job of a plan's slice, and one from a ticket, runs once.
  const once = request.ticket !== undefined || request.slice !== undefined
  const most = request.slice?.minutes || null
  const overPlan = most !== null && !(Number(values.timeout ?? 0) > 0 && Number(values.timeout) <= most)

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-testid="athena-expedition-submit-form"
      noValidate
      onSubmit={event => void submit(event)}
      ref={form}
    >
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{changing ? EXPEDITION_CHANGE_DIALOG.title : EXPEDITION_SUBMIT_DIALOG.title}</DialogTitle>
        <DialogDescription className="text-body text-(--ui-text-secondary)">
          {changing
            ? EXPEDITION_CHANGE_DIALOG.intro(changing.name, request.projectName)
            : request.ticket === undefined
              ? EXPEDITION_SUBMIT_DIALOG.intro(request.projectName)
              : EXPEDITION_SUBMIT_DIALOG.introTicket(request.projectName)}
          <DialogChat request={request} />
          <span className="block text-(--ui-text-tertiary)">
            {changing ? EXPEDITION_CHANGE_DIALOG.introNote : EXPEDITION_SUBMIT_DIALOG.introNote}
          </span>
        </DialogDescription>
      </DialogHeader>
      <div
        className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 pb-4"
        data-testid="athena-expedition-submit-body"
      >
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
        {changing ? (
          <>
            {changing.athena ? null : (
              <p
                className="max-w-prose text-label text-(--ui-text-secondary)"
                data-testid="athena-expedition-submit-not-athena"
              >
                {EXPEDITION_CHANGE_DIALOG.notAthena}
              </p>
            )}
            <div className="grid gap-1" data-testid="athena-expedition-submit-changes">
              <p className="text-label font-medium text-foreground">{EXPEDITION_CHANGE_DIALOG.changes}</p>
              {changes.length === 0 ? (
                <p className="text-label text-(--ui-text-secondary)">{EXPEDITION_CHANGE_DIALOG.noChanges}</p>
              ) : (
                <dl className="grid">
                  {changes.map(row => (
                    <div
                      className="grid gap-x-4 gap-y-0.5 border-(--ui-stroke-tertiary) py-1 not-first:border-t @md:grid-cols-[9rem_minmax(0,1fr)_minmax(0,1fr)]"
                      data-testid={`athena-expedition-submit-change-${row.name}`}
                      key={row.name}
                    >
                      <dt className="text-label text-(--ui-text-tertiary)">
                        {EXPEDITION_CHANGE_DIALOG.field[row.name]}
                      </dt>
                      <dd
                        className="min-w-0 break-all text-label text-(--ui-text-secondary) line-through"
                        data-athena-change="old"
                      >
                        {row.before}
                      </dd>
                      <dd className="min-w-0 break-all text-label text-foreground" data-athena-change="new">
                        {row.after}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
            {changing.environment && changing.environment.length > 0 ? (
              <p
                className="max-w-prose text-label text-(--ui-text-secondary)"
                data-testid="athena-expedition-submit-environment"
              >
                {EXPEDITION_CHANGE_DIALOG.environment(changing.environment.join(', '))}
              </p>
            ) : null}
          </>
        ) : (
          <p
            className="max-w-prose text-label text-(--ui-text-secondary)"
            data-athena-output={kept ? 'kept' : 'not_kept'}
            data-testid="athena-expedition-submit-output"
          >
            {kept ? EXPEDITION_SUBMIT_DIALOG.outputKept(request.script) : EXPEDITION_SUBMIT_DIALOG.outputNotKept}
          </p>
        )}
        <HpcFieldGroup title={EXPEDITION_SUBMIT_DIALOG.groupJob}>
          <HpcField
            {...field('name')}
            hint={EXPEDITION_SUBMIT_DIALOG.nameHint}
            label={EXPEDITION_SUBMIT_DIALOG.name}
            required
          />
          <SessionSelect
            disabled={busy || options.runtimes.length === 0}
            hint={EXPEDITION_SUBMIT_DIALOG.runtimeHint}
            label={EXPEDITION_SUBMIT_DIALOG.runtime}
            name="athena-expedition-submit-runtime"
            onChange={value => change('runtime', value)}
            problem={problem('runtime')}
            value={draft.runtime}
          >
            <option value="">
              {options.runtimes.length === 0
                ? EXPEDITION_SUBMIT_DIALOG.noRuntime
                : EXPEDITION_SUBMIT_DIALOG.runtimeChoose}
            </option>
            {options.runtimes.map(runtime => (
              <option key={runtime.id} value={runtime.id}>
                {runtime.label}
              </option>
            ))}
          </SessionSelect>
          <HpcFieldRow>
            <SessionSelect
              disabled={busy}
              hint={EXPEDITION_SUBMIT_DIALOG.cpuMemoryHint}
              label={EXPEDITION_SUBMIT_DIALOG.cpuMemory}
              name="athena-expedition-submit-size"
              onChange={value => change('size', value)}
              problem={problem('cpu') ?? problem('memory')}
              value={draft.size}
            >
              {otherSize ? (
                <option value={proposedSize}>
                  {EXPEDITION_SESSION_DIALOG.cpuMemoryOther(request.values.cpu, request.values.memory)}
                </option>
              ) : null}
              {options.cpuProfiles.map(profile => (
                <option key={sizeKey(profile.cpu, profile.memory)} value={sizeKey(profile.cpu, profile.memory)}>
                  {EXPEDITION_SESSION_DIALOG.cpuMemoryOption(profile.cpu, profile.memory)}
                </option>
              ))}
            </SessionSelect>
            <SessionSelect
              disabled={busy || maxGpu === 0}
              hint={
                options.gpuProfiles.length > 0
                  ? EXPEDITION_SESSION_DIALOG.gpuHint(
                      options.gpuProfiles
                        .map(gpu => EXPEDITION_SESSION_DIALOG.gpuProfile(gpu.label, gpu.maxGpu))
                        .join(', ')
                    )
                  : EXPEDITION_SESSION_DIALOG.gpuNoProfile
              }
              label={EXPEDITION_SUBMIT_DIALOG.gpu}
              name="athena-expedition-submit-gpu"
              onChange={value => change('gpu', value)}
              problem={problem('gpu')}
              value={draft.gpu}
            >
              {Array.from({ length: Math.max(maxGpu, request.values.gpu) + 1 }, (_unused, count) => (
                <option key={count} value={String(count)}>
                  {count === 0 ? EXPEDITION_SESSION_DIALOG.gpuNone : EXPEDITION_SESSION_DIALOG.gpuOption(count)}
                </option>
              ))}
            </SessionSelect>
          </HpcFieldRow>
          {request.ticket === undefined ? (
            <p
              className="max-w-prose text-label text-(--ui-text-secondary)"
              data-testid="athena-expedition-submit-session"
            >
              {EXPEDITION_SUBMIT_DIALOG.sessionLargest(expeditionJobSizeText(request.session))}
            </p>
          ) : null}
          <p className="max-w-prose text-label text-(--ui-text-secondary)" data-testid="athena-expedition-submit-quota">
            {options.quota ? EXPEDITION_SESSION_DIALOG.quota(options.quota) : EXPEDITION_SESSION_DIALOG.quotaUnknown}
          </p>
        </HpcFieldGroup>
        <HpcFieldGroup title={EXPEDITION_SUBMIT_DIALOG.groupRun}>
          <HpcField
            {...field('arguments')}
            hint={EXPEDITION_SUBMIT_DIALOG.argumentsHint}
            label={EXPEDITION_SUBMIT_DIALOG.arguments}
            mono
            optional
          />
          <HpcField
            {...field('timeout')}
            hint={EXPEDITION_SUBMIT_DIALOG.timeoutHint}
            label={EXPEDITION_SUBMIT_DIALOG.timeout}
            optional
            width="name"
          />
        </HpcFieldGroup>
        {once ? null : <HpcFieldGroup title={EXPEDITION_SUBMIT_DIALOG.groupWhen}>
          <HpcFieldRow>
            <HpcField
              {...field('schedule')}
              hint={EXPEDITION_SUBMIT_DIALOG.scheduleHint}
              label={EXPEDITION_SUBMIT_DIALOG.schedule}
              mono
              optional
              placeholder="0 2 * * *"
            />
            <HpcField
              {...field('timezone')}
              hint={EXPEDITION_SUBMIT_DIALOG.timezoneHint}
              label={EXPEDITION_SUBMIT_DIALOG.timezone}
              placeholder={EXPEDITION_DEFAULT_TIMEZONE}
            />
          </HpcFieldRow>
          <SessionSelect
            disabled={busy}
            hint={EXPEDITION_SUBMIT_DIALOG.runsAfterHint}
            label={EXPEDITION_SUBMIT_DIALOG.runsAfter}
            name="athena-expedition-submit-runs-after"
            onChange={value => change('runsAfter', value)}
            problem={problem('runs_after')}
            value={draft.runsAfter}
          >
            <option value="">{EXPEDITION_SUBMIT_DIALOG.runsAfterNone}</option>
            {jobs.map(job => (
              <option key={job.id} value={job.id}>
                {job.name}
              </option>
            ))}
          </SessionSelect>
          <p
            className="max-w-prose text-label text-(--ui-text-secondary)"
            data-athena-repeats={repeats ? 'yes' : 'no'}
            data-testid="athena-expedition-submit-repeats"
          >
            {repeats ? EXPEDITION_SUBMIT_DIALOG.repeats(repeats) : EXPEDITION_SUBMIT_DIALOG.once}
          </p>
        </HpcFieldGroup>}
        {repeating || changing || request.alwaysAsk ? null : (
          <label className="flex items-start gap-2 text-label text-foreground">
            <Checkbox
              checked={dontAskAgain}
              data-testid="athena-expedition-submit-dont-ask"
              disabled={busy}
              onCheckedChange={value => setDontAskAgain(value === true)}
            />
            <span className="grid gap-0.5">
              {EXPEDITION_SUBMIT_DIALOG.dontAskAgain}
              <span className="text-(--ui-text-tertiary)">{EXPEDITION_SUBMIT_DIALOG.dontAskAgainHint}</span>
            </span>
          </label>
        )}
      </div>
      <SubmitFooter busy={busy} failed={failed} id={request.id} waiting={waiting}>
        {request.slice?.otherScript || request.slice?.unconfirmed ? (
          <p
            className="text-label break-words text-(--status-warning)"
            data-testid="athena-expedition-submit-other-script"
            role="alert"
          >
            {EXPEDITION_SUBMIT_DIALOG[request.slice.otherScript ? 'otherScript' : 'unconfirmed'](request.script)}
          </p>
        ) : null}
        {most === null ? null : (
          <p
            className={overPlan ? 'text-label text-(--status-warning)' : 'text-label text-(--ui-text-secondary)'}
            data-testid="athena-expedition-submit-plan"
            role="status"
          >
            {overPlan ? EXPEDITION_SUBMIT_DIALOG.overPlan(most) : EXPEDITION_SUBMIT_DIALOG.plan(most)}
          </p>
        )}
      </SubmitFooter>
    </form>
  )
}

/** Slice 32: a new run of a job of the project; only its sizes can change. */
function RunForm({ request, waiting }: { request: ExpeditionSubmitRequest; waiting: number }) {
  const { options } = request
  const job = request.job!
  const [size, setSize] = useState(() => sizeKey(request.values.cpu, request.values.memory))
  const [gpu, setGpu] = useState(() => String(request.values.gpu))
  const [problems, setProblems] = useState<ExpeditionJobProblems>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [cpu, memory] = size.split('|').map(Number)
  const sizes = { cpu, gpu: Number(gpu), memory }
  // "Do not ask again" covers new runs of Athena's own jobs that do not run again by themselves.
  const offerDontAsk = !request.alwaysAsk && job.athena && !expeditionJobRepeats(job.current)
  const repeats = expeditionRepeatText(job.current)
  const maxGpu = expeditionMaxGpu(options)
  const currentSize = sizeKey(job.current.cpu, job.current.memory)
  const proposedSize = sizeKey(request.values.cpu, request.values.memory)

  const extraSizes = [...new Set([proposedSize, currentSize])].filter(
    key => !options.cpuProfiles.some(profile => sizeKey(profile.cpu, profile.memory) === key)
  )

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    const checked = checkExpeditionRunSizes(sizes, options)

    if ('problems' in checked) {
      setProblems(checked.problems)

      return
    }

    setBusy(true)
    setFailed(false)

    const result = await answerExpeditionSubmit({
      action: 'submit',
      dontAskAgain: dontAskAgain && offerDontAsk,
      id: request.id,
      values: { ...request.values, ...checked.sizes }
    })

    setBusy(false)

    if (!result) {
      setFailed(true)
    } else if (!result.ok && 'problems' in result) {
      setProblems(result.problems)
    }
  }

  const problem = (field: 'cpu' | 'gpu' | 'memory') => {
    const word = problems[field]

    return word ? EXPEDITION_SUBMIT_PROBLEMS[field][word] : undefined
  }

  const facts = [
    {
      label: EXPEDITION_RUN_DIALOG.job,
      mono: false,
      testId: 'job',
      value: EXPEDITION_RUN_DIALOG.jobName(job.name, job.id)
    },
    { label: EXPEDITION_SUBMIT_DIALOG.script, mono: true, testId: 'script', value: job.script },
    {
      label: EXPEDITION_RUN_DIALOG.lastRun,
      mono: false,
      testId: 'last-run',
      value: job.lastRun
        ? EXPEDITION_RUN_DIALOG.lastRunState(job.lastRun.state, job.lastRun.id)
        : EXPEDITION_RUN_DIALOG.lastRunNone
    },
    { label: EXPEDITION_SUBMIT_DIALOG.project, mono: false, testId: 'project', value: request.projectName },
    { label: EXPEDITION_SUBMIT_DIALOG.reason, mono: false, testId: 'reason', value: request.reason }
  ]

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-testid="athena-expedition-submit-form"
      noValidate
      onSubmit={event => void submit(event)}
    >
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{EXPEDITION_RUN_DIALOG.title}</DialogTitle>
        <DialogDescription className="text-body text-(--ui-text-secondary)">
          {EXPEDITION_RUN_DIALOG.intro(job.name, request.projectName)}
          <DialogChat request={request} />
          <span className="block text-(--ui-text-tertiary)">{EXPEDITION_RUN_DIALOG.introNote}</span>
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 pb-4">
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
                data-testid={`athena-expedition-submit-${testId}`}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {job.athena ? null : (
          <p
            className="max-w-prose text-label text-(--ui-text-secondary)"
            data-testid="athena-expedition-submit-not-athena"
          >
            {EXPEDITION_RUN_DIALOG.notAthena}
          </p>
        )}
        {repeats ? (
          <p className="max-w-prose text-label text-(--ui-text-secondary)" data-testid="athena-expedition-submit-repeats">
            {EXPEDITION_RUN_DIALOG.alsoRepeats(repeats)}
          </p>
        ) : null}
        <HpcFieldGroup title={EXPEDITION_SUBMIT_DIALOG.groupJob}>
          <HpcFieldRow>
            <SessionSelect
              disabled={busy}
              hint={EXPEDITION_SUBMIT_DIALOG.cpuMemoryHint}
              label={EXPEDITION_SUBMIT_DIALOG.cpuMemory}
              name="athena-expedition-submit-size"
              onChange={value => {
                setProblems({})
                setSize(value)
              }}
              problem={problem('cpu') ?? problem('memory')}
              value={size}
            >
              {extraSizes.map(key => {
                const [extraCpu = 0, extraMemory = 0] = key.split('|').map(Number)

                return (
                  <option key={key} value={key}>
                    {EXPEDITION_SESSION_DIALOG.cpuMemoryOther(extraCpu, extraMemory)}
                  </option>
                )
              })}
              {options.cpuProfiles.map(profile => (
                <option key={sizeKey(profile.cpu, profile.memory)} value={sizeKey(profile.cpu, profile.memory)}>
                  {EXPEDITION_SESSION_DIALOG.cpuMemoryOption(profile.cpu, profile.memory)}
                </option>
              ))}
            </SessionSelect>
            <SessionSelect
              disabled={busy || Math.max(maxGpu, job.current.gpu) === 0}
              label={EXPEDITION_SUBMIT_DIALOG.gpu}
              name="athena-expedition-submit-gpu"
              onChange={value => {
                setProblems({})
                setGpu(value)
              }}
              problem={problem('gpu')}
              value={gpu}
            >
              {Array.from({ length: Math.max(maxGpu, request.values.gpu, job.current.gpu) + 1 }, (_unused, count) => (
                <option key={count} value={String(count)}>
                  {count === 0 ? EXPEDITION_SESSION_DIALOG.gpuNone : EXPEDITION_SESSION_DIALOG.gpuOption(count)}
                </option>
              ))}
            </SessionSelect>
          </HpcFieldRow>
          <p className="max-w-prose text-label text-(--ui-text-secondary)" data-testid="athena-expedition-submit-now">
            {EXPEDITION_RUN_DIALOG.now(expeditionJobSizeText(job.current))} {EXPEDITION_RUN_DIALOG.sizesSaved}
          </p>
          <p className="max-w-prose text-label text-(--ui-text-secondary)" data-testid="athena-expedition-submit-session">
            {EXPEDITION_SUBMIT_DIALOG.sessionLargest(expeditionJobSizeText(request.session))}
          </p>
          <p className="max-w-prose text-label text-(--ui-text-secondary)" data-testid="athena-expedition-submit-quota">
            {options.quota ? EXPEDITION_SESSION_DIALOG.quota(options.quota) : EXPEDITION_SESSION_DIALOG.quotaUnknown}
          </p>
        </HpcFieldGroup>
        {offerDontAsk ? (
          <label className="flex items-start gap-2 text-label text-foreground">
            <Checkbox
              checked={dontAskAgain}
              data-testid="athena-expedition-submit-dont-ask"
              disabled={busy}
              onCheckedChange={value => setDontAskAgain(value === true)}
            />
            <span className="grid gap-0.5">
              {EXPEDITION_SUBMIT_DIALOG.dontAskAgain}
              <span className="text-(--ui-text-tertiary)">{EXPEDITION_SUBMIT_DIALOG.dontAskAgainHint}</span>
            </span>
          </label>
        ) : null}
      </div>
      <SubmitFooter busy={busy} failed={failed} id={request.id} waiting={waiting} />
    </form>
  )
}

/** Decline and Submit, an error, and how many more requests wait: the same for every kind of request. */
function SubmitFooter({
  busy,
  children,
  failed,
  id,
  waiting
}: {
  busy: boolean
  children?: ReactNode
  failed: boolean
  id: string
  waiting: number
}) {
  return (
    <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-5 py-3">
      {children}
      {failed ? (
        <p className="text-label text-destructive" data-testid="athena-expedition-submit-error" role="alert">
          {EXPEDITION_SUBMIT_DIALOG.failed}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p
          className="min-w-0 text-label text-(--ui-text-tertiary)"
          data-testid={waiting > 0 ? 'athena-expedition-submit-more' : undefined}
        >
          {waiting > 0 ? EXPEDITION_SUBMIT_DIALOG.more(waiting) : null}
        </p>
        <DialogFooter className="flex-row justify-end">
          <Button
            disabled={busy}
            onClick={() => void answerExpeditionSubmit({ action: 'decline', id })}
            type="button"
            variant="outline"
          >
            {EXPEDITION_SUBMIT_DIALOG.decline}
          </Button>
          <Button disabled={busy} type="submit">
            {EXPEDITION_SUBMIT_DIALOG.submit}
          </Button>
        </DialogFooter>
      </div>
    </div>
  )
}

/** Mounted once per window (src/app/contrib/wiring.tsx). Renders nothing until main has a request to show. */
export function AthenaExpeditionSubmitDialog() {
  const requests = useStore($expeditionSubmitRequests)
  const request = requests[0]

  useEffect(() => connectExpeditionSubmits(), [])

  return (
    <Dialog
      // Escape and the X: the user declined the job.
      onOpenChange={next => {
        if (!next && request) {
          void answerExpeditionSubmit({ action: 'decline', id: request.id })
        }
      }}
      open={Boolean(request)}
    >
      {request ? (
        <DialogContent
          // The fields scroll inside the dialog; the title and the buttons stay in view.
          bodyClassName="flex flex-col gap-0 overflow-hidden p-0"
          className="max-w-2xl"
          data-testid="athena-expedition-submit-dialog"
          // A click beside the dialog is not an answer.
          onInteractOutside={event => event.preventDefault()}
        >
          {/* Another request: the dialog starts from its values. Slice 32: a new run of a job has its own form. */}
          {request.kind === 'run' && request.job ? (
            <RunForm key={request.id} request={request} waiting={requests.length - 1} />
          ) : (
            <SubmitForm key={request.id} request={request} waiting={requests.length - 1} />
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
