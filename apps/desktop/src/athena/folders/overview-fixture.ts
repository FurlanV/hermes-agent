/** Test fixture for a project's overview (F37 slice 28): answers as the backend gives them. */

import type { OverviewLine, OverviewResult, OverviewSource, OverviewUpdate, OverviewWriter } from '@hermes/shared'

export const OVERVIEW_ID = 'p_0a1b2c3d'
export const OVERVIEW_FOLDER = '/Users/someone/Documents/Athena/Grant 2027'

export const YOU: OverviewSource = { gone: false, kind: 'user' }

export const chatSource = (session_id: string, title: string, quote: null | string = null): OverviewSource => ({
  gone: false,
  kind: 'chat',
  quote,
  session_id,
  title
})

export const fileSource = (path: string, quote: null | string = null): OverviewSource => ({
  gone: false,
  kind: 'file',
  path,
  quote,
  session_id: 'chat-0',
  title: 'Read the methods'
})

export const line = (id: number, text: string, more: Partial<OverviewLine> = {}): OverviewLine => ({
  changed: false,
  id,
  owner: 'user',
  places: [],
  sources: [YOU],
  suggestion: null,
  text,
  ...more
})

export const update = (more: Partial<OverviewUpdate> = {}): OverviewUpdate => ({
  at: Math.floor(Date.now() / 1000),
  changes: 2,
  id: 7,
  removed: [],
  session_id: 'chat-0',
  title: 'Annotate both cohorts',
  ...more
})

export const writer = (more: Partial<OverviewWriter> = {}): OverviewWriter => ({
  earlier_chats: 0,
  left_out: 0,
  state: 'on',
  working: false,
  ...more
})

export const overviewAnswer = (more: Partial<OverviewResult> = {}): OverviewResult => ({
  decided: [],
  folder: {
    created_at: 1,
    had_files: false,
    location: '~/Documents/Athena',
    path: OVERVIEW_FOLDER,
    project_id: OVERVIEW_ID
  },
  now: [],
  open: [],
  question: [],
  update: null,
  updated_at: 1,
  writer: writer(),
  ...more
})
