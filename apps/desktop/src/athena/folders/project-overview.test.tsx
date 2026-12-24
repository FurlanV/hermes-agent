// F37 slice 28: the overview on a project's page, which the user and Athena write. The backend is a stand-in that answers
// with what it holds, and for a save with what it is given.
import { JsonRpcGatewayError, type OverviewResult, type OverviewSetParams } from '@hermes/shared'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { applyFoldersConfig } from './folders-fixture'
import {
  $projectOverviews,
  OVERVIEW_GET_RPC,
  OVERVIEW_PARTS,
  OVERVIEW_PAUSE_RPC,
  OVERVIEW_SET_RPC,
  OVERVIEW_SUGGESTION_RPC,
  OVERVIEW_UNDO_RPC,
  type OverviewPart
} from './overview'
import { chatSource, OVERVIEW_ID as ID, line, overviewAnswer, update, writer } from './overview-fixture'
import { dayWords, updatedWords } from './overview-text'
import { ProjectOverviewSection, OVERVIEW_TEXT as TEXT } from './project-overview'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  activeGateway: vi.fn(),
  ensureActiveGatewayOpen: vi.fn()
}))

const gw = await import('@/store/gateway')

let stored: OverviewResult
let refuse: Error | null

let restore = () => {}

const request = vi.fn(async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
  if (method === OVERVIEW_SET_RPC) {
    if (refuse) {
      throw refuse
    }

    const { sections } = params as unknown as OverviewSetParams

    stored = {
      ...stored,
      ...Object.fromEntries(
        OVERVIEW_PARTS.map((part, at) => [part, sections[part].map(({ id, text }, i) => line(id ?? at * 10 + i, text))])
      )
    }
  }

  return structuredClone(stored)
})

beforeEach(() => {
  stored = overviewAnswer()
  refuse = null
  $projectOverviews.set({})
  vi.mocked(gw.activeGateway).mockReturnValue({ connectionState: 'open', request } as never)
  restore = applyFoldersConfig()
})

afterEach(() => {
  cleanup()
  restore()
  vi.clearAllMocks()
})

const show = async () => {
  render(<ProjectOverviewSection projectId={ID} />)
  await act(async () => await Promise.resolve())
}

const field = (part: OverviewPart) => screen.getByRole<HTMLTextAreaElement>('textbox', { name: TEXT.label[part] })
const write = (part: OverviewPart) => screen.queryByRole('button', { name: TEXT.write(TEXT.label[part]) })
const button = (name: string) => screen.getByRole('button', { name })
const part = (name: OverviewPart) => screen.getAllByRole('definition')[OVERVIEW_PARTS.indexOf(name)]!
const rows = (name: OverviewPart) => [...part(name).children].map(row => row.textContent!.trim().replace(/\s+/g, ' '))
const click = (name: string) => act(async () => void fireEvent.click(button(name)))

test('with nothing written, each of the four parts says what goes there, and a click writes in that one', async () => {
  await show()

  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(TEXT.title)
  expect(screen.getAllByRole('term').map(term => term.textContent)).toEqual(['Question', 'Now', 'Decided', 'Open'])

  for (const part of OVERVIEW_PARTS) {
    expect(write(part)!.textContent).toBe(TEXT.empty[part])
  }

  fireEvent.click(write('decided')!)
  expect(window.document.activeElement).toBe(field('decided'))
})

test('Save stores a line per point and shows what the backend kept', async () => {
  stored.question = [line(5, 'Do the cohorts differ?', { owner: 'athena' })]
  await show()
  fireEvent.click(button(TEXT.editLabel))
  expect(field('question').value).toBe('Do the cohorts differ?')

  fireEvent.change(field('now'), { target: { value: 'Rates match\n\n  Age left out ' } })
  await act(async () => void fireEvent.click(button(TEXT.save)))

  expect(request).toHaveBeenLastCalledWith(OVERVIEW_SET_RPC, {
    id: ID,
    profile: 'default',
    sections: {
      decided: [],
      now: [
        { id: null, text: 'Rates match' },
        { id: null, text: 'Age left out' }
      ],
      open: [],
      question: [{ id: 5, text: 'Do the cohorts differ?' }]
    },
    seen: [{ id: 5, text: 'Do the cohorts differ?' }]
  })
  expect(screen.queryByRole('textbox')).toBeNull()

  expect(rows('now')).toEqual(['Rates match ·you', 'Age left out ·you'])
  expect(write('now')).toBeNull()
  // Not on the page's body: the next Tab goes on from here.
  expect(window.document.activeElement).toBe(button(TEXT.editLabel))
})

