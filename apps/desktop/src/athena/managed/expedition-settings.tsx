/**
 * Settings › Expedition (F28 slices 10, 11, 12, 16, 26 and 47): where a user connects Athena to the hospital's Cloudera AI Workbench
 * with their own key. It is a Settings page of its own (expedition-settings-page.tsx).
 *
 * - At the top, under the title, what Expedition is. Then a strip with the state of the key and the workbench's
 *   address, from the signed client config: the page shows it and cannot change it (a typed address could collect
 *   keys). When the config names no workbench Athena can use, the strip says Expedition is not set up.
 * - The key (slice 11): a password field and "Save key". The key is saved when it is entered, with no tick box
 *   (decision 14): main encrypts it on this computer, and the field is cleared. From then on the page says "Saved"
 *   and shows no part of the key (decision 13). Another key pasted and saved replaces it; "Remove key" deletes it.
 *   Where the computer has no secret store, the page says the key is kept only until Athena quits. Nothing goes to
 *   the clipboard or to local storage, and no store here holds the key: only the field, until it is saved.
 * - "Test connection" (slice 12), in the strip: main makes one call to the workbench with the saved key, or with the
 *   key in the field, which main saves only when the workbench takes it (the field is then cleared); a failed test
 *   saves nothing. The page says in words how it ended (`EXPEDITION_TEST_FAILURES`), or the user the workbench named.
 * - How to make a key, in three steps: a key for Athena alone, with the audience "API" and an expiry date, on the
 *   workbench, which the page opens. Athena never makes, lists or deletes a key itself.
 * - Before a key expires (slice 47): when one of the user's keys expires within 14 days (`state.expiring`, read by
 *   main once a day while connected), a warning under the strip names each with its comment and date and says how to
 *   make a new one. The workbench does not say which key Athena holds, so every key of the user's is named.
 * - "Pause Expedition access" (slice 16), in "Access": one switch that stops the agent's Expedition tools at once.
 *   Main does the stopping and keeps the switch over a restart; the row says what the pause leaves alone, and the
 *   strip says "Paused" while it is on.
 * - "Trash" (slice 26), in "Access" once a key is saved: the trash of the agent's deletes in the remembered sessions'
 *   projects, with Restore per item and "Empty trash" behind one confirm; neither under level `read`
 *   (expedition-trash.tsx).
 * - Only what main's state says (`$expedition`).
 *
 * Nothing shows while feature row F28 is off, or in a stock build.
 */

import { useStore } from '@nanostores/react'
import { type FormEvent, useEffect, useId, useState } from 'react'

import { ListRow, Pill, SectionHeading } from '@/app/settings/primitives'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { openExternalLink } from '@/lib/external-link'
import { Cloud } from '@/lib/icons'

import {
  checkExpeditionKey,
  EXPEDITION_SETTINGS_ENTRY,
  EXPEDITION_TEST_FAILURES,
  type ExpeditionKeyProblem,
  expeditionTestPassed
} from '../../../electron/athena/expedition-types'

import {
  $expedition,
  $expeditionOn,
  $expeditionTest,
  connectExpedition,
  type ExpeditionState,
  type ExpeditionTest,
  pauseExpedition,
  removeExpeditionKey,
  saveExpeditionKey,
  testExpedition
} from './expedition'
import { EXPEDITION_EXPIRY, expeditionExpirySentence } from './expedition-expiry'
import { ExpeditionTrashRow } from './expedition-trash'
import { useFeatureEntry } from './features'
import { HpcFieldGroup } from './hpc-field'

