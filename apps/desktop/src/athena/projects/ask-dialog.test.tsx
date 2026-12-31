// F39 slice 05: the question before the agent cancels a job or writes to Expedition in a project. Main is a stand-in that
// holds the questions (`window.athenaDesktop.projects`); electron/athena/project-asks.test.ts covers main.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { PROJECT_ASK_KINDS, type ProjectAsk } from '../../../electron/athena/project-ask-types'
import { $clientConfig, setClientConfigSnapshot } from '../managed/client-config'
import { LUNA, managedSnapshot } from '../managed/managed-models-fixture'

import { ASK_SETTLES_MS, ASK_TEXT, ASK_WORDS, AthenaProjectAskDialog, thereWords } from './ask-dialog'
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
const button = (name: string) => screen.getByRole('button', { name })

/** The question takes an answer now: the focus is on the no. */
const settled = (no: string) => waitFor(() => expect(globalThis.document.activeElement).toBe(button(no)))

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
  expect(screen.getByTestId('athena-dialog-chat').textContent).toBe('Asked in the chatCount readsIn your projectPilot')
  expect(shown.textContent).toContain('scripts/count.py')
  expect(screen.getByTestId('athena-project-ask-there').textContent).toBe(ASK_TEXT.replaces)
  expect(shown.textContent).toContain(ASK_TEXT.more(1))
  // Enter, as the dialog opens, is no yes.
  expect(globalThis.document.activeElement).not.toBe(screen.getByRole('button', { name: ASK_WORDS.write.yes }))

  await settled(ASK_WORDS.write.no)
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: ASK_WORDS.write.yes })))
  expect(main.answerAsk).toHaveBeenLastCalledWith({ id: '1', yes: true })

  expect(await screen.findByRole('dialog', { name: ASK_WORDS.cancel_job.title })).toBeTruthy()
  await settled(ASK_WORDS.cancel_job.no)
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: ASK_WORDS.cancel_job.no })))
  expect(main.answerAsk).toHaveBeenLastCalledWith({ id: '2', yes: false })
  await waitFor(() => expect(screen.queryByTestId('athena-project-ask-dialog')).toBeNull())
})

test('Escape is a no, and an answer main did not take is said', async () => {
  const main = openWith([write('1')])

  await dialog()
  await settled(ASK_WORDS.write.no)
  main.answerAsk.mockRejectedValueOnce(new Error('gone'))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: ASK_WORDS.write.yes })))
  expect(screen.getByRole('alert').textContent).toBe(ASK_TEXT.failed)

  await act(async () => void fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }))
  expect(main.answerAsk).toHaveBeenLastCalledWith({ id: '1', yes: false })
})

test('a question that comes up takes no answer in its first moment: not a click, Escape or the X meant for the one before', async () => {
  vi.useFakeTimers()

  try {
    const main = openWith([])

    await act(async () => {})
    main.push([write('1'), write('2', { kind: 'delete' })])
    act(() => vi.advanceTimersByTime(ASK_SETTLES_MS))
    await act(async () => void fireEvent.click(button(ASK_WORDS.write.yes)))
    expect(main.answerAsk).toHaveBeenCalledTimes(1)

    for (const early of [
      () => fireEvent.click(button(ASK_WORDS.delete.yes)),
      () => fireEvent.click(button(ASK_WORDS.delete.no)),
      () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }),
      () => act(() => vi.advanceTimersByTime(ASK_SETTLES_MS - 50)),
      () => fireEvent.click(button(ASK_WORDS.delete.yes))
    ]) {
      await act(async () => void early())
      expect(main.answerAsk).toHaveBeenCalledTimes(1)
    }

    act(() => vi.advanceTimersByTime(50))
    expect(globalThis.document.activeElement).toBe(button(ASK_WORDS.delete.no))
    await act(async () => void fireEvent.click(button(ASK_WORDS.delete.yes)))
    expect(main.answerAsk).toHaveBeenLastCalledWith({ id: '2', yes: true })
  } finally {
    vi.useRealTimers()
  }
})

test('where it goes comes first, each text has its own bounds, and a write shows its size and how it begins', async () => {
  const main = openWith([write('1', { begins: '#!/bin/bash\nrm -r data', from: `/work/${'long '.repeat(400)}`, kind: 'upload', size: 2048, subject: 'data/a.txt' })])
  const shown = await dialog()
  const facts = () => [...shown.querySelectorAll('dt')].map(term => term.textContent)

  expect(facts()).toEqual([ASK_WORDS.upload.subject, ASK_WORDS.upload.name, ASK_TEXT.upload, ASK_TEXT.size, ASK_TEXT.begins])
  expect(shown.textContent).toContain('2.0 KB')
  expect([...shown.querySelectorAll('dd')].every(value => /max-h-\S+/.test(value.className) && value.className.includes('overflow-y-auto'))).toBe(true)

  main.push([write('2', { size: 0 })])
  expect((await dialog()).textContent).toContain(`${ASK_TEXT.size}0 B`)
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