test('Cancel keeps what was stored; ⌘Enter saves', async () => {
  await show()
  fireEvent.click(write('open')!)
  fireEvent.change(field('open'), { target: { value: 'Low depth?' } })
  fireEvent.click(button(TEXT.cancel))
  expect(write('open')).not.toBeNull()
  expect(request).not.toHaveBeenCalledWith(OVERVIEW_SET_RPC, expect.anything())

  fireEvent.click(write('open')!)
  fireEvent.change(field('open'), { target: { value: 'Low depth?' } })
  await act(async () => void fireEvent.keyDown(field('open'), { key: 'Enter', metaKey: true }))
  expect(screen.getByText('Low depth?')).toBeTruthy()
})

test.each([
  ['overview_too_long', TEXT.refused.overview_too_long!('Decided')],
  ['overview_too_many', TEXT.refused.overview_too_many!('Decided')]
])('a save refused as %s keeps the words and says what to change', async (reason, words) => {
  refuse = new JsonRpcGatewayError('no', { code: 5063, data: { reason, section: 'decided' } } as never)
  await show()
  fireEvent.click(write('decided')!)
  fireEvent.change(field('decided'), { target: { value: 'gnomAD v4.1' } })
  await act(async () => void fireEvent.click(button(TEXT.save)))

  expect(screen.getByRole('alert').textContent).toBe(words)
  expect(field('decided').value).toBe('gnomAD v4.1')

  // The next change takes the message away.
  fireEvent.change(field('decided'), { target: { value: 'v4.1' } })
  expect(screen.queryByRole('alert')).toBeNull()
})

test('another failure is said as it is', async () => {
  refuse = new Error('the disk is full')
  await show()
  fireEvent.click(write('now')!)
  await act(async () => void fireEvent.click(button(TEXT.save)))
  expect(within(screen.getByRole('alert')).getByText(/the disk is full/)).toBeTruthy()
})

test.each([
  ['row F37d off', { F37d: 'off' as const }],
  ['a backend that does not know it', {}]
])('with %s there is no section', async (name, features) => {
  restore()
  restore = applyFoldersConfig(features)

  if (name.startsWith('a backend')) {
    request.mockRejectedValueOnce(new Error('unknown method'))
  }

  await show()
  expect(screen.queryByRole('heading')).toBeNull()
  expect(request).toHaveBeenCalledTimes(name.startsWith('a backend') ? 1 : 0)
})

test('an older backend, which says nothing of Athena’s part, still has the page', async () => {
  request.mockResolvedValueOnce({ now: [{ id: 1, owner: 'user', text: 'Rates match' }], question: null, updated_at: 1 })
  await show()
  expect(rows('now')).toEqual(['Rates match'])
  expect(write('question')).not.toBeNull()
  expect(screen.getByText(TEXT.note)).toBeTruthy()
  expect(screen.queryByRole('button', { name: TEXT.undoLabel })).toBeNull()
})

