/**
 * The session dialog of Expedition (F28 slice 21, design D).
 *
 * Before the agent works in a project of the workbench in a chat, it proposes a session, and Electron main asks this
 * window to show it: the project, and the largest job the agent may propose there (CPU and memory, GPUs), with the
 * runtime its jobs use, each in a field the user can change, with Accept and Cancel.
 *
 * - The choices are the workbench's own, read by main when the session was proposed: the projects the user can see,
 *   with the user's permission in each; the CPU and memory profiles; the GPU profiles; the runtimes. The user's quota
 *   is shown beside the sizes. The dialog says what the user's permission allows: in a project the user may only
 *   read, the session is read-only, whatever Athena's level is.
 * - At its top, in both its forms, the dialog names the models that what the agent reads may go to (the config's
 *   `expedition.allowed_models`, expedition-model-note.tsx).
 * - Accept sends the values as the user left them to main (`answerExpeditionSession`), which checks them again and only
 *   then lets the session take effect. Cancel, Escape and the dialog's X all answer Cancel: nothing takes effect. A
 *   click outside the dialog does nothing, so a session is not turned down by accident.
 * - A request main marks `sameAsLast` (the values last accepted in this project, proposed again in a new chat) opens as
 *   a short list, "Same as last time", with Use and Edit. Use accepts the values as they are; Edit shows the fields.
 * - It shows one request at a time, the oldest first, and says how many more are waiting.
 * - The dialog checks with main's own rules (`checkExpeditionSessionValues`) only to say sooner what main would refuse.
 *   Nothing here is a credential, and the dialog has no key field. It looks like the HPC's (hpc-field.tsx).
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { controlVariants } from '@/components/ui/control'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

import {
  checkExpeditionSessionValues,
  expeditionMaxGpu,
  type ExpeditionPermission,
  type ExpeditionQuota,
  type ExpeditionSessionField,
  type ExpeditionSessionOptions,
  type ExpeditionSessionProblem,
  type ExpeditionSessionProblems,
  type ExpeditionSessionValues
} from '../../../electron/athena/expedition-session-types'

import { ExpeditionReadSentence } from './expedition-model-note'
import {
  $expeditionSessionRequests,
  answerExpeditionSession,
  connectExpeditionSessions,
  type ExpeditionSessionRequest
} from './expedition-session'
import { HpcCallout, HpcFieldGroup, HpcFieldRow } from './hpc-field'
import { SessionProjectNote } from './session-project-note'

export const EXPEDITION_SESSION_DIALOG = {
  accept: 'Accept',
  anyRuntime: 'Any: the agent proposes one for each job',
  cancel: 'Cancel',
  cpuMemory: 'CPU and memory',
  cpuMemoryHint: "The most CPU and memory one job may ask for. The choices are the workbench's profiles.",
  cpuMemoryOption: (cpu: number, memory: number) => `${cpu} vCPU · ${memory} GiB memory`,
  cpuMemoryOther: (cpu: number, memory: number) => `${cpu} vCPU · ${memory} GiB memory (proposed)`,
  edit: 'Edit',
  failed: 'Athena could not take your answer. Try again.',
  gpu: 'GPUs',
  gpuHint: (profiles: string) => `The most GPUs one job may ask for. GPU profiles: ${profiles}.`,
  gpuNone: 'None',
  gpuNoProfile: 'The workbench offers no GPU profile, so a job can ask for none.',
  gpuOption: (count: number) => (count === 1 ? '1 GPU' : `${count} GPUs`),
  gpuProfile: (label: string, max: number) => `${label} (up to ${max} per job)`,
  groupJob: 'Largest job',
  groupProject: 'Project',
  intro: 'Athena wants to work on the workbench in this chat, in this project.',
  introNote: 'Change what is not right. Nothing is done on the workbench until you accept.',
  memoryUnit: 'GiB',
  more: (count: number) => (count === 1 ? '1 more chat is waiting.' : `${count} more chats are waiting.`),
  permission: 'Your permission',
  permissions: {
    none: 'You may not read this project.',
    operator: 'You may only start and stop the jobs of this project: the agent cannot change its files or jobs here.',
    read: 'You may only read this project: this session is read-only, and the agent cannot change anything in it.',
    write: 'You may change the files and jobs of this project.'
  } satisfies Record<ExpeditionPermission, string>,
  permissionWords: {
    none: 'no access',
    operator: 'start and stop jobs',
    read: 'read only',
    write: 'write'
  } satisfies Record<ExpeditionPermission, string>,
  project: 'Project',
  projectsCut: 'Only the first projects you can see are listed.',
  quota: (quota: ExpeditionQuota) => {
    const part = (values: ExpeditionQuota['configured']) =>
      [
        values.cpu === null ? null : `${values.cpu} vCPU`,
        values.memory === null ? null : `${values.memory} GiB memory`,
        values.gpu === null ? null : `${values.gpu} GPU`
      ]
        .filter(Boolean)
        .join(', ')

    const configured = part(quota.configured)
    const used = part(quota.usage)

    return `Your quota on the workbench: ${configured || 'not set'}${used ? ` (in use now: ${used})` : ''}.`
  },
  quotaUnknown: 'The workbench did not say your quota.',
  runtime: 'Runtime',
  runtimeHint: "The runtime the agent's jobs use in this session.",
  sameAsLast: 'Same as last time',
  sameIntro: 'Athena wants to work on the workbench in this chat. Nothing is done on the workbench until you accept.',
  summaryJob: (values: ExpeditionSessionValues) =>
    `${values.cpu} vCPU · ${values.memory} GiB memory · ${values.gpu === 0 ? 'no GPU' : EXPEDITION_SESSION_DIALOG.gpuOption(values.gpu)}`,
  title: 'Start an Expedition session',
  use: 'Use'
} as const

/** What the dialog says of a value main would refuse. */
export const EXPEDITION_SESSION_PROBLEMS: Readonly<
  Record<ExpeditionSessionField, Partial<Record<ExpeditionSessionProblem, string>>>
