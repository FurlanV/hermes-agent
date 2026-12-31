/**
 * Test fixture for F39 slice 15: `fakeBacklog` for a project that opens on its start page. The stand-in keeps the brief
 * and the draft as the plugin and hermes do; which files and chats are read is tested there.
 */

import type { OverviewLine, OverviewResult, OverviewText } from '@hermes/shared'

import { chatSource, fileSource, line, overviewAnswer, YOU } from '../folders/overview-fixture'

import { fakeBacklog, type FakeBacklog } from './backlog-fixture'
import type { BacklogFile } from './backlog-store'
import type { FirstDraft, StartContents } from './start-store'
import { refusedBy } from './work-fixture'

export const draftOf = (over: Partial<FirstDraft> = {}): FirstDraft => ({
  chats: 1,
  files: ['README.md', 'notes/count.md'],
  model: 'on',
  on: true,
  state: 'done',
  why: '',
  ...over
})

export const fromFile = (id: number, text: string, path: string): OverviewLine =>
  line(id, text, { owner: 'athena', sources: [{ ...fileSource(path, text), session_id: null, title: null }] })

export const fromChat = (id: number, text: string, title: string): OverviewLine =>
  line(id, text, { owner: 'athena', sources: [chatSource('chat-1', title, text)] })

/** A line of each part. */
export const fourLines = (): Partial<OverviewResult> => ({
  decided: [fromFile(3, 'Each colony is counted twice', 'notes/count.md')],
  now: [fromChat(2, 'The spring counts are being cleaned', 'Clean the counts')],
  open: [fromFile(4, 'Are the 2019 counts complete?', 'notes/count.md')],
  question: [fromFile(1, 'Do herons nest later after a cold spring?', 'README.md')]
})

export interface FakeStart extends FakeBacklog {
  brief: OverviewResult
  /** Null: the project opens on its tabs. */
  contents: null | StartContents
  draft: FirstDraft
  /** Of `start.open` with `again`: what the draft is then. */
  second: FirstDraft
}

const PARTS = ['question', 'now', 'decided', 'open'] as const

export function fakeStart(
  activeGateway: unknown,
  brief: Partial<OverviewResult> = fourLines(),
  files: BacklogFile[] = []
): FakeStart {
  const fake = Object.assign(fakeBacklog(activeGateway, [], files), {
    brief: overviewAnswer(brief),
    contents: { chats: 1, files: 12, more_files: false },
    draft: draftOf(),
    second: draftOf()
  }) as FakeStart

  const others = fake.request.getMockImplementation()!

  fake.folder.there = files.length > 0
  fake.request.mockImplementation(async (method, params) => {
    switch (method.replace('plugin.athena_projects.', '')) {
      case 'overview.get':
        return structuredClone(fake.brief)
      case 'overview.set': {
        const sections = params!.sections as Record<(typeof PARTS)[number], OverviewText[]>
        const old = new Map(PARTS.flatMap(part => fake.brief[part].map(one => [one.id, one] as const)))

        for (const part of PARTS) {
          fake.brief[part] = sections[part].map(({ id = null, text }, at) =>
            id !== null && old.get(id)?.text === text ? old.get(id)! : line(id ?? 100 + at, text, { sources: [YOU] })
          )
        }

        return structuredClone(fake.brief)
      }

      case 'start.draft':
        return { draft: fake.draft }

      case 'start.finish':
        if (params!.empty) {
          fake.brief = { ...fake.brief, ...Object.fromEntries(PARTS.map(part => [part, fake.brief[part].filter(({ owner }) => owner === 'user')])) }
        }

        fake.contents = null

        return { show: false }

      case 'start.get':
        return fake.contents ? { show: true, ...fake.contents } : { show: false }

      case 'start.open':
        if (!fake.contents) {
          throw refusedBy('stale: This project was started already.')
        }

        fake.draft = params!.again ? fake.second : fake.draft

        return { draft: fake.draft }

      default:
        return others(method, params)
    }
  })

  return fake
}
