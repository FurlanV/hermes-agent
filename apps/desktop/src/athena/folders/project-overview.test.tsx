// F37 slice 28, its first part: the overview the user writes on a project's page. The backend is a stand-in that keeps
// what it is given, as hermes_cli/athena_overview.py does.
import { JsonRpcGatewayError } from '@hermes/shared'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { applyFoldersConfig } from './folders-fixture'
import { $projectOverviews, OVERVIEW_PARTS, OVERVIEW_SET_RPC, type OverviewPart } from './overview'
import { ProjectOverviewSection, OVERVIEW_TEXT as TEXT } from './project-overview'

vi.mock('@/store/gateway', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  activeGateway: vi.fn(),
  ensureActiveGatewayOpen: vi.fn()
}))

const gw = await import('@/store/gateway')

const ID = 'p_0a1b2c3d'

type Lines = Record<OverviewPart, string[]>

let stored: Lines
let refuse: Error | null

let restore = () => {}

const answer = () => ({
  ...Object.fromEntries(
    OVERVIEW_PARTS.map((part, at) => [part, stored[part].map((text, i) => ({ id: at * 10 + i, owner: 'user', text }))])
  ),
  updated_at: 1
})

const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
  if (method === OVERVIEW_SET_RPC) {
    if (refuse) {
      throw refuse
    }

    const sections = params!.sections as Lines
    stored = Object.fromEntries(
      OVERVIEW_PARTS.map(part => [part, sections[part].map(line => line.trim()).filter(Boolean)])
    ) as Lines
  }

  return answer()
})

beforeEach(() => {
  stored = { decided: [], now: [], open: [], question: [] }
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
  stored.question = ['Do the cohorts differ?']
  await show()
  fireEvent.click(button(TEXT.editLabel))
  expect(field('question').value).toBe('Do the cohorts differ?')

  fireEvent.change(field('now'), { target: { value: 'Rates match\n\n  Age left out ' } })
  await act(async () => void fireEvent.click(button(TEXT.save)))

  expect(request).toHaveBeenLastCalledWith(OVERVIEW_SET_RPC, {
    id: ID,
    profile: 'default',
    sections: {
      decided: [''],
      now: ['Rates match', '', '  Age left out '],
      open: [''],
      question: ['Do the cohorts differ?']
    }
  })
  expect(screen.queryByRole('textbox')).toBeNull()

  const now = screen.getAllByRole('definition')[1]!
  expect([...now.children].map(line => line.textContent)).toEqual(['Rates match', 'Age left out'])
  expect(write('now')).toBeNull()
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
