// F37 slice 07: with the Athena look on, an empty chat asks a question and offers up to four starter tasks. A click
// puts the task's text in the message box, with the cursor at its end, and sends nothing. Only tasks the user can do
// are there. The splash and the message box are the app's own; the client config is a stand-in.
import { AssistantRuntimeProvider, type ThreadMessageLike, useExternalStoreRuntime } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'

import { ChatBar } from '@/app/chat/composer'
import { I18nProvider } from '@/i18n'
import { TRANSLATIONS } from '@/i18n/catalog'
import { resetAppLocaleRegistry, resolveTranslations } from '@/i18n/registry'
import { $projectDialog } from '@/store/projects'
import { $messages } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { NEW_CHAT_HINT, REPLY_HINT, setAthenaBrandForTests } from '../brand-text'
import branding from '../branding.json'
import { $packageAccess, $toolPrefs } from '../catalog/tool-prefs'
import { $clientConfig, setClientConfigSnapshot } from '../managed/client-config'
import { installFeaturePolicy } from '../managed/feature-policy'
import { $hpcCluster } from '../managed/hpc-cluster'
import { AthenaSplash } from '../splash'

import { START_QUESTION } from './start-screen'
import { availableStarters, type Starter } from './starters'

vi.mock('@/store/windows', async importOriginal => ({ ...(await importOriginal<object>()), isHudWindow: () => false }))

const EVERY_TOOL = ['summarise-paper', 'python', 'hpc-cluster', 'literature-search']

interface Setup {
  features?: Record<string, 'off' | 'on'>
  mode?: 'off'
  tools?: string[]
}

const configure = ({ features, mode, tools = EVERY_TOOL }: Setup = {}) =>
  setClientConfigSnapshot({
    config: {
      features: { F19: 'on', F20: 'on', ...features },
      managed: { tools: mode ?? 'enforce' },
      tools: { available: tools, default_on: tools, experimental: [], locked_on: [] }
    },
    configVersion: 1,
    role: 'researcher',
    source: 'server'
  })

const hpc = (state: { saved: boolean; signedIn: boolean }) =>
  $hpcCluster.set({
    host: 'slogin.ccm.sickkids.ca',
    settings: { account: null, partition: null, projectFolder: '/hpf/x', username: 'researcher1' },
    ...state
  })

const onSubmit = vi.fn(async () => true)

function EmptyChat() {
  const runtime = useExternalStoreRuntime({
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: false,
    messages: [] as ThreadMessageLike[],
    onNew: async () => {}
  })

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MemoryRouter>
        <I18nProvider configClient={null} initialLocale="en">
          <AthenaSplash />
          <ChatBar
            busy={false}
            disabled={false}
            gateway={null}
            onCancel={vi.fn()}
            onSubmit={onSubmit}
            sessionId={null}
            state={{
              model: { canSwitch: false, model: 'gpt-6-sol', provider: 'athena' },
              tools: { enabled: false, label: '' },
              voice: { active: false, enabled: false }
            }}
          />
        </I18nProvider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  )
}

const settle = () => act(async () => await new Promise(resolve => setTimeout(resolve, 60)))

async function show(setup?: Setup) {
  configure(setup)
  const shown = render(<EmptyChat />)
  await settle()

  return shown
}

const tasks = () => {
  const list = document.querySelector('[data-slot="athena-start-tasks"]')

  return list ? [...list.querySelectorAll('button')] : []
}

const names = () => tasks().map(button => button.querySelector('[id$="-title"]')!.textContent)
const messageBox = () => document.querySelector<HTMLElement>('[data-slot="composer-rich-input"]')!

beforeAll(() => {
  stubResizeObserver()
  stubMenuDomApis()
})

beforeEach(() => {
  window.localStorage.clear()
  setAthenaBrandForTests(true)
  hpc({ saved: true, signedIn: true })
})

afterEach(() => {
  cleanup()
  setAthenaBrandForTests(null)
  resetAppLocaleRegistry()
  $clientConfig.set(null)
  $hpcCluster.set(null)
  $toolPrefs.set({})
  $packageAccess.set(null)
  onSubmit.mockClear()
})