describe('editing beside Athena', () => {
  test('a line Athena writes while the editor is open is in neither list; a changed one keeps its id', async () => {
    stored.now = [line(1, 'Rates match', { owner: 'athena' }), line(2, 'Age left out')]
    await show()
    await click(TEXT.editLabel)
    act(() =>
      $projectOverviews.set({
        [ID]: { ...$projectOverviews.get()[ID]!, now: [...stored.now, line(3, 'Written meanwhile')] }
      })
    )
    expect(field('now').value).toBe('Rates match\nAge left out')

    fireEvent.change(field('now'), { target: { value: 'Rates match\nAge and sex left out' } })
    await click(TEXT.save)
    expect(request).toHaveBeenLastCalledWith(
      OVERVIEW_SET_RPC,
      expect.objectContaining({
        sections: expect.objectContaining({
          now: [
            { id: 1, text: 'Rates match' },
            { id: 2, text: 'Age and sex left out' }
          ]
        }),
        seen: [
          { id: 1, text: 'Rates match' },
          { id: 2, text: 'Age left out' }
        ]
      })
    )
  })

  test('the editor says whose a line is, only where Athena writes', async () => {
    await show()
    await click(TEXT.editLabel)
    expect(screen.getByText(new RegExp(TEXT.yours))).toBeTruthy()
    cleanup()

    stored.writer = writer({ state: 'off' })
    await show()
    await click(TEXT.editLabel)
    expect(screen.queryByText(new RegExp(TEXT.yours))).toBeNull()
  })
})

