// F39 slice 05: the question before the agent cancels a job or writes to Expedition in a project. Main is a stand-in that
// holds the questions (`window.athenaDesktop.projects`); electron/athena/project-asks.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { PROJECT_ASK_KINDS, type ProjectAsk } from '../../../electron/athena/project-ask-types'
import { $clientConfig, setClientConfigSnapshot } from '../managed/client-config'
import { LUNA, managedSnapshot } from '../managed/managed-models-fixture'

import { ASK_TEXT, ASK_WORDS, AthenaProjectAskDialog, thereWords } from './ask-dialog'
import { $projectAsks } from './asks'

const write = (id: string, more: Partial<ProjectAsk> = {}): ProjectAsk => ({
  chat: { known: true, title: 'Count reads' },
  chatProject: 'Pilot',
  id,
  kind: 'write',
  name: 'Cohort',
  subject: 'scripts/count.py',
  ...more
})

function openWith(first: ProjectAsk[], row: 'off' | 'on' = 'on') {
  let push: (asks: ProjectAsk[]) => void = () => {}

  const main = {
    answerAsk: vi.fn(async () => ({ ok: true })),
    asks: vi.fn(async () => first),
    onAsksChanged: vi.fn((callback: typeof push) => {
      push = callback

      return () => {}
    })
  }

  ;(window as { athenaDesktop?: unknown }).athenaDesktop = { projects: main }
  const snapshot = managedSnapshot([LUNA])

  setClientConfigSnapshot({ ...snapshot, config: { ...snapshot.config, features: { ...(snapshot.config.features as object), F39: row } } })
  render(<AthenaProjectAskDialog />)

  return { ...main, push: (asks: ProjectAsk[]) => act(() => push(asks)) }
}

const dialog = () => screen.findByTestId('athena-project-ask-dialog')

afterEach(() => {
  cleanup()
  delete (window as { athenaDesktop?: unknown }).athenaDesktop
  $projectAsks.set([])
  $clientConfig.set(null)
})

test('it says what Athena wants, which chat asks and what is replaced; the answer goes to main', async () => {
  const main = openWith([write('1', { there: 'file' }), write('2', { kind: 'cancel_job', name: undefined, subject: '1001' })])
  const shown = await dialog()

  expect(screen.getByRole('dialog', { name: ASK_WORDS.write.title })).toBe(shown)
  expect(shown.textContent).toContain('Asked in the chat “Count reads”, which is in your project “Pilot”.')
  expect(shown.textContent).toContain('scripts/count.py')
  expect(screen.getByTestId('athena-project-ask-there').textContent).toBe(ASK_TEXT.replaces)
  expect(shown.textContent).toContain(ASK_TEXT.more(1))
  // Enter, as the dialog opens, is no yes.
  expect(globalThis.document.activeElement).not.toBe(screen.getByRole('button', { name: ASK_WORDS.write.yes }))

  await act(async () => void fireEvent.click(screen.getByRole('button', { name: ASK_WORDS.write.yes })))
  expect(main.answerAsk).toHaveBeenLastCalledWith({ id: '1', yes: true })

  expect(await screen.findByRole('dialog', { name: ASK_WORDS.cancel_job.title })).toBeTruthy()
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: ASK_WORDS.cancel_job.no })))
  expect(main.answerAsk).toHaveBeenLastCalledWith({ id: '2', yes: false })
  await waitFor(() => expect(screen.queryByTestId('athena-project-ask-dialog')).toBeNull())
})

test('Escape is a no, and an answer main did not take is said', async () => {
  const main = openWith([write('1')])

  await dialog()
  main.answerAsk.mockRejectedValueOnce(new Error('gone'))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: ASK_WORDS.write.yes })))
  expect(screen.getByRole('alert').textContent).toBe(ASK_TEXT.failed)

  await act(async () => void fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }))
  expect(main.answerAsk).toHaveBeenLastCalledWith({ id: '1', yes: false })
})

test('it follows main: a question that is over goes, and each kind has its words', async () => {
  const main = openWith([])

  await act(async () => {})

  for (const kind of PROJECT_ASK_KINDS) {
    main.push([write(kind, { from: '/work/a.txt', kind })])
    expect(await screen.findByRole('dialog', { name: ASK_WORDS[kind].title })).toBeTruthy()
    expect(screen.getByText('/work/a.txt')).toBeTruthy()
  }

  main.push([])
  await waitFor(() => expect(screen.queryByTestId('athena-project-ask-dialog')).toBeNull())
  // A question of a newer main is not half shown.
  main.push([write('9', { kind: 'other' as never })])
  expect(screen.queryByTestId('athena-project-ask-dialog')).toBeNull()

  expect(thereWords(write('1', { kind: 'delete', there: 'folder' }))).toBe(ASK_TEXT.folder)
  expect(thereWords(write('1', { kind: 'delete', there: 'file' }))).toBeNull()
  expect(thereWords(write('1', { there: 'unknown' }))).toBe(ASK_TEXT.unknown)
  expect(thereWords(write('1'))).toBeNull()
})

test('with row F39 off main is asked for nothing', async () => {
  const main = openWith([write('1')], 'off')

  await act(async () => {})
  expect(main.asks).not.toHaveBeenCalled()
  expect(screen.queryByTestId('athena-project-ask-dialog')).toBeNull()
})
