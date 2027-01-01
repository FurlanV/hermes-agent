// F39 slice 03: the line under a project's name in the left panel, each of its words and which one wins, and the
// chats, jobs and tickets it is made of.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { $workspaceIsPage } from '@/app/routes'
import { createClientSessionState } from '@/lib/chat-runtime'
import { $projectOwnerBySessionId, $projects, $projectTree } from '@/store/projects'
import { $selectedStoredSessionId, $sessions } from '@/store/session'
import { $sessionStates } from '@/store/session-states'

import { LAB_ID, LAB_PATH, MINE_ID } from '../folders/folder-tree-fixture'
import { applyFoldersConfig } from '../folders/folders-fixture'
import { $projectTreeOwner } from '../folders/new-chat-scope'
import { $hpcCluster } from '../managed/hpc-cluster'
import { $hpcJobsView } from '../managed/hpc-jobs-view'
import { $jobFailures } from '../managed/job-attention-store'
import { chat, preparePanel, treeFor } from '../panel/panel-fixture'

import { $projectOfChat, $projectOfOpenChat, $rowLines, type ProjectFacts, rowLine } from './row-line'
import { $workSummary, type WorkSummary } from './summary'
import { connectionIs } from './work-fixture'

vi.mock('@/store/gateway', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activeGateway: vi.fn(() => null),
  ensureActiveGatewayOpen: vi.fn(async () => null)
}))

const NOW = 1_800_000_000
const DAY = 86_400

const facts = (over: Partial<ProjectFacts> = {}): ProjectFacts => ({
  failed: 0,
  lastUsed: NOW,
  needsYou: 0,
  queued: {},
  running: {},
  unread: 0,
  working: 0,
  ...over
})

describe('the line', () => {
  test.each([
    [{ needsYou: 1 }, '1 needs you'],
    [{ needsYou: 3 }, '3 need you'],
    [{ failed: 1 }, 'Job failed'],
    [{ failed: 2 }, '2 jobs failed'],
    [{ running: { hpc: 1 } }, 'Job running on HPC'],
    [{ running: { expedition: 1 } }, 'Job running on Expedition'],
    [{ running: { expedition: 1, hpc: 2 } }, '3 jobs running'],
    [{ queued: { hpc: 1 } }, 'Job queued on HPC'],
    [{ queued: { hpc: 4 } }, '4 jobs queued'],
    [{ working: 1 }, 'Athena is working'],
    [{ unread: 1 }, '1 unread chat'],
    [{ unread: 2 }, '2 unread chats'],
    [{ lastUsed: NOW - DAY }, 'Quiet for 1 day'],
    [{ lastUsed: NOW - 6 * DAY - 60 }, 'Quiet for 6 days'],
    [{ lastUsed: NOW - DAY + 60 }, 'Nothing waiting'],
    [{ lastUsed: 0 }, 'Nothing waiting']
  ] as const)('%o: %s', (over, text) => {
    expect(rowLine(facts(over), NOW)).toEqual({ needsYou: 'needsYou' in over, text })
  })

  test('what needs the user comes first, then failed, running, queued, at work, unread and quiet', () => {
    const all: (keyof ProjectFacts)[] = ['needsYou', 'failed', 'running', 'queued', 'working', 'unread']

    let known = facts({
      failed: 1,
      lastUsed: NOW - 9 * DAY,
      needsYou: 1,
      queued: { hpc: 1 },
      running: { hpc: 1 },
      unread: 1,
      working: 1
    })

    const said = all.map(key => {
      const { text } = rowLine(known, NOW)
      known = { ...known, [key]: facts()[key] }

      return text
    })

    expect(said).toEqual([
      '1 needs you',
      'Job failed',
      'Job running on HPC',
      'Job queued on HPC',
      'Athena is working',
      '1 unread chat'
    ])
    expect(rowLine(known, NOW).text).toBe('Quiet for 9 days')
  })
})