describe('the start screen', () => {
  test('asks a question and offers four tasks, each with a title and a line', async () => {
    await show()

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(START_QUESTION)
    expect(names()).toEqual([
      'Summarize papers',
      'Start a project',
      'Explore a data file',
      'Check my HPC jobs'
    ])
    // What a screen reader says: the title as the name, the line as the description.
    expect(
      screen.getByRole('button', { description: 'Compare methods and findings', name: 'Summarize papers' })
    ).not.toBeNull()
  })

  test('has the name of the agent as text, and the hospital as a small logo before it', async () => {
    await show()
    const name = document.querySelector('[data-slot="athena-start-name"]')!
    const logo = name.querySelector('img')!

    expect([...name.childNodes].map(node => (node === logo ? logo.alt : node.textContent)).join('')).toBe('SickKids Athena')
    expect(name.compareDocumentPosition(screen.getByRole('heading', { level: 1 })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('"Start a project" opens the dialog that makes one, and leaves the message box alone', async () => {
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Start a project' }))

    expect($projectDialog.get()?.mode).toBe('create')
    expect(messageBox().textContent).toBe('')
    $projectDialog.set(null)
  })

  test.each([
    'Summarize papers',
    'Explore a data file',
    'Check my HPC jobs',
    'Look up a gene or variant'
  ])('"%s" fills the message box, the cursor at its end, and sends nothing', async name => {
    // Without projects the last one is there too.
    await show({ features: { F18: 'off' } })
    fireEvent.click(screen.getByRole('button', { name }))
    await settle()

    const text = messageBox().textContent!
    const range = window.getSelection()!.getRangeAt(0).cloneRange()

    expect(text.length).toBeGreaterThan(20)
    expect(document.activeElement).toBe(messageBox())
    expect(messageBox().contains(range.startContainer)).toBe(true)
    range.setEnd(messageBox(), messageBox().childNodes.length)
    expect(range.toString()).toBe('')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  test('the keyboard reaches each task: native buttons, in the tab order', async () => {
    await show()

    for (const task of tasks()) {
      expect(task.tagName).toBe('BUTTON')
      expect(task.tabIndex).toBe(0)
      expect(task.closest('[aria-hidden="true"], [inert]')).toBeNull()
      act(() => task.focus())
      expect(document.activeElement).toBe(task)
    }
  })

  test('with row F37 off the splash and the hints are as before', async () => {
    await show({ features: { F37: 'off' } })

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(branding.display)
    expect(screen.getByText(branding.tagline)).not.toBeNull()
    expect(tasks()).toEqual([])
    expect(resolveTranslations('en').composer.newSessionPlaceholders).toHaveLength(7)
  })
})

describe('which tasks are there', () => {
  test.each<[string, Setup, { saved: boolean; signedIn: boolean }]>([
    ['HPC is off for the role', { features: { F19: 'off' } }, { saved: true, signedIn: true }],
    ['HPC is not set up', {}, { saved: false, signedIn: false }],
    ['the HPC capability is not allowed', { tools: ['python', 'literature-search'] }, { saved: true, signedIn: true }]
  ])('%s: its task is not there, and the others close the gap', async (_name, setup, state) => {
    hpc(state)
    await show(setup)

    expect(names()).toEqual(['Summarize papers', 'Start a project', 'Explore a data file', 'Look up a gene or variant'])
  })

  test.each(['F18', 'F18p'])('projects are off for the role (row %s): no "Start a project"', async row => {
    onTestFinished(installFeaturePolicy())
    await show({ features: { [row]: 'off' } })

    expect(names()).toEqual([
      'Summarize papers',
      'Explore a data file',
      'Check my HPC jobs',
      'Look up a gene or variant'
    ])
    expect(screen.queryByRole('button', { name: /^Project: / })).toBeNull()
  })

  test('only tasks with a capability the role has', async () => {
    await show({ tools: ['python'] })
    expect(names()).toEqual(['Start a project', 'Explore a data file'])
  })

  test('none: the question alone', async () => {
    await show({ features: { F18: 'off' }, tools: [] })
    expect(names()).toEqual([])
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(START_QUESTION)
  })

  test('a capability the user turned off takes its task away', async () => {
    await show()
    act(() => $toolPrefs.set({ python: false }))
    expect(names()).not.toContain('Explore a data file')
  })

  test('capabilities are not managed: every task', async () => {
    await show({ mode: 'off', tools: [] })
    expect(names()).toHaveLength(4)
  })

  test('at most four, in order: a task before the last one takes its place', () => {
    const starter = (id: string): Starter => ({
      available: () => true,
      icon: () => null,
      id,
      line: id,
      run: () => {},
      title: id
    })

    const shown = availableStarters({ can: () => true, hpcSetUp: true, projects: true }, ['a', 'b', 'c', 'd', 'e'].map(starter))

    expect(shown.map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('the hint in a new chat', () => {
  const hints = (locale: 'de' | 'en') => resolveTranslations(locale).composer.newSessionPlaceholders

  test('is always the same, also when the look is turned on while the app runs', async () => {
    configure({ features: { F37: 'off' } })
    expect(hints('en')).toHaveLength(7)

    configure()
    expect(hints('en')).toEqual([NEW_CHAT_HINT])
    expect(TRANSLATIONS.en.composer.newSessionPlaceholders).toHaveLength(7)

    await show()
    expect(messageBox().getAttribute('data-placeholder')).toBe(NEW_CHAT_HINT)
  })

  test('is another one once the chat has messages, and goes back when it is emptied', async () => {
    await show()
    act(() => $messages.set([{ id: 'u1', parts: [{ text: 'hello', type: 'text' }], role: 'user' }]))
    expect(messageBox().getAttribute('data-placeholder')).toBe(REPLY_HINT)
    expect(REPLY_HINT).toBe('Reply to Athena')

    act(() => $messages.set([]))
    expect(messageBox().getAttribute('data-placeholder')).toBe(NEW_CHAT_HINT)
  })

  test('other languages keep theirs, and a stock build keeps them all', () => {
    configure()
    expect(hints('de')).toHaveLength(TRANSLATIONS.de.composer.newSessionPlaceholders.length)

    setAthenaBrandForTests(false)
    expect(hints('en')).toBe(TRANSLATIONS.en.composer.newSessionPlaceholders)
  })
})