describe('the heading', () => {
  test.each([
    ['on', TEXT.keeps],
    ['off', TEXT.note],
    ['paused', TEXT.paused],
    ['waiting', TEXT.waiting]
  ] as const)('without an update, %s', async (state, words) => {
    stored.writer = writer({ state })
    await show()
    expect(screen.getByText(words)).toBeTruthy()
    expect(screen.queryByRole('button', { name: TEXT.undoLabel })).toBeNull()
    expect(screen.queryByRole('button', { name: TEXT.resumeLabel }) !== null).toBe(state === 'paused')
  })

  test('while Athena reads it says so in the place of the sentence, and announces nothing', async () => {
    stored.update = update()
    stored.writer = writer({ working: true })
    await show()
    expect(screen.getByText(TEXT.working)).toBeTruthy()
    expect(screen.queryByText(updatedWords(stored.update))).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('Resume starts the updates again', async () => {
    stored.writer = writer({ state: 'paused' })
    await show()
    stored.writer = writer()
    await click(TEXT.resumeLabel)
    expect(request).toHaveBeenLastCalledWith(OVERVIEW_PAUSE_RPC, { id: ID, paused: false, profile: 'default' })
    expect(screen.getByText(TEXT.keeps)).toBeTruthy()
    expect(window.document.activeElement).toBe(button(TEXT.editLabel))
  })

  test('the sentence marks what changed in words and shows what was removed; again, and it is gone', async () => {
    stored.now = [line(1, 'Rates match', { changed: true, owner: 'athena' }), line(2, 'Age left out')]
    stored.update = update({ removed: ['Rates are being counted'] })
    await show()

    const sentence = button('Athena updated it today, 2 changes')

    expect(screen.queryByText(TEXT.changed)).toBeNull()
    fireEvent.click(sentence)
    expect(sentence.getAttribute('aria-pressed')).toBe('true')
    expect(rows('now').map(row => row.endsWith(TEXT.changed))).toEqual([true, false])

    const removed = screen.getByText('Rates are being counted')

    expect(removed.tagName).toBe('DEL')
    expect(screen.getByText(TEXT.removed)).toBeTruthy()

    fireEvent.click(sentence)
    expect(screen.queryByText(TEXT.changed)).toBeNull()
    expect(screen.queryByText('Rates are being counted')).toBeNull()
  })

  test('Undo names the update that is shown; the focus stays in the section', async () => {
    stored.update = update({ changes: 1, id: 12 })
    await show()
    expect(button('Athena updated it today, 1 change')).toBeTruthy()

    const undo = button(TEXT.undoLabel)

    undo.focus()
    stored.update = null
    await act(async () => {
      fireEvent.click(undo)
      // Twice by mistake is once.
      fireEvent.click(undo)
    })
    expect(request.mock.calls.filter(([method]) => method === OVERVIEW_UNDO_RPC)).toEqual([
      [OVERVIEW_UNDO_RPC, { id: ID, profile: 'default', update: 12 }]
    ])
    expect(screen.queryByRole('button', { name: TEXT.undoLabel })).toBeNull()
    expect(window.document.activeElement).toBe(button(TEXT.editLabel))
  })

  test('an update that is no longer the last one is not undone: the page says so and shows the new one', async () => {
    stored.update = update()
    await show()
    request.mockRejectedValueOnce(
      new JsonRpcGatewayError('no', { code: 5063, data: { reason: 'overview_not_last' } } as never)
    )
    stored.update = update({ changes: 3, id: 8 })
    await click(TEXT.undoLabel)
    expect(screen.getByRole('alert').textContent).toBe(TEXT.notLast)
    expect(request).toHaveBeenLastCalledWith(OVERVIEW_GET_RPC, { id: ID, profile: 'default' })
    expect(button('Athena updated it today, 3 changes')).toBeTruthy()

    await click(TEXT.undoLabel)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('the day is in words', () => {
    const now = new Date(2026, 11, 24, 9)
    const at = (...date: [number, number, number, number]) => new Date(...date).getTime() / 1000

    expect(dayWords(at(2026, 11, 24, 0), now)).toBe('today')
    // A clock that is a little ahead.
    expect(dayWords(at(2026, 11, 25, 1), now)).toBe('today')
    expect(dayWords(at(2026, 11, 23, 23), now)).toBe('yesterday')
    expect(dayWords(at(2026, 11, 18, 9), now)).toBe('on Dec 18')
    expect(dayWords(at(2025, 11, 18, 9), now)).toBe('on Dec 18, 2025')
    expect(updatedWords({ at: at(2026, 11, 18, 9), changes: 1 }, now)).toBe('Athena updated it on Dec 18, 1 change')
  })
})

describe('what Athena suggests for a line of the user’s', () => {
  const suggestion = {
    id: 4,
    kind: 'replace' as const,
    places: [],
    sources: [chatSource('chat-0', 'Rates')],
    text: 'v4.1'
  }

  test('the new text with its source; Accept and Dismiss name the line and send the answer', async () => {
    stored.decided = [line(1, 'gnomAD v4', { suggestion })]
    await show()
    expect(rows('decided')[0]).toBe(`gnomAD v4 ·you ${TEXT.suggests} v4.1 ·Rates ${TEXT.accept}${TEXT.dismiss}`)

    await click(TEXT.dismissLabel('gnomAD v4'))
    expect(request).toHaveBeenLastCalledWith(OVERVIEW_SUGGESTION_RPC, {
      accept: false,
      id: ID,
      profile: 'default',
      suggestion: 4
    })

    button(TEXT.acceptLabel('gnomAD v4')).focus()
    stored.decided = [line(1, 'v4.1')]
    await click(TEXT.acceptLabel('gnomAD v4'))
    expect(request).toHaveBeenLastCalledWith(OVERVIEW_SUGGESTION_RPC, expect.objectContaining({ accept: true }))
    expect(rows('decided')).toEqual(['v4.1 ·you'])
    expect(window.document.activeElement).toBe(button(TEXT.editLabel))
  })

  test('a line to take away: a question is answered, a decision is out of date', async () => {
    const remove = { ...suggestion, kind: 'remove' as const, text: '' }

    stored.open = [line(1, 'Low depth?', { suggestion: remove })]
    stored.decided = [line(2, 'gnomAD v4', { suggestion: remove })]
    await show()
    expect(rows('open')[0]).toContain('Athena thinks this is answered. Remove it?')
    expect(rows('decided')[0]).toContain('Athena thinks this is out of date. Remove it?')
  })
})

test('a line from the HPC has its mark', async () => {
  stored.now = [line(1, 'Job done', { places: ['hpc'] }), line(2, 'Rates match')]
  await show()
  expect(screen.getAllByRole('note').map(mark => mark.textContent)).toEqual(['HPC'])
})

test.each([
  [0, null],
  [1, '1 chat used the HPC or Expedition, and no model chosen for overviews may read it.'],
  [2, '2 chats used the HPC or Expedition, and no model chosen for overviews may read them.']
])('%i chats that no model may read', async (left_out, words) => {
  stored.writer = writer({ left_out })
  await show()
  expect(screen.queryByText(/no model chosen/)?.textContent ?? null).toBe(words)
})
