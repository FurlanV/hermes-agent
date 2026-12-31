/**
 * Test fixture for F39 slice 13: stand-ins for what main does to bring a project's files where they are needed. Each
 * answers as if it went well; a test gives the other answers. What main really does is tested in
 * electron/athena/project-git.test.ts, project-copies.test.ts, project-move.test.ts and project-bring.test.ts.
 */

import { vi } from 'vitest'

import type {
  AthenaProjectBringApi,
  MeasuredFile,
  ProjectMove,
  ResultsRule,
  ResultsView,
  RunResultFile
} from '../../../electron/athena/project-bring-types'

import { $bringing, $projectMoves, $projectResults } from './bring-store'
import { $broughtFiles } from './file-store'
import { PROJECT } from './work-fixture'

type Calls = Omit<AthenaProjectBringApi, 'onFilesChanged'>

export interface FakeBring {
  main: { [Call in keyof Calls]: ReturnType<typeof vi.fn<Calls[Call]>> } & Pick<AthenaProjectBringApi, 'onFilesChanged'>
  moves: ProjectMove[]
  results: Extract<ResultsView, { status: 'ok' }>
  /** Main brought files of the project. */
  tell: () => void
}

export const moveOf = (from: string, to: string, over: Partial<ProjectMove> = {}): ProjectMove => ({
  at: '2026-12-10T08:00:00.000Z',
  done: null,
  from,
  id: '0123456789abcdef',
  original: null,
  problem: null,
  size: null,
  state: 'moving',
  to,
  ...over
})

export const dropped = (name: string, size: number, over: Partial<MeasuredFile> = {}): MeasuredFile => ({
  count: null,
  kind: 'file',
  more: false,
  name,
  path: `/Users/someone/Downloads/${name}`,
  secret: false,
  size,
  ...over
})

export const resultsOf = (location: string, files: RunResultFile[]) => ({
  at: '2026-12-10T08:00:00.000Z',
  files,
  item: 'w_1',
  location,
  token: '0000000000000001'
})

export function fakeBring(measured: MeasuredFile[] = []): FakeBring {
  const listeners = new Set<(project: string) => void>()

  const fake: FakeBring = {
    main: {
      clone: vi.fn(async ({ address, parent }) => ({
        path: `${parent}/${address.split(/[/:]/).at(-1)!.replace(/\.git$/, '')}`,
        status: 'cloned' as const
      })),
      cloneStop: vi.fn(async () => undefined),
      copyHere: vi.fn(async ({ path }) => ({ path: `/Users/someone/hpc-results/${path}`, status: 'copied' as const })),
      measure: vi.fn(async () => ({ files: measured, left: 0, status: 'measured' as const })),
      move: vi.fn(async ({ from }) => {
        const move = moveOf(`/hpf/scratch/lab/${from.path}`, `/hpf/projects/lab/cohort/${from.path.split('/').at(-1)}`)

        fake.moves = [move]

        return { move, status: 'started' as const }
      }),
      moves: vi.fn(async () => ({ moves: structuredClone(fake.moves), status: 'ok' as const })),
      onFilesChanged: listener => {
        listeners.add(listener)

        return () => listeners.delete(listener)
      },
      pull: vi.fn(async () => ({ commits: 2, status: 'pulled' as const })),
      results: vi.fn(async () => structuredClone(fake.results)),
      sendToHpc: vi.fn(async ({ path }) => ({
        path: `/hpf/projects/lab/cohort/${path.split('/').at(-1)}`,
        status: 'copied' as const
      })),
      setResultsRule: vi.fn(async ({ rule }: { rule: Partial<ResultsRule> }) => {
        fake.results = { ...fake.results, rule: { ...fake.results.rule, ...rule } }

        return structuredClone(fake.results)
      })
    },
    moves: [],
    results: {
      folder: '/Users/someone/Documents/Athena/Cohort study/hpc-results',
      rule: { copy: true, maxMb: 50, synced: false },
      runs: [],
      status: 'ok',
      sync: null
    },
    tell: () => listeners.forEach(listener => listener(PROJECT))
  }

  return fake
}

export function forgetBrought(): void {
  $bringing.set({})
  $broughtFiles.set({})
  $projectMoves.set({})
  $projectResults.set({})
}
