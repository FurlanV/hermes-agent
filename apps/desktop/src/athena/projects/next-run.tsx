/**
 * "Next run" on a ticket (F39 slice 01): the fixes that code found, as choices, and what the chosen one asks the cluster
 * for. Memory, time and CPUs can be changed, with the fields and the rules of the job dialog (hpc-job-dialog.tsx). Main
 * checks the values again and submits; it takes the script and the folder from the job that is repeated, never from here.
 *
 * A job on Expedition (slice 18) has nothing to change here: its Submit opens main's own dialog, where its size is.
 *
 * What a job reads and writes is "Not known": it runs with all the rights of the user's account, and nothing says which
 * files it uses.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import {
  checkHpcJobValues,
  type HpcJobField,
  type HpcJobProblems,
  hpcJobTexts,
  type HpcJobValues
} from '../../../electron/athena/hpc-job-types'
import type { ProjectRunValues } from '../../../electron/athena/project-run-types'
import { $expeditionLevel } from '../managed/expedition-view'
import { $hpcConnection } from '../managed/hpc-connection'
import { HpcField } from '../managed/hpc-field'
import { HPC_JOB_DIALOG, HPC_JOB_PROBLEMS } from '../managed/hpc-job-dialog'

import { EXPEDITION_TEXT, expeditionSize, jobPlace, PLACE_NAMES, sizeWords, timeoutWords } from './expedition-job'
import { $projectRuns } from './store'
import { asksForWords, TICKET_TEXT, worstCaseWords } from './words'
import { jobValues, type ProposedJob, wireName, type WorkFix, type WorkRun } from './work-types'

/** The values the user may change here. The others are the fix's. */
const EDITABLE = ['memory', 'time', 'cpusPerTask'] as const satisfies readonly HpcJobField[]

const FIELDS: Readonly<Record<(typeof EDITABLE)[number], { hint?: string; label: string; mono?: boolean }>> = {
  cpusPerTask: { label: TICKET_TEXT.cpus },
  memory: { hint: TICKET_TEXT.memoryHint, label: TICKET_TEXT.memory },
  time: { hint: TICKET_TEXT.timeHint, label: TICKET_TEXT.time, mono: true }
}

/** A fact of a job: its name at the left. */
export function Row({ children, hint, label, mono }: { children: ReactNode; hint?: string; label: string; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-4 border-b border-(--ui-stroke-tertiary) py-2 text-label">
      <dt className="shrink-0 text-(--ui-text-tertiary)">{label}</dt>
      <dd className={cn('m-0 min-w-0 text-right text-foreground', mono && 'font-mono break-all')}>
        {children}
        {hint ? <span className="block text-(--ui-text-tertiary)">{hint}</span> : null}
      </dd>
    </div>
  )
}

/** The script and the folder of a job that main has no run of. */
type JobPlace = ProposedJob

interface RunRowsProps {
  job?: JobPlace
  run: WorkRun
  values: HpcJobValues | null
}

/** What a job asks for and where it runs. `values` null: a number is not one the cluster takes. */
export function RunRows(props: RunRowsProps) {
  return jobPlace(props.run) === 'expedition' ? <ExpeditionRows job={props.job} run={props.run} /> : <HpcRows {...props} />
}

/** The same of a job on Expedition (slice 18). `asks`: what it asks for, when it is not what the run did. */
export function ExpeditionRows({ asks, job, run }: { asks?: ProjectRunValues; job?: JobPlace; run: WorkRun }) {
  const runs = useStore($projectRuns)
  const kept = runs.get(run.token) ?? runs.get(run.previous ?? '')
  const size = expeditionSize(asks ?? run.asked_for)
  const project = kept?.expedition?.projectName ?? job?.project_name

  return (
    <dl className="m-0 border-t border-(--ui-stroke-tertiary)">
      <Row label={TICKET_TEXT.runsOn}>{PLACE_NAMES.expedition}</Row>
      {project ? <Row label={EXPEDITION_TEXT.project}>{project}</Row> : null}
      {job || kept ? (
        <Row label={EXPEDITION_TEXT.script} mono>
          {(job ?? kept)!.script}
        </Row>
      ) : null}
      {size?.arguments ? (
        <Row label={EXPEDITION_TEXT.arguments} mono>
          {size.arguments}
        </Row>
      ) : null}
      <Row label={TICKET_TEXT.asksFor}>{size ? sizeWords(size) : TICKET_TEXT.notKnown}</Row>
      <Row label={TICKET_TEXT.worst}>{timeoutWords(size)}</Row>
      <Row hint={EXPEDITION_TEXT.readsHint} label={TICKET_TEXT.reads}>
        {TICKET_TEXT.notKnown}
      </Row>
      <Row hint={EXPEDITION_TEXT.writesHint} label={TICKET_TEXT.writes}>
        {TICKET_TEXT.notKnown}
      </Row>
    </dl>
  )
}

