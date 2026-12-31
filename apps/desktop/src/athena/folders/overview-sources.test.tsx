// F37 slice 28: the source after a line of the overview, and what a click on it opens.
import type { OverviewSource } from '@hermes/shared'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'

import { $routeRequest } from '@/store/recovery-requests'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { applyFoldersConfig } from './folders-fixture'
import { chatSource, fileSource, OVERVIEW_FOLDER, YOU } from './overview-fixture'
import { LineSources, PlaceMark, sourceView } from './overview-sources'
import { OVERVIEW_TEXT as TEXT } from './overview-text'

vi.mock('@/lib/desktop-fs', async importOriginal => ({
  ...((await importOriginal()) as Record<string, unknown>),
  isDesktopFsRemoteMode: vi.fn(() => false),
  revealDesktopPath: vi.fn(async () => undefined)
}))

// F39 slice 16: what opens a chat at a message has its own tests.
vi.mock('./open-source', () => ({ openSource: vi.fn(async () => undefined) }))

const fs = await import('@/lib/desktop-fs')
const { openSource } = await import('./open-source')
const openExternal = vi.fn(async () => undefined)

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  $routeRequest.set(null)
  ;(window as { hermesDesktop?: unknown }).hermesDesktop = { openExternal }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.mocked(fs.isDesktopFsRemoteMode).mockReturnValue(false)
  delete (window as { hermesDesktop?: unknown }).hermesDesktop
})

const show = (...sources: OverviewSource[]) => render(<LineSources folder={OVERVIEW_FOLDER} sources={sources} />)

test('a chat opens', () => {
  show(chatSource('chat 1', 'Annotate both cohorts', 'the rates match'))
  fireEvent.click(screen.getByRole('button', { name: TEXT.openChat('Annotate both cohorts') }))
  expect($routeRequest.get()?.path).toBe('/chat%201')
})

test('with row F39b on, a chat opens at the message the line comes from', () => {
  const said = { ...chatSource('chat 1', 'Annotate both cohorts', 'the rates match'), message: 'm-1' }
  const open = () => fireEvent.click(screen.getByRole('button', { name: TEXT.openChat('Annotate both cohorts') }))
  let restore = applyFoldersConfig({ F19: 'on', F20: 'on', F39: 'on' })

  show(said)
  open()
  expect(openSource).not.toHaveBeenCalled()
  expect($routeRequest.get()?.path).toBe('/chat%201')

  restore()
  restore = applyFoldersConfig({ F19: 'on', F20: 'on', F39: 'on', F39b: 'on' })
  $routeRequest.set(null)
  open()
  expect(openSource).toHaveBeenCalledExactlyOnceWith('chat 1', 'm-1')
  expect($routeRequest.get()).toBeNull()
  restore()
})

test('"you" and a deleted chat are no links', () => {
  const { container } = show(YOU)

  expect(container.textContent).toBe('·you')
  cleanup()
  // Whatever else the backend still has of it.
  show({ ...chatSource('chat-0', 'Old title'), gone: true })
  expect(screen.getByText(TEXT.deletedChat)).toBeTruthy()
  cleanup()
  show({ ...fileSource('files/methods.docx'), gone: true })
  expect(screen.getByText(TEXT.deletedChat)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

test.each([
  ['a path in the project', 'files/2026/table.csv', 'table.csv', `${OVERVIEW_FOLDER}/files/2026/table.csv`],
  ['a full path', '/tmp/a b.csv', 'a b.csv', '/tmp/a b.csv'],
  // What a chat reads of a document is its text copy. The user knows the document.
  ['a text copy', '.athena/text/2026/methods.docx.md', 'methods.docx', `${OVERVIEW_FOLDER}/files/2026/methods.docx`],
  [
    'a text copy by its full path',
    `${OVERVIEW_FOLDER}/.athena/text/methods.docx.md`,
    'methods.docx',
    `${OVERVIEW_FOLDER}/files/methods.docx`
  ],
  ['a Windows path', 'C:\\data\\table.csv', 'table.csv', 'C:\\data\\table.csv']
])('%s is shown in its folder, never run', async (_, path, name, full) => {
  show(fileSource(path))
  fireEvent.click(screen.getByRole('button', { name: TEXT.showFile(name) }))
  await vi.waitFor(() => expect(fs.revealDesktopPath).toHaveBeenCalledExactlyOnceWith(full))
  expect(openExternal).not.toHaveBeenCalled()
})

test('a web address opens in the browser', () => {
  show(fileSource('https://gnomad.broadinstitute.org/news/v4'))
  fireEvent.click(screen.getByRole('button', { name: TEXT.openPage('gnomad.broadinstitute.org/news/v4') }))
  expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://gnomad.broadinstitute.org/news/v4')
})

test('nothing else is opened: another kind of address, or a file on another computer', () => {
  expect(sourceView(fileSource('smb://server/x'), OVERVIEW_FOLDER).open).toBeUndefined()
  expect(sourceView(fileSource('files/a.csv'), null).open).toBeUndefined()

  vi.mocked(fs.isDesktopFsRemoteMode).mockReturnValue(true)
  expect(sourceView(fileSource('files/a.csv'), OVERVIEW_FOLDER)).toEqual({ detail: 'files/a.csv', name: 'a.csv' })
})

test('of several, the first is named and "+2" lists the others with their words', async () => {
  show(chatSource('chat-0', 'First', 'one'), chatSource('chat-1', 'Second', 'two'), {
    ...chatSource('chat-2', 'Third'),
    gone: true
  })
  expect(screen.queryByText('Second')).toBeNull()

  const more = screen.getByRole('button', { name: TEXT.moreSources(2) })

  expect(more.textContent).toBe('+2')
  fireEvent.click(more)

  const items = within(await screen.findByRole('dialog', { name: TEXT.moreSources(2) })).getAllByRole('listitem')

  expect(items.map(item => item.textContent)).toEqual(['Second“two”', TEXT.deletedChat])
  fireEvent.click(within(items[0]!).getByRole('button'))
  expect($routeRequest.get()?.path).toBe('/chat-1')
})

test('the words a line rests on are in the tooltip, by keyboard too', async () => {
  show(chatSource('chat-0', 'First', 'x'.repeat(400)))
  fireEvent.keyDown(window, { key: 'Tab' })

  const link = screen.getByRole('button')

  fireEvent.pointerMove(link, { pointerType: 'mouse' })
  expect((await screen.findByRole('tooltip')).textContent).toBe(`“${'x'.repeat(300)}…”First`)
})

test('the mark of a place says which chats are told the line', () => {
  render(<PlaceMark places={['hpc', 'expedition']} />)

  const mark = screen.getByRole('note')

  expect(mark.textContent).toBe('HPC and Expedition')
  expect(mark.getAttribute('aria-label')).toContain('Only chats that used the HPC and Expedition are told this line.')
  expect(mark.tabIndex).toBe(0)
  cleanup()
  render(<PlaceMark places={[]} />)
  expect(screen.queryByRole('note')).toBeNull()
})