export const EXPEDITION_SETTINGS = {
  address: (url: string) => `Athena connects to ${url}.`,
  addressHint: 'Your administrator sets this address. It cannot be changed here.',
  groupAccess: 'Access',
  groupKey: 'Key',
  groupSteps: 'Make a key for Athena',
  intro:
    "Athena can work on the hospital's Cloudera AI Workbench for you, with your own workbench key. The key stays on this computer: the model never sees it.",
  key: 'Workbench key',
  keyHint: 'Saved on this computer, encrypted, when you press Save key. Athena never shows it again.',
  keyMemoryHint:
    'This computer has no secret store, so Athena keeps the key in memory only until it quits. You paste it again the next time.',
  keyPlaceholder: 'Paste your key',
  keyReplacePlaceholder: 'Paste a new key to replace the saved one',
  memoryOnly: 'Athena keeps the key until it quits: this computer has no secret store to save it in.',
  notConfigured: 'Not set up',
  notConfiguredHint:
    'Your administrator has not named a workbench Athena can use. Ask them to check the Expedition settings.',
  openWorkbench: 'Open the workbench',
  pause: 'Pause Expedition access',
  pauseFailed: 'Athena could not change this. Try again.',
  pauseHint:
    'Stops the agent from using the workbench at once. Runs already on the workbench keep running, and your key stays saved.',
  pausedHint:
    'Expedition access is paused: the agent cannot use the workbench until you turn this off. Runs already on the workbench keep running, and your key stays saved. Test connection still works.',
  remove: 'Remove key',
  removeFailed: 'Athena could not remove the key. Try again.',
  removeHint:
    'Removing the key deletes it from this computer. It still works on the workbench until you delete it there.',
  save: 'Save key',
  saveFailed: 'Athena could not save the key. Try again.',
  saved: 'Saved.',
  statusMemory: 'Saved until Athena quits',
  statusNoKey: 'No key',
  statusNoKeyHint: 'No key is saved on this computer.',
  statusPaused: 'Paused',
  statusPausedHint: 'The agent cannot use the workbench until you turn the pause off.',
  statusRefused: 'Refused',
  statusRefusedHint:
    'The workbench refused the saved key. Athena does not send it again until you test it or save another.',
  statusSaved: 'Saved',
  statusSavedHint: 'A key is saved on this computer.',
  steps: [
    'On the workbench, open User Settings, then API Keys.',
    'Make a new key for Athena alone, with the audience "API" and an expiry date.',
    'Copy the key, paste it above and press Save key.'
  ],
  stepsAfter: 'To stop a key working before its expiry date, delete it on the workbench.',
  test: 'Test connection',
  testFailed: 'Athena could not run the test. Try again.',
  testTyped: 'Tests the key in the field. It is saved if the workbench takes it.',
  testing: 'Testing…',
  title: 'Expedition'
} as const

/** What the form says about a key main would refuse. */
export const EXPEDITION_KEY_PROBLEMS: Readonly<Record<ExpeditionKeyProblem, string>> = {
  invalid: 'That is not a workbench key. Paste the key as the workbench showed it, on one line.',
  required: 'Paste your key first.'
}

type StripStatus = 'memory' | 'no-key' | 'not-configured' | 'paused' | 'refused' | 'saved'

function stripStatus(state: ExpeditionState): StripStatus {
  if (state.baseUrl === null) {
    return 'not-configured'
  }

  if (state.paused) {
    return 'paused'
  }

  if (!state.key.saved) {
    return 'no-key'
  }

  return state.key.refused ? 'refused' : state.key.canSave ? 'saved' : 'memory'
}

const STRIP: Readonly<Record<StripStatus, readonly ['muted' | 'success' | 'warn', string, string]>> = {
  memory: ['warn', EXPEDITION_SETTINGS.statusMemory, EXPEDITION_SETTINGS.memoryOnly],
  'no-key': ['muted', EXPEDITION_SETTINGS.statusNoKey, EXPEDITION_SETTINGS.statusNoKeyHint],
  'not-configured': ['warn', EXPEDITION_SETTINGS.notConfigured, EXPEDITION_SETTINGS.notConfiguredHint],
  paused: ['warn', EXPEDITION_SETTINGS.statusPaused, EXPEDITION_SETTINGS.statusPausedHint],
  refused: ['warn', EXPEDITION_SETTINGS.statusRefused, EXPEDITION_SETTINGS.statusRefusedHint],
  saved: ['success', EXPEDITION_SETTINGS.statusSaved, EXPEDITION_SETTINGS.statusSavedHint]
}

const CAPTION =
  'text-[length:var(--conversation-caption-font-size)] leading-(--conversation-caption-line-height) text-(--ui-text-tertiary)'