function HpcRows({ job, run, values }: RunRowsProps) {
  const { username } = useStore($hpcConnection)
  const runs = useStore($projectRuns)
  // A run has the script and the folder of the one it repeats.
  const kept = job ?? runs.get(run.token) ?? runs.get(run.previous ?? '')
  const { account, partition } = values ?? run.asked_for

  return (
    <dl className="m-0 border-t border-(--ui-stroke-tertiary)">
      <Row label={TICKET_TEXT.runsOn}>{TICKET_TEXT.runsOnAs(username)}</Row>
      {kept?.folder ? (
        <Row label={TICKET_TEXT.folder} mono>
          {kept.folder}
        </Row>
      ) : null}
      {kept ? (
        <Row label={TICKET_TEXT.script} mono>
          {kept.script}
        </Row>
      ) : null}
      {account ? <Row label={TICKET_TEXT.account}>{account}</Row> : null}
      {partition ? <Row label={TICKET_TEXT.partition}>{partition}</Row> : null}
      <Row label={TICKET_TEXT.asksFor}>{values ? asksForWords(values) : HPC_JOB_DIALOG.totalsUnknown}</Row>
      {values ? <Row label={TICKET_TEXT.worst}>{worstCaseWords(values)}</Row> : null}
      <Row hint={TICKET_TEXT.readsHint} label={TICKET_TEXT.reads}>
        {TICKET_TEXT.notKnown}
      </Row>
      <Row hint={TICKET_TEXT.writesHint} label={TICKET_TEXT.writes}>
        {TICKET_TEXT.notKnown}
      </Row>
    </dl>
  )
}

/** One of several, each with its name and maybe a line under it. */
export function Choices({
  choices,
  chosen,
  disabled,
  legend,
  onChoose
}: {
  choices: readonly { id: string; text?: string; title: string }[]
  chosen: null | string
  disabled: boolean
  legend: string
  onChoose: (id: string) => void
}) {
  const name = useId()

  return (
    <fieldset className="m-0 grid min-w-0 gap-1.5 border-0 p-0" disabled={disabled}>
      <legend className="p-0 pb-2 text-label text-(--ui-text-tertiary)">{legend}</legend>
      {choices.map(choice => (
        <label
          className={cn(
            'flex cursor-pointer gap-3 rounded-lg p-3 text-body has-focus-visible:outline-2 has-focus-visible:outline-ring',
            choice.id === chosen ? 'bg-(--ui-row-active-background)' : 'hover:bg-(--ui-row-hover-background)'
          )}
          key={choice.id}
        >
          <input
            aria-describedby={choice.text ? `${name}-${choice.id}` : undefined}
            aria-label={choice.title}
            checked={choice.id === chosen}
            className="mt-0.75 size-3.5 shrink-0 appearance-none rounded-full border border-(--ui-text-tertiary) outline-none checked:border-4 checked:border-primary"
            name={name}
            onChange={() => onChoose(choice.id)}
            type="radio"
          />
          <span className="grid min-w-0">
            <span className="font-medium text-foreground">{choice.title}</span>
            {choice.text ? (
              <span className="text-label text-(--ui-text-secondary)" id={`${name}-${choice.id}`}>
                {choice.text}
              </span>
            ) : null}
          </span>
        </label>
      ))}
    </fieldset>
  )
}

/** The fixes whose values the rules of the job's place know. */
export const usableFixes = (fixes: readonly WorkFix[]): readonly WorkFix[] =>
  fixes.filter(({ values }) => jobValues(values) !== null || expeditionSize(values) !== null)

const textsOf = (fix: WorkFix): Record<HpcJobField, string> => hpcJobTexts(jobValues(fix.values)!)

interface NextRunFormProps {
  /** What stands under the choices about the chosen one, such as its script (slice 11). */
  about?: (chosen: string) => ReactNode
  /** Beside Submit. */
  children?: ReactNode
  fixes: readonly WorkFix[]
  job?: JobPlace
  /** Null: there is nothing to choose, and the choices are not drawn. */
  legend?: null | string
  /** The user chose another way or changed a number: what was said of the last Submit is not of this one. */
  onChange?: () => void
  onChoose?: (chosen: string) => void
  /** Hands the values to main; resolves when it answered. `chosen`: the id of the fix. */
  onSubmit: (values: ProjectRunValues, chosen: string) => Promise<void>
  /** What main said of the last Submit. */
  refusal: ReactNode
  /** What main said is wrong with each value, by its name there. */
  refused: null | Readonly<Record<string, string>>
  /** The job that is repeated. */
  run: WorkRun
  submitLabel?: string
  /** What happens after it. */
  then: string
}

export function NextRunForm(props: NextRunFormProps) {
  return jobPlace(props.run) === 'expedition' ? <ExpeditionRunForm {...props} /> : <HpcRunForm {...props} />
}