describe('what the window knows', () => {
  let restore = () => {}

  const work = (over: Partial<WorkSummary> = {}) =>
    $workSummary.set(
      new Map([[LAB_ID, { active_at: null, needs_you: 0, project_id: LAB_ID, queued: {}, running: {}, ...over }]])
    )

  const show = (...chats: ReturnType<typeof chat>[]) => {
    $sessions.set(chats)
    $projectTree.set(treeFor(chats))
  }

  const line = (id = LAB_ID) => $rowLines.get().get(id)?.text

  beforeEach(() => {
    restore = preparePanel([], { F19: 'on', F20: 'on', F39: 'on' })
    $workSummary.set(new Map())
    show(chat('lab-1', LAB_PATH, 1))
  })

  afterEach(() => {
    restore()
    $workSummary.set(null)
    $sessions.set([])
    $sessionStates.set({})
    $jobFailures.set({ seen: [], unseen: [] })
    $hpcCluster.set(null)
    $hpcJobsView.set({ accountingRead: true, at: null, failure: null, jobs: [], loading: false, queueRead: true })
    $selectedStoredSessionId.set(null)
    $workspaceIsPage.set(false)
    $projectTreeOwner.set(null)
  })

  test('nothing is said before the plugin has answered, and with row F39 or the look off', () => {
    expect(line()).toBe('Nothing waiting')
    $workSummary.set(null)
    expect(line()).toBeUndefined()

    $workSummary.set(new Map())

    const rowOff: Record<string, 'off' | 'on'>[] = [{}, { F37: 'off', F39: 'on' }]

    for (const off of rowOff) {
      restore()
      restore = applyFoldersConfig(off)
      expect($rowLines.get().size).toBe(0)
      expect($projectOfChat.get().size).toBe(0)
    }
  })

  test('a chat in a folder below the project’s counts for the project, and one of another profile does not', () => {
    $projectTreeOwner.set({ connectionId: null, profile: 'default' })
    $workSummary.set(new Map())
    show(
      chat('below', `${LAB_PATH}/analysis/first`, 60 * 24 * 3),
      chat('near', `${LAB_PATH}-old`, 1),
      chat('other', LAB_PATH, 1, { profile: 'other' })
    )
    // The tree is a snapshot from before these chats.
    $projectTree.set(treeFor([]))

    expect($projectOfChat.get().get('below')).toBe(LAB_ID)
    expect($projectOfChat.get().get('near')).not.toBe(LAB_ID)
    expect($projectOfChat.get().has('other')).toBe(false)
    expect(line()).toBe('Quiet for 3 days')
  })

  test('a ticket and a chat that asks count together', () => {
    work({ needs_you: 1 })
    expect(line()).toBe('1 needs you')
    $sessionStates.set({ run: { ...createClientSessionState('lab-1'), needsInput: true } })
    expect(line()).toBe('2 need you')
    expect(line(MINE_ID)).toBe('Nothing waiting')
  })

  test('the jobs of tickets and those of chats count together, and a failure until it was seen', () => {
    $hpcCluster.set({
      host: 'h',
      saved: true,
      settings: { account: null, partition: null, projectFolder: '/x', username: 'u' },
      signedIn: true
    })
    connectionIs({ cluster: true, state: 'connected' })
    const job = { account: '', array: false, athena: true, chat: 'lab-1', elapsed: '12:04', ended: '', id: '1', name: 'x', nodes: '1', partition: '', phase: 'waiting', reason: '', state: 'PENDING', timeLimit: '1:00:00' } as const
    $hpcJobsView.set({
      accountingRead: true,
      at: Date.now(),
      failure: null,
      jobs: [job, { ...job, chat: 'no-such-chat', id: '2' }],
      loading: false,
      queueRead: true
    })
    expect(line()).toBe('Job queued on HPC')

    work({ queued: { hpc: 1 } })
    expect(line()).toBe('2 jobs queued')
    work({ running: { hpc: 1 } })
    expect(line()).toBe('Job running on HPC')

    $jobFailures.set({ seen: [], unseen: [{ chat: 'lab-1', key: 'hpc:9', place: 'hpc', state: 'failed' }] })
    expect(line()).toBe('Job failed')
  })

  test('a ticket that changed today keeps the project from being quiet', () => {
    show(chat('lab-1', LAB_PATH, 60 * 24 * 6))
    expect(line()).toBe('Quiet for 6 days')
    work({ active_at: Math.floor(Date.now() / 1000) - 60 })
    expect(line()).toBe('Nothing waiting')
  })

  test('the project of the chat in the main area, not while a page is there', () => {
    $selectedStoredSessionId.set('lab-1')
    expect($projectOfOpenChat.get()).toBe(LAB_ID)
    $workspaceIsPage.set(true)
    expect($projectOfOpenChat.get()).toBeNull()
  })

  test('200 projects with 2,000 chats are read in one pass', () => {
    const folder = (at: number) => `/work/project-${at}`
    const ids = Array.from({ length: 200 }, (_, at) => `p_${at}`)
    const [node] = treeFor([]).slice(1)
    const [info] = $projects.get()

    $projects.set(
      ids.map((id, at) => ({ ...info!, folders: [{ ...info!.folders[0]!, path: folder(at) }], id, primary_path: folder(at) }))
    )
    $projectTree.set(ids.map((id, at) => ({ ...node!, id, path: folder(at) })))
    $sessions.set(Array.from({ length: 2000 }, (_, at) => chat(`c-${at}`, folder(at % 200), at)))
    expect($projectOwnerBySessionId.get().size).toBe(0)

    const start = performance.now()
    expect($rowLines.get().size).toBe(200)
    // Generous: about 60 ms on a laptop. It fails when the work grows with projects times chats squared.
    expect(performance.now() - start).toBeLessThan(2000)
  })
})