> = {
  cpu: { invalid: 'Choose the CPU of the largest job.', too_large: 'That is more CPU than any job can ask for.' },
  gpu: {
    invalid: 'Choose how many GPUs the largest job may ask for.',
    too_large: 'That is more GPUs than the workbench gives one job.'
  },
  memory: {
    invalid: 'Choose the memory of the largest job.',
    too_large: 'That is more memory than any job can ask for.'
  },
  projectId: {
    invalid: 'That is not a project Athena can use.',
    no_access: 'You may not read that project. Choose another one.',
    not_listed: 'That project is not one you can see. Choose another one.',
    required: 'Choose a project.'
  },
  runtime: {
    invalid: 'That is not a runtime Athena can use.',
    not_listed: 'That runtime is not offered. Choose another one.'
  }
}

/**
 * A select of the dialog: the label above, a problem directly under it, then the hint (hpc-field.tsx's layout). The
 * job dialog (slice 30, expedition-submit-dialog.tsx) uses it too: a problem's test id is the field's name with
 * `-problem-` after its dialog's part (`athena-expedition-session-problem-projectId`).
 */
export function SessionSelect({
  children,
  disabled,
  hint,
  label,
  name,
  onChange,
  problem,
  value
}: {
  children: ReactNode
  disabled?: boolean
  hint?: ReactNode
  label: string
  name: string
  onChange: (value: string) => void
  problem?: string
  value: string
}) {
  const id = useId()
  const describedBy = [problem ? `${id}-problem` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ')

  return (
    <div className="grid min-w-0 content-start justify-items-start gap-1.5" data-athena-expedition-field={name}>
      <label
        className="text-body font-medium leading-4 text-foreground"
        htmlFor={id}
      >
        {label}
      </label>
      <select
        aria-describedby={describedBy || undefined}
        aria-invalid={problem ? true : undefined}
        className={cn(
          controlVariants(),
          'not-focus:not-aria-invalid:border-(--ui-stroke-secondary)! bg-(--ui-chat-surface-background)! w-full max-w-[24rem]'
        )}
        disabled={disabled}
        id={id}
        name={name}
        onChange={event => onChange(event.target.value)}
        value={value}
      >
        {children}
      </select>
      {problem ? (
        <p
          className="text-label leading-4 text-destructive"
          data-testid={name.replace(/^(athena-expedition-[a-z]+)-/, '$1-problem-')}
          id={`${id}-problem`}
          role="alert"
        >
          {problem}
        </p>
      ) : null}
      {hint ? (
        <p
          className="max-w-prose text-label leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)"
          id={`${id}-hint`}
        >
          {hint}
        </p>
      ) : null}
    </div>
  )
}

/** The value of the CPU and memory select for a pair. */
const sizeKey = (cpu: number, memory: number) => `${cpu}|${memory}`

/** The project a request names, from its options. */
const projectOf = (options: ExpeditionSessionOptions, id: string) => options.projects.find(project => project.id === id)

/** The session as a short list, one value a line, for "Same as last time". */
export function expeditionSessionSummaryRows(request: ExpeditionSessionRequest): { label: string; value: string }[] {
  const { options, values } = request
  const project = projectOf(options, values.projectId)
  const runtime = options.runtimes.find(entry => entry.id === values.runtime)

  return [
    { label: EXPEDITION_SESSION_DIALOG.project, value: project?.name ?? values.projectId },
    {
      label: EXPEDITION_SESSION_DIALOG.permission,
      value: project ? EXPEDITION_SESSION_DIALOG.permissionWords[project.permission] : ''
    },
    { label: EXPEDITION_SESSION_DIALOG.groupJob, value: EXPEDITION_SESSION_DIALOG.summaryJob(values) },
    {
      label: EXPEDITION_SESSION_DIALOG.runtime,
      value: values.runtime === null ? EXPEDITION_SESSION_DIALOG.anyRuntime : (runtime?.label ?? values.runtime)
    }
  ]
}

/** What both forms share: the title and the sentence at the top, the models note, the body, and the buttons. */
function SessionFrame({
  body,
  buttons,
  failed,
  intro,
  note,
  request,
  waiting
}: {
  body: ReactNode
  buttons: ReactNode
  failed: boolean
  intro: string
  note?: string
  request: ExpeditionSessionRequest
  waiting: number
}) {
  return (
    <>
      <DialogHeader className="px-5 pb-4 pr-10 pt-4">
        <DialogTitle>{EXPEDITION_SESSION_DIALOG.title}</DialogTitle>
        <DialogDescription className="text-body text-(--ui-text-secondary)">
          {intro}
          {note ? <span className="block text-(--ui-text-tertiary)">{note}</span> : null}
          <SessionProjectNote request={request} testId="athena-expedition-session-project" />
        </DialogDescription>
      </DialogHeader>
      <div
        className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-5 pb-4"
        data-testid="athena-expedition-session-body"
      >
        {/* The models what the agent reads may go to, from the config. */}
        <HpcCallout data-testid="athena-expedition-session-read-warning">
          <ExpeditionReadSentence />
        </HpcCallout>
        {body}
      </div>
      <div className="grid gap-2 border-t border-(--ui-stroke-tertiary) px-5 py-3">
        {failed ? (
          <p className="text-label text-destructive" data-testid="athena-expedition-session-error" role="alert">
            {EXPEDITION_SESSION_DIALOG.failed}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p
            className="min-w-0 text-label text-(--ui-text-tertiary)"
            data-testid={waiting > 0 ? 'athena-expedition-session-more' : undefined}
          >
            {waiting > 0 ? EXPEDITION_SESSION_DIALOG.more(waiting) : null}
          </p>
          <DialogFooter className="flex-row justify-end">{buttons}</DialogFooter>
        </div>
      </div>
    </>
  )
}

/** The short dialog: the session accepted last time in this project, with Use and Edit. */
function SameAsLast({
  onEdit,
  request,
  waiting
}: {
  onEdit: () => void
  request: ExpeditionSessionRequest
  waiting: number
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function use() {
    setBusy(true)
    setFailed(false)

    const result = await answerExpeditionSession({ action: 'accept', id: request.id, values: request.values })

    setBusy(false)

    if (!result) {
      setFailed(true)
    } else if (!result.ok && 'problems' in result) {
      // Main no longer takes what it kept (the workbench changed): the fields say what is wrong.
      onEdit()
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="athena-expedition-session-same">
      <SessionFrame
        body={
          <HpcFieldGroup className="gap-0 py-2" title={EXPEDITION_SESSION_DIALOG.sameAsLast}>
            <dl className="grid" data-testid="athena-expedition-session-summary">
              {expeditionSessionSummaryRows(request).map(({ label, value }) => (
                <div
                  className="grid gap-x-4 gap-y-0.5 border-(--ui-stroke-tertiary) py-1.5 not-first:border-t @md:grid-cols-[9rem_minmax(0,1fr)]"
                  key={label}
                >
                  <dt className="text-label text-(--ui-text-tertiary)">
                    {label}
                  </dt>
                  <dd className="min-w-0 break-all text-label text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
          </HpcFieldGroup>
        }
        buttons={
          <>
            <Button disabled={busy} onClick={onEdit} type="button" variant="outline">
              {EXPEDITION_SESSION_DIALOG.edit}
            </Button>
            <Button disabled={busy} onClick={() => void use()} type="button">
              {EXPEDITION_SESSION_DIALOG.use}
            </Button>
          </>
        }
        failed={failed}
        intro={EXPEDITION_SESSION_DIALOG.sameIntro}
        request={request}
        waiting={waiting}
      />
    </div>
  )
}

interface Draft {
  gpu: string
  projectId: string
  runtime: string
  /** `<cpu>|<memory>`. */
  size: string
}

function SessionForm({ request, waiting }: { request: ExpeditionSessionRequest; waiting: number }) {
  const { options } = request

  const [draft, setDraft] = useState<Draft>(() => ({
    gpu: String(request.values.gpu),
    projectId: request.values.projectId,
    runtime: request.values.runtime ?? '',
    size: sizeKey(request.values.cpu, request.values.memory)
  }))

  const [problems, setProblems] = useState<ExpeditionSessionProblems>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const [refused, setRefused] = useState(0)

  // After an Accept that was refused, put the cursor in the first field with a problem.
  useEffect(() => {
    if (refused > 0) {
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
    }
  }, [refused])

  const change = (field: keyof Draft, value: string) => {
    setFailed(false)
    setProblems({})
    setDraft(current => ({ ...current, [field]: value }))
  }

  const [cpu, memory] = draft.size.split('|').map(Number)

  const values = {
    cpu,
    gpu: Number(draft.gpu),
    memory,
    projectId: draft.projectId,
    runtime: draft.runtime === '' ? null : draft.runtime
  }

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (busy) {
      return
    }

    const checked = checkExpeditionSessionValues(values, options)

    if ('problems' in checked) {
      setProblems(checked.problems)
      setRefused(count => count + 1)

      return
    }

    setBusy(true)
    setFailed(false)

    const result = await answerExpeditionSession({ action: 'accept', id: request.id, values: checked.values })

    setBusy(false)

    if (!result) {
      setFailed(true)
    } else if (!result.ok && 'problems' in result) {
      setProblems(result.problems)
      setRefused(count => count + 1)
    }
  }

  const problem = (field: ExpeditionSessionField) => {
    const word = problems[field]

    return word ? EXPEDITION_SESSION_PROBLEMS[field][word] : undefined
  }

  const project = projectOf(options, draft.projectId)
  const maxGpu = expeditionMaxGpu(options)
  // The proposed size, when it is no profile of the workbench's: offered first, as proposed.
  const proposedSize = sizeKey(request.values.cpu, request.values.memory)
  const otherSize = !options.cpuProfiles.some(profile => sizeKey(profile.cpu, profile.memory) === proposedSize)

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-testid="athena-expedition-session-form"
      noValidate
      onSubmit={event => void submit(event)}
      ref={form}
    >
      <SessionFrame
        body={
          <>
            <HpcFieldGroup title={EXPEDITION_SESSION_DIALOG.groupProject}>
              <SessionSelect
                disabled={busy}
                hint={options.projectsTruncated ? EXPEDITION_SESSION_DIALOG.projectsCut : undefined}
                label={EXPEDITION_SESSION_DIALOG.project}
                name="athena-expedition-session-projectId"
                onChange={value => change('projectId', value)}
                problem={problem('projectId')}
                value={draft.projectId}
              >
                {options.projects.map(entry => (
                  <option disabled={entry.permission === 'none'} key={entry.id} value={entry.id}>
                    {`${entry.name} (${EXPEDITION_SESSION_DIALOG.permissionWords[entry.permission]})`}
                  </option>
                ))}
              </SessionSelect>
              <p
                className="max-w-prose text-label text-(--ui-text-secondary)"
                data-athena-permission={project?.permission ?? 'none'}
                data-testid="athena-expedition-session-permission"
              >
                <span className="font-medium text-foreground">{EXPEDITION_SESSION_DIALOG.permission}: </span>
                {EXPEDITION_SESSION_DIALOG.permissions[project?.permission ?? 'none']}
              </p>
            </HpcFieldGroup>
            <HpcFieldGroup title={EXPEDITION_SESSION_DIALOG.groupJob}>
              <HpcFieldRow>
                <SessionSelect
                  disabled={busy}
                  hint={EXPEDITION_SESSION_DIALOG.cpuMemoryHint}
                  label={EXPEDITION_SESSION_DIALOG.cpuMemory}
                  name="athena-expedition-session-size"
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
                  label={EXPEDITION_SESSION_DIALOG.gpu}
                  name="athena-expedition-session-gpu"
                  onChange={value => change('gpu', value)}
                  problem={problem('gpu')}
                  value={draft.gpu}
                >
                  {Array.from({ length: Math.max(maxGpu, Number(request.values.gpu)) + 1 }, (_unused, count) => (
                    <option key={count} value={String(count)}>
                      {count === 0 ? EXPEDITION_SESSION_DIALOG.gpuNone : EXPEDITION_SESSION_DIALOG.gpuOption(count)}
                    </option>
                  ))}
                </SessionSelect>
              </HpcFieldRow>
              <p
                className="max-w-prose text-label text-(--ui-text-secondary)"
                data-testid="athena-expedition-session-quota"
              >
                {options.quota
                  ? EXPEDITION_SESSION_DIALOG.quota(options.quota)
                  : EXPEDITION_SESSION_DIALOG.quotaUnknown}
              </p>
              <SessionSelect
                disabled={busy}
                hint={EXPEDITION_SESSION_DIALOG.runtimeHint}
                label={EXPEDITION_SESSION_DIALOG.runtime}
                name="athena-expedition-session-runtime"
                onChange={value => change('runtime', value)}
                problem={problem('runtime')}
                value={draft.runtime}
              >
                <option value="">{EXPEDITION_SESSION_DIALOG.anyRuntime}</option>
                {options.runtimes.map(runtime => (
                  <option key={runtime.id} value={runtime.id}>
                    {runtime.label}
                  </option>
                ))}
              </SessionSelect>
            </HpcFieldGroup>
          </>
        }
        buttons={
          <>
            <Button
              disabled={busy}
              onClick={() => void answerExpeditionSession({ action: 'cancel', id: request.id })}
              type="button"
              variant="outline"
            >
              {EXPEDITION_SESSION_DIALOG.cancel}
            </Button>
            <Button disabled={busy} type="submit">
              {EXPEDITION_SESSION_DIALOG.accept}
            </Button>
          </>
        }
        failed={failed}
        intro={EXPEDITION_SESSION_DIALOG.intro}
        note={EXPEDITION_SESSION_DIALOG.introNote}
        request={request}
        waiting={waiting}
      />
    </form>
  )
}

/** One request: the short dialog when it is the same as last time, until the user asks for the fields. */
function SessionRequest({ request, waiting }: { request: ExpeditionSessionRequest; waiting: number }) {
  const [editing, setEditing] = useState(!request.sameAsLast)

  return editing ? (
    <SessionForm request={request} waiting={waiting} />
  ) : (
    <SameAsLast onEdit={() => setEditing(true)} request={request} waiting={waiting} />
  )
}

/** Mounted once per window (src/app/contrib/wiring.tsx). Renders nothing until main has a request to show. */
export function AthenaExpeditionSessionDialog() {
  const requests = useStore($expeditionSessionRequests)
  const request = requests[0]

  useEffect(() => connectExpeditionSessions(), [])

  return (
    <Dialog
      // Escape and the X: the user turned the session down.
      onOpenChange={next => {
        if (!next && request) {
          void answerExpeditionSession({ action: 'cancel', id: request.id })
        }
      }}
      open={Boolean(request)}
    >
      {request ? (
        <DialogContent
          // The fields scroll inside the dialog; the title and the buttons stay in view.
          bodyClassName="flex flex-col gap-0 overflow-hidden p-0"
          className="max-w-2xl"
          data-testid="athena-expedition-session-dialog"
          // A click beside the dialog is not an answer.
          onInteractOutside={event => event.preventDefault()}
        >
          {/* Another request: the dialog starts from its values. */}
          <SessionRequest key={request.id} request={request} waiting={requests.length - 1} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
