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
 * - It shows one request at a time, the oldest first, and says how many more are waiting.
 * - The dialog checks with main's own rules (`checkExpeditionJobValues`) only to say sooner what main would refuse.
 *   Nothing here is a credential, and the dialog has no key field. It looks like the HPC's job dialog (hpc-field.tsx).
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, useEffect, useRef, useState } from 'react'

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
import {
  checkExpeditionJobValues,
  type ExpeditionJobField,
  type ExpeditionJobProblem,
  type ExpeditionJobProblems,
  expeditionJobSizeText,
  expeditionOutputKept
} from '../../../electron/athena/expedition-submit-types'

import { EXPEDITION_SESSION_DIALOG, SessionSelect } from './expedition-session-dialog'
import {
  $expeditionSubmitRequests,
  answerExpeditionSubmit,
  connectExpeditionSubmits,
  type ExpeditionSubmitRequest
} from './expedition-submit'
import { HpcField, HpcFieldGroup, HpcFieldRow } from './hpc-field'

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
  intro: (project: string) => `Athena wants to run a job on the workbench, in the project ${project}.`,
  introNote: 'Change what is not right. Nothing is created on the workbench until you press Submit.',
  more: (count: number) => (count === 1 ? '1 more job is waiting.' : `${count} more jobs are waiting.`),
  name: 'Name',
  nameHint: "The job's name on the workbench.",
  noRuntime: 'The workbench offers no runtime',
  outputKept: (script: string) =>
    `Athena starts ${script} through a small wrapper it writes in .athena/runs, which keeps what the script prints so Athena can show the end of it. The job runs your script as it is.`,
  outputNotKept:
    "Athena cannot read this job's output: its runtime is not one Athena's wrapper serves (a Python runtime, for a .py or .sh script), so the workbench runs the script directly.",
  project: 'Project',
  reason: 'Why',
  runtime: 'Runtime',
  runtimeChoose: 'Choose a runtime',
  runtimeHint: 'What the script runs in on the workbench.',
  script: 'Script',
  sessionLargest: (size: string) => `This session's largest job: ${size}.`,
  submit: 'Submit',
  timeout: 'Timeout (minutes)',
  timeoutHint: 'The workbench stops a run that takes longer. Empty for none.',
  title: 'Run a job on the workbench'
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
  runtime: {
    invalid: 'That is not a runtime Athena can use.',
    not_listed: 'That runtime is not offered. Choose another one.',
    required: 'Choose a runtime.'
  },
  timeout: {
    invalid: 'The timeout is a whole number of minutes, or empty for none.',
    too_large: 'The timeout can be at most a week (10080 minutes).'
  }
}

/** The value of the CPU and memory select for a pair. */
const sizeKey = (cpu: number, memory: number) => `${cpu}|${memory}`

interface Draft {
  arguments: string
  gpu: string
  name: string
  runtime: string
  /** `<cpu>|<memory>`. */
  size: string
  timeout: string
}

function SubmitForm({ request, waiting }: { request: ExpeditionSubmitRequest; waiting: number }) {
  const { options } = request

  const [draft, setDraft] = useState<Draft>(() => ({
    arguments: request.values.arguments,
    gpu: String(request.values.gpu),
    name: request.values.name,
    runtime: request.values.runtime ?? '',
    size: sizeKey(request.values.cpu, request.values.memory),
    timeout: request.values.timeout === null ? '' : String(request.values.timeout)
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
    runtime: draft.runtime === '' ? null : draft.runtime,
    timeout: draft.timeout.trim() === '' ? null : draft.timeout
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
    const result = await answerExpeditionSubmit({ action: 'submit', dontAskAgain, id: request.id, values })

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

  const field = (name: 'arguments' | 'name' | 'timeout') => ({
    disabled: busy,
    name: `athena-expedition-submit-${name}`,
    onChange: (value: string) => change(name, value),
    problem: problem(name),
    problemTestId: `athena-expedition-submit-problem-${name}`,
    value: draft[name]
  })

  const maxGpu = expeditionMaxGpu(options)
  // Slice 46: whether the runtime chosen lets Athena keep the run's output (its wrapper serves Python runtimes).
  const kept = expeditionOutputKept(options.runtimes, values.runtime, request.script)
  // The proposed size, when it is no profile of the workbench's: offered first, as proposed.
  const proposedSize = sizeKey(request.values.cpu, request.values.memory)
  const otherSize = !options.cpuProfiles.some(profile => sizeKey(profile.cpu, profile.memory) === proposedSize)

  const facts = [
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
    {
      label: EXPEDITION_SUBMIT_DIALOG.reason,
      mono: false,
      testId: 'athena-expedition-submit-reason',
      value: request.reason
    }
  ]

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-testid="athena-expedition-submit-form"
      noValidate
      onSubmit={event => void submit(event)}
      ref={form}
    >
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{EXPEDITION_SUBMIT_DIALOG.title}</DialogTitle>
        <DialogDescription className="text-[length:var(--conversation-text-font-size)] text-(--ui-text-secondary)">
          {EXPEDITION_SUBMIT_DIALOG.intro(request.projectName)}
          <span className="block text-(--ui-text-tertiary)">{EXPEDITION_SUBMIT_DIALOG.introNote}</span>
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
              <dt className="text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)">{label}</dt>
              <dd
                className={
                  mono
                    ? 'min-w-0 whitespace-pre-wrap break-all font-mono text-xs text-foreground'
                    : 'min-w-0 whitespace-pre-wrap text-xs text-foreground'
                }
                data-testid={testId}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <p
          className="max-w-prose text-xs text-(--ui-text-secondary)"
          data-athena-output={kept ? 'kept' : 'not_kept'}
          data-testid="athena-expedition-submit-output"
        >
          {kept ? EXPEDITION_SUBMIT_DIALOG.outputKept(request.script) : EXPEDITION_SUBMIT_DIALOG.outputNotKept}
        </p>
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
          <p className="max-w-prose text-xs text-(--ui-text-secondary)" data-testid="athena-expedition-submit-session">
            {EXPEDITION_SUBMIT_DIALOG.sessionLargest(expeditionJobSizeText(request.session))}
          </p>
          <p className="max-w-prose text-xs text-(--ui-text-secondary)" data-testid="athena-expedition-submit-quota">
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
        <label className="flex items-start gap-2 text-xs text-foreground">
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
      </div>
      <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-5 py-3">
        {failed ? (
          <p className="text-xs text-destructive" data-testid="athena-expedition-submit-error" role="alert">
            {EXPEDITION_SUBMIT_DIALOG.failed}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p
            className="min-w-0 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)"
            data-testid={waiting > 0 ? 'athena-expedition-submit-more' : undefined}
          >
            {waiting > 0 ? EXPEDITION_SUBMIT_DIALOG.more(waiting) : null}
          </p>
          <DialogFooter className="flex-row justify-end">
            <Button
              disabled={busy}
              onClick={() => void answerExpeditionSubmit({ action: 'decline', id: request.id })}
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
    </form>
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
          {/* Another request: the dialog starts from its values. */}
          <SubmitForm key={request.id} request={request} waiting={requests.length - 1} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