function HpcRunForm({
  about,
  children,
  fixes,
  job,
  legend = TICKET_TEXT.ways(fixes.length),
  onChange,
  onChoose,
  onSubmit,
  refusal,
  refused,
  run,
  submitLabel = TICKET_TEXT.submit,
  then
}: NextRunFormProps) {
  const [chosen, setChosen] = useState(fixes[0]!.id)
  const fix = fixes.find(({ id }) => id === chosen) ?? fixes[0]!
  const [values, setValues] = useState(() => textsOf(fix))
  const [problems, setProblems] = useState<HpcJobProblems>({})
  const [busy, setBusy] = useState(false)
  /** How many times a Submit came back. */
  const [back, setBack] = useState(0)
  const form = useRef<HTMLFormElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  const checked = checkHpcJobValues(values)

  // Main's own checks come back by the names it uses.
  useEffect(() => {
    const found = EDITABLE.filter(field => refused?.[wireName(field)])

    if (found.length > 0) {
      setProblems(Object.fromEntries(found.map(field => [field, 'invalid'])))
    }
  }, [refused])

  // To the first number to correct, else to Submit, which lost the focus while it was busy.
  useEffect(() => {
    if (back > 0) {
      const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')

      ;(wrong ?? submitButton.current)?.focus()
    }
  }, [back])

  const choose = (id: string) => {
    const next = fixes.find(other => other.id === id) ?? fix

    setChosen(next.id)
    setValues(textsOf(next))
    setProblems({})
    onChange?.()
    onChoose?.(next.id)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()

    if (busy) {
      return
    }

    if ('problems' in checked) {
      setProblems(checked.problems)
      setBack(count => count + 1)

      return
    }

    const texts = hpcJobTexts(checked.values)

    setBusy(true)
    await onSubmit(
      { ...fix.values, cpus_per_task: checked.values.cpusPerTask, memory: texts.memory, time: texts.time },
      fix.id
    )
    setBusy(false)
    setBack(count => count + 1)
  }

  return (
    <form className="grid min-w-0 gap-4" noValidate onSubmit={event => void submit(event)} ref={form}>
      {legend === null ? null : <Choices choices={fixes} chosen={fix.id} disabled={busy} legend={legend} onChoose={choose} />}
      {about?.(fix.id)}
      <div className="grid gap-x-4 gap-y-3 @min-[26rem]/run:grid-cols-3">
        {EDITABLE.map(field => (
          <HpcField
            {...FIELDS[field]}
            disabled={busy}
            key={field}
            name={`athena-ticket-${field}`}
            onChange={value => {
              setValues(current => ({ ...current, [field]: value }))
              setProblems(current => ({ ...current, [field]: undefined }))
              onChange?.()
            }}
            problem={problems[field] && HPC_JOB_PROBLEMS[problems[field]]}
            value={values[field]}
          />
        ))}
      </div>
      <RunRows job={job} run={run} values={'values' in checked ? checked.values : null} />
      {refusal}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} ref={submitButton} type="submit">
          {busy ? TICKET_TEXT.submitting : submitLabel}
        </Button>
        {children}
      </div>
      <p className="text-label text-(--ui-text-tertiary)">{then}</p>
    </form>
  )
}

/** The Submit of a job on Expedition. Its values are the fix's: the user sees and changes them in main's dialog. */
function ExpeditionRunForm({
  about,
  children,
  fixes,
  job,
  legend = TICKET_TEXT.ways(fixes.length),
  onChange,
  onChoose,
  onSubmit,
  refusal,
  run,
  submitLabel = EXPEDITION_TEXT.submit,
  then
}: NextRunFormProps) {
  const [chosen, setChosen] = useState(fixes[0]!.id)
  const [busy, setBusy] = useState(false)
  const [back, setBack] = useState(0)
  const submitButton = useRef<HTMLButtonElement>(null)
  const why = useId()
  const fix = fixes.find(({ id }) => id === chosen) ?? fixes[0]!
  const reads = useStore($expeditionLevel) === 'read'

  // It lost the focus to the dialog, and then was busy.
  useEffect(() => {
    if (back > 0) {
      submitButton.current?.focus()
    }
  }, [back])

  const submit = async (event: FormEvent) => {
    event.preventDefault()

    if (!busy && !reads) {
      setBusy(true)
      await onSubmit(fix.values, fix.id)
      setBusy(false)
      setBack(count => count + 1)
    }
  }

  return (
    <form className="grid min-w-0 gap-4" noValidate onSubmit={event => void submit(event)}>
      {legend === null ? null : (
        <Choices
          choices={fixes}
          chosen={fix.id}
          disabled={busy}
          legend={legend}
          onChoose={id => {
            setChosen(id)
            onChange?.()
            onChoose?.(id)
          }}
        />
      )}
      {about?.(fix.id)}
      <ExpeditionRows asks={fix.values} job={job} run={run} />
      {refusal}
      <div className="flex flex-wrap items-center gap-2">
        <Button aria-describedby={why} disabled={busy || reads} ref={submitButton} type="submit">
          {busy ? TICKET_TEXT.submitting : submitLabel}
        </Button>
        {children}
      </div>
      <p className={cn('text-label', reads ? 'text-(--ui-text-secondary)' : 'text-(--ui-text-tertiary)')} id={why}>
        {reads ? EXPEDITION_TEXT.readOnly : `${EXPEDITION_TEXT.confirm} ${then}`}
      </p>
    </form>
  )
}

/** What a run that was submitted asked for. */
export const runValues = (run: WorkRun): HpcJobValues | null => jobValues(run.asked_for)