/** What the page says of how the last test ended. */
function testText(test: ExpeditionTest): null | string {
  switch (test.outcome) {
    case undefined:
      return null

    case 'passed':
      return expeditionTestPassed(test.username ?? '')

    case 'error':
      return EXPEDITION_SETTINGS.testFailed

    default:
      return EXPEDITION_TEST_FAILURES[test.outcome]
  }
}

/**
 * The strip at the top: the key's state in a word and a sentence, the workbench's address, "Test connection" beside
 * them, and what the last test said.
 */
function ExpeditionStatusStrip({
  onTest,
  state,
  testable,
  typed
}: {
  onTest: () => void
  state: ExpeditionState
  testable: boolean
  typed: boolean
}) {
  const status = stripStatus(state)
  const [tone, word, sentence] = STRIP[status]
  const test = useStore($expeditionTest)
  const said = testText(test)

  return (
    <div
      className="@container grid gap-3 rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-quinary) p-4"
      data-testid="athena-expedition-status"
    >
      <div className="grid gap-3 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-start">
        <div className="grid min-w-0 gap-1">
          <p
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--conversation-text-font-size)] text-foreground"
            data-athena-expedition-status={status}
            data-testid="athena-expedition-status-line"
            role="status"
          >
            <Pill tone={tone}>{word}</Pill>
            <span className="min-w-0">{sentence}</span>
          </p>
          {state.baseUrl !== null ? (
            <>
              <p className={CAPTION} data-testid="athena-expedition-address">
                {EXPEDITION_SETTINGS.address(state.baseUrl)}
              </p>
              <p className={CAPTION}>{EXPEDITION_SETTINGS.addressHint}</p>
            </>
          ) : null}
        </div>
        <div className="grid justify-items-start gap-1 @lg:justify-items-end">
          <Button
            data-testid="athena-expedition-test"
            disabled={test.running || !testable}
            onClick={onTest}
            size="sm"
            type="button"
            variant="outline"
          >
            {test.running ? EXPEDITION_SETTINGS.testing : EXPEDITION_SETTINGS.test}
          </Button>
          {typed && testable ? <p className={CAPTION}>{EXPEDITION_SETTINGS.testTyped}</p> : null}
        </div>
      </div>
      {said ? (
        <p
          className={test.outcome === 'passed' ? 'text-xs text-foreground' : 'text-xs text-destructive'}
          data-athena-expedition-test={test.outcome}
          data-testid="athena-expedition-test-result"
          role={test.outcome === 'passed' ? 'status' : 'alert'}
        >
          {said}
        </p>
      ) : null}
    </div>
  )
}

interface Note {
  failed: boolean
  text: string
}

/**
 * The key: a password field, "Save key", and "Remove key" while one is saved. The field holds what the user typed
 * until it is saved, and nothing after: main never sends the key back.
 */
function ExpeditionKeyForm({
  onProblem,
  onValue,
  problem,
  state,
  value
}: {
  onProblem: (problem: ExpeditionKeyProblem | null) => void
  onValue: (value: string) => void
  problem: ExpeditionKeyProblem | null
  state: ExpeditionState
  value: string
}) {
  const id = useId()
  const setValue = onValue
  const setProblem = onProblem
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const { canSave, saved } = state.key

  async function submit(event: FormEvent) {
    event.preventDefault()
    setNote(null)
    const checked = checkExpeditionKey(value)

    if ('problem' in checked) {
      setProblem(checked.problem)

      return
    }

    setBusy(true)
    const result = await saveExpeditionKey(checked.key)
    setBusy(false)

    if (result && !result.ok) {
      setProblem(result.problem)

      return
    }

    // The key is main's now, or nowhere: the field forgets it either way.
    setValue('')
    setNote(
      result
        ? { failed: false, text: EXPEDITION_SETTINGS.saved }
        : { failed: true, text: EXPEDITION_SETTINGS.saveFailed }
    )
  }

  async function remove() {
    setNote(null)
    setBusy(true)
    const done = await removeExpeditionKey()
    setBusy(false)

    setNote(done ? null : { failed: true, text: EXPEDITION_SETTINGS.removeFailed })
  }

  const hintId = `${id}-hint`
  const problemId = `${id}-problem`

  return (
    <form
      className="grid gap-4"
      data-testid="athena-expedition-key-form"
      noValidate
      onSubmit={event => void submit(event)}
    >
      <div className="grid min-w-0 content-start justify-items-start gap-1.5">
        <label
          className="text-[length:var(--conversation-text-font-size)] font-medium leading-4 text-foreground"
          htmlFor={id}
        >
          {EXPEDITION_SETTINGS.key}
        </label>
        <Input
          aria-describedby={[problem ? problemId : null, hintId].filter(Boolean).join(' ')}
          aria-invalid={problem ? true : undefined}
          autoComplete="off"
          className="not-focus:not-aria-invalid:border-(--ui-stroke-secondary)! w-full max-w-[28rem] bg-(--ui-chat-surface-background)! font-mono placeholder:text-(--ui-text-tertiary)"
          data-testid="athena-expedition-key-input"
          disabled={busy}
          id={id}
          name="athena-expedition-key"
          onChange={event => {
            setValue(event.target.value)
            setProblem(null)
            setNote(null)
          }}
          placeholder={saved ? EXPEDITION_SETTINGS.keyReplacePlaceholder : EXPEDITION_SETTINGS.keyPlaceholder}
          spellCheck={false}
          type="password"
          value={value}
        />
        {problem ? (
          <p
            className="text-xs leading-4 text-destructive"
            data-testid="athena-expedition-key-problem"
            id={problemId}
            role="alert"
          >
            {EXPEDITION_KEY_PROBLEMS[problem]}
          </p>
        ) : null}
        <p className={`max-w-prose ${CAPTION}`} data-testid="athena-expedition-key-hint" id={hintId}>
          {canSave ? EXPEDITION_SETTINGS.keyHint : EXPEDITION_SETTINGS.keyMemoryHint}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button data-testid="athena-expedition-key-save" disabled={busy || value.trim() === ''} size="sm" type="submit">
          {EXPEDITION_SETTINGS.save}
        </Button>
        {saved ? (
          <Button
            data-testid="athena-expedition-key-remove"
            disabled={busy}
            onClick={() => void remove()}
            size="sm"
            type="button"
            variant="outline"
          >
            {EXPEDITION_SETTINGS.remove}
          </Button>
        ) : null}
        {note ? (
          <span
            className={note.failed ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            data-testid="athena-expedition-key-note"
            role={note.failed ? 'alert' : 'status'}
          >
            {note.text}
          </span>
        ) : null}
      </div>
      {saved ? <p className={`max-w-prose ${CAPTION}`}>{EXPEDITION_SETTINGS.removeHint}</p> : null}
    </form>
  )
}

/** The warning before one of the user's keys expires: each key with its date, and how to make a new one. */
function ExpeditionExpiryWarning({ state }: { state: ExpeditionState }) {
  const expiring = state.expiring ?? []

  if (expiring.length === 0) {
    return null
  }

  return (
    <div
      className="grid gap-1 rounded-lg border border-(--status-warning)/40 bg-(--status-warning-soft) p-4 text-xs"
      data-testid="athena-expedition-expiry"
      role="status"
    >
      <p className="font-medium text-foreground">{EXPEDITION_EXPIRY.title}</p>
      {expiring.map(key => (
        <p className="text-foreground" key={`${key.expiresAt} ${key.comment}`}>
          {expeditionExpirySentence(key)}
        </p>
      ))}
      <p className="text-foreground">{EXPEDITION_EXPIRY.howToReplace}</p>
      <p className={CAPTION}>{EXPEDITION_EXPIRY.whichKey}</p>
    </div>
  )
}

/** "Pause Expedition access": one switch, what it leaves alone, and a line when main did not answer. */
function ExpeditionPauseRow({ paused }: { paused: boolean }) {
  const [failed, setFailed] = useState(false)

  const pause = async (next: boolean) => {
    setFailed(false)
    setFailed(!(await pauseExpedition(next)))
  }

  return (
    <ListRow
      action={
        <Switch
          aria-label={EXPEDITION_SETTINGS.pause}
          checked={paused}
          data-testid="athena-expedition-pause"
          onCheckedChange={next => void pause(next)}
        />
      }
      below={
        failed ? (
          <p className="mt-1 text-xs text-destructive" data-testid="athena-expedition-pause-failed" role="alert">
            {EXPEDITION_SETTINGS.pauseFailed}
          </p>
        ) : null
      }
      description={
        <span data-athena-expedition-paused={paused ? 'yes' : 'no'} data-testid="athena-expedition-pause-hint">
          {paused ? EXPEDITION_SETTINGS.pausedHint : EXPEDITION_SETTINGS.pauseHint}
        </span>
      }
      title={EXPEDITION_SETTINGS.pause}
    />
  )
}

/** How to make a key on the workbench, in three steps, and the way there. */
function ExpeditionKeySteps({ baseUrl }: { baseUrl: null | string }) {
  return (
    <div className="grid gap-3" data-testid="athena-expedition-steps">
      <ol className="grid max-w-prose list-decimal gap-1 pl-5 text-xs text-foreground">
        {EXPEDITION_SETTINGS.steps.map(step => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className={`max-w-prose ${CAPTION}`}>{EXPEDITION_SETTINGS.stepsAfter}</p>
      {baseUrl !== null ? (
        <Button
          className="justify-self-start"
          data-testid="athena-expedition-open-workbench"
          onClick={() => openExternalLink(baseUrl)}
          size="sm"
          type="button"
          variant="outline"
        >
          {EXPEDITION_SETTINGS.openWorkbench}
        </Button>
      ) : null}
    </div>
  )
}

/** Settings › Expedition. Renders nothing while row F28 is off, or in a stock build. */
export function AthenaExpeditionSettings() {
  const on = useStore($expeditionOn)
  const listed = useFeatureEntry(EXPEDITION_SETTINGS_ENTRY)
  const state = useStore($expedition)
  // The field, kept here: Test connection tests what it holds, and forgets it once main saved it.
  const [value, setValue] = useState('')
  const [problem, setProblem] = useState<ExpeditionKeyProblem | null>(null)

  useEffect(() => connectExpedition(), [])

  if (!on || !listed || !state) {
    return null
  }

  const typed = value.trim() !== ''

  const runTest = async () => {
    if (typed) {
      const checked = checkExpeditionKey(value)

      if ('problem' in checked) {
        setProblem(checked.problem)

        return
      }

      const result = await testExpedition(checked.key)

      if (result && !result.ok && 'problem' in result) {
        setProblem(result.problem)
      } else if (result?.ok) {
        // Main saved it: the field forgets it.
        setValue('')
      }

      return
    }

    await testExpedition()
  }

  return (
    <section className="grid max-w-[56rem] gap-5" data-testid="athena-expedition-settings">
      <div>
        <SectionHeading icon={Cloud} page title={EXPEDITION_SETTINGS.title} />
        <p className="max-w-prose text-xs text-muted-foreground">{EXPEDITION_SETTINGS.intro}</p>
      </div>
      <ExpeditionStatusStrip
        onTest={() => void runTest()}
        state={state}
        testable={state.baseUrl !== null && (typed || state.key.saved)}
        typed={typed}
      />
      <ExpeditionExpiryWarning state={state} />
      <HpcFieldGroup data-testid="athena-expedition-group-key" title={EXPEDITION_SETTINGS.groupKey}>
        <ExpeditionKeyForm onProblem={setProblem} onValue={setValue} problem={problem} state={state} value={value} />
      </HpcFieldGroup>
      <HpcFieldGroup
        className="gap-0 py-1"
        data-testid="athena-expedition-group-access"
        title={EXPEDITION_SETTINGS.groupAccess}
      >
        <ExpeditionPauseRow paused={state.paused === true} />
        {state.key.saved ? <ExpeditionTrashRow state={state} /> : null}
      </HpcFieldGroup>
      <HpcFieldGroup data-testid="athena-expedition-group-steps" title={EXPEDITION_SETTINGS.groupSteps}>
        <ExpeditionKeySteps baseUrl={state.baseUrl} />
      </HpcFieldGroup>
    </section>
  )
}
