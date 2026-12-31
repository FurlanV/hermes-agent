/** F39 slice 09: what a plan says, on its page, on its ticket and in the Backlog tab. Pure. */

import { timeWords } from '../managed/job-time'

import type { PlaceTrouble, Plan, PlanSlice, PlanSource, PlanVersion, SentKind, SlicePlace, WorstFrom } from './plan-store'
import { limitWords, memoryWords } from './words'
import type { WorkItem, WorkPlan } from './work-types'

export const PLACES: Readonly<Record<SlicePlace, string>> = {
  expedition: 'Expedition',
  hpc: 'HPC',
  laptop: 'This computer'
}

/** The same inside a sentence. */
const AT: Readonly<Record<SlicePlace, string>> = { expedition: 'Expedition', hpc: 'the HPC', laptop: 'this computer' }

const slices = (count: number): string => `${count} slice${count === 1 ? '' : 's'}`

const count = (number: number, one: string): string => `${number.toLocaleString('en-US')} ${one}${number === 1 ? '' : 's'}`

/** "a", "a and b", "a, b and c" */
const listed = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')

export const PLAN_TEXT = {
  alsoSent: 'Also sent',
  approve: 'Approve',
  approved: 'Approved. Nothing has run yet.',
  assumes: (option: string) => `Athena assumes “${option}”, unless you change it.`,
  before: 'Before you can approve it',
  change: 'Change the plan',
  changed: 'This file changed',
  changeLabel: 'Tell Athena what to add, drop or split',
  changeYourself: 'Change it yourself',
  check: 'Check again',
  checked: 'Checked against your project',
  checking: 'Checking…',
  choose: 'Your answers',
  chosen: (option: string) => `You chose “${option}”. This version follows it.`,
  columns: (names: readonly string[]) =>
    `Columns: ${names.length > MOST_COLUMNS ? `${names.slice(0, MOST_COLUMNS).join(', ')} and ${(names.length - MOST_COLUMNS).toLocaleString('en-US')} more` : names.join(', ')}.`,
  commit: (commit: string) => `Written against commit ${commit.slice(0, 7)}. `,
  failed: (message: string) => `The plan could not be read: ${message}`,
  fileChanged: (path: string) => `${path} was changed by hand. Athena follows the plan on this page.`,
  /** The file of a plan with a label does not hold its words. */
  fileShort: (path: string, places: readonly SlicePlace[]) =>
    `${path} has only the places and worst cases of this version, because it may hold data of ${listed(places.map(place => AT[place]))}.`,
  fileGone: (path: string) => `${path} is not there any more. The plan is still here.`,
  fileOk: (path: string) => `This version is also in ${path}.`,
  found: 'What the checks found',
  ifChange: 'If these files change before you start, Athena checks the plan again first.',
  isUsed: 'A slice uses it.',
  /** Whom a plan with a label goes to. */
  keptWith: (places: readonly SlicePlace[]) =>
    `This plan may hold data of ${listed(places.map(place => AT[place]))}. Only a model that your administrator allowed for that gets its text, also for a next version.`,
  gone: 'This file is not there any more',
  goal: 'Goal',
  /** What a button says aloud where there are many. */
  labelOf: (label: string, title: string) => `${label}: ${title}`,
  newest: 'Open the newest version',
  noModel: 'No model is chosen for planning',
  noModelHint: 'Your administrator chooses one. You can write the plan yourself.',
  noNext: (why: string) => `There is no next version: ${why.charAt(0).toLowerCase()}${why.slice(1)}. This one is as it was.`,
  noSources: 'It rests on no file of the project.',
  none: 'There is no plan for this ticket yet.',
  notChecked: ({ place, words }: PlaceTrouble) => `The files on ${AT[place]} were not checked: ${words}.`,
  notRead: ({ place, why, words }: PlaceTrouble) =>
    why === 'part'
      ? `Not all files on ${AT[place]} were looked at for this plan: ${words}.`
      : `The files on ${AT[place]} were not read for this plan: ${words}.`,
  notStarted: 'Not started',
  nothingRuns: 'Nothing runs before you approve the plan.',
  nowConnected: 'It is connected now. Check again.',
  open: 'Open plan',
  openTicket: 'Open the ticket',
  planThis: 'Plan this',
  planThisOf: (title: string) => `Plan this: ${title}`,
  ready: 'Plan and slices ready. Nothing has run yet.',
  reject: 'Reject',
  rejected: 'Rejected. The plan is kept, and you can change it.',
  review: 'Review the plan',
  revise: 'Revise',
  sentFiles: 'Files that were sent',
  sentTo: (model: string) => `What was sent for this plan went to ${model}. The ticket and names of files went too.`,
  settle: 'One thing to settle',
  settled: 'Settled',
  slices: 'Slices',
  slicesNote: 'Each one runs from data to a result you can see',
  slicesOf: (title: string) => `Slices of ${title}`,
  stale: 'A file this plan rests on changed. Check it again before you start.',
  staleUnchecked: 'Athena could not check every file this plan rests on. Check again before you go on.',
  stop: 'Stop',
  stopOf: (title: string) => `Stop planning: ${title}`,
  title: 'Plan',
  toReview: 'Plan to review',
  tryAgain: 'Try again',
  unknown: 'Athena cannot look at it now',
  version: (version: number) => `Version ${version}. Earlier versions are kept.`,
  versions: 'Versions',
  what: 'You get the ticket cut into slices, each with a result you can check.',
  writes: (version: number) => `This is version ${version}. Athena writes the next one.`,
  writeYourself: 'Write it yourself'
} as const

/** Most columns of a table that are named on the page. */
const MOST_COLUMNS = 12

const SENDS = 'this ticket, names of files, and the text of files of this project'

const AS_IT_IS =
  'Of a table only its columns (name, kind, how much is empty) and the number of rows are sent, never a value. A document or a note is sent as it is, also when it names a patient. What is on the HPC or Expedition, or came from there, goes only to a model that your administrator allowed for it. If that model does not answer, the next one is asked, without that data.'

/** Of what is sent, and to which model. `model`: its name and where it runs. */
export const SENT_TEXT = {
  asked: (model: string) => `${model} was asked first and did not answer. It got the ticket and names of files.`,
  askedWith: (model: string) => `${model} was asked first and did not answer. It got the ticket, names of files and:`,
  before: (model: string) => `Before it ended, the ticket, names of files and these files were sent to ${model}:`,
  keep: (model: string) =>
    `Keep also starts a plan: Athena reads files of this project and sends them, with the task, to ${model}. ${AS_IT_IS}`,
  next: (model: string) => `For another version, this plan, your words and files of this project are sent to ${model}.`,
  nothing: 'Nothing was sent.',
  onlyTicket: (model: string) => `Before it ended, the ticket and names of files were sent to ${model}. No text of a file was.`,
  someModel: 'the model your administrator chose',
  plan: (model: string) => `Athena sends ${SENDS}, to ${model}. ${AS_IT_IS}`,
  planThis: (model: string) => `“${PLAN_TEXT.planThis}” sends the ticket and files of this project to ${model}. ${AS_IT_IS}`
} as const

const SENT: Readonly<Record<SentKind, string>> = {
  keys: 'names of its settings, no value',
  reading: 'its text, in a request that asked what it does',
  table: 'columns and number of rows, no value',
  text: 'its text'
}

/** What of a file was sent: "columns and number of rows, no value". */
export const sentWords = (what: SentKind): string => SENT[what]

/** The same as a sentence, for a file on a plan. */
export const sentLine = (what: null | SentKind): string => (what ? `Sent: ${sentWords(what)}.` : 'Not sent.')

const READ: Readonly<Record<SentKind, string>> = { keys: 'settings read', reading: 'text read', table: 'columns read', text: 'text read' }

/** Where a file is, and what was read of one that is not here: "HPC, columns read". */
export const placeWords = ({ place, sent }: PlanSource): string =>
  place === 'laptop' || !sent ? PLACES[place] : `${PLACES[place]}, ${READ[sent]}`

const COMPARED: Readonly<Record<string, string>> = {
  start: 'It is large: only its size and its first part are compared.',
  stat: 'It is large: only its size and time are compared.'
}

/** Said of a file that is not compared by all of its content. */
export const comparedWords = ({ method = '' }: PlanSource): null | string => COMPARED[method] ?? null

export const COLUMNS = {
  data: 'Data',
  runs: 'Runs on, worst case',
  shows: 'What you will see',
  slice: 'Slice',
  test: 'How you know it works'
} as const

export const WORST_TEXT = {
  all: (place: SlicePlace) => `Use it for every slice on ${place === 'laptop' ? 'this computer' : PLACES[place]} that has none`,
  change: 'Change',
  changeOf: (slice: number) => `Change the worst case of slice ${slice}`,
  cpus: 'CPUs',
  gpus: 'GPUs',
  gpusHint: '0 for none.',
  hint: 'The most this slice may use. A job may never ask for more than this.',
  memory: 'Memory',
  memoryHint: 'Such as 16G or 500M.',
  none: 'No worst case yet',
  save: 'Save',
  set: 'Set it',
  setOf: (slice: number) => `Set the worst case of slice ${slice}`,
  time: 'Time',
  timeHint: 'In minutes, or such as 8:00:00 for 8 hours.',
  title: (slice: number) => `Worst case of slice ${slice}`
} as const

export const WRITE_TEXT = {
  add: 'Add a slice',
  cancel: 'Cancel',
  data: COLUMNS.data,
  dataHint: 'What it works on, such as one site of data/visits.csv.',
  goal: PLAN_TEXT.goal,
  goalHint: 'What you will know or have at the end.',
  hint: 'Cut the work into slices that each end with something to look at. The checks are the same as for Athena’s plans.',
  most: (most: number) => `A plan has at most ${most} slices.`,
  needed: 'Fill this in.',
  place: 'Runs on',
  remove: 'Remove',
  removeOf: (slice: number) => `Remove slice ${slice}`,
  save: (version: number) => `Save as version ${version}`,
  saving: 'Saving…',
  script: 'Script',
  scriptHint: 'Its path in the project, such as scripts/plot.R. Leave it empty when it has to be written first.',
  shows: COLUMNS.shows,
  showsHint: 'Such as a figure, a table or a number.',
  slice: (number: number) => `Slice ${number}`,
  test: COLUMNS.test,
  testHint: 'What you compare it with, such as a value you know.',
  title: 'Name',
  titleHint: 'A small piece from data to result, such as “One site, one year”.',
  worst: 'Worst case',
  worstHint: 'The most it may use. Leave it empty for a script that ran before or says it in its #SBATCH lines: Athena fills it in.'
} as const

/** What Athena is doing about a plan now. */
export const nowWords = ({ files, step }: NonNullable<WorkPlan['now']>): string =>
  step === 'waiting'
    ? 'Planning. Waiting for its turn.'
    : files.length > 0
      ? `Planning. Athena sent ${files.at(-1)}${files.length > 1 ? ` and ${count(files.length - 1, 'other file')}` : ''}`
      : 'Planning. Athena sent the ticket and names of files.'

/** The line under a ticket's title in the Backlog tab; null when its plan has nothing to say. */
export function planLine({ plan }: WorkItem): null | string {
  if (!plan) {
    return null
  }

  if (plan.now) {
    return nowWords(plan.now)
  }

  const last = plan.failed ? plan.failed.words : null

  switch (plan.status) {
    case 'approved': {
      const passed = plan.slices.filter(({ status }) => status === 'passed').length

      return `Planned, ${slices(plan.slices.length)}${passed > 0 ? `, ${passed} done` : ''}`
    }

    case 'in_review':
      return `Plan to review, ${slices(plan.slices.length)}`

    case 'rejected':
      return last ?? 'You rejected its plan'

    default:
      return last
  }
}

const CHANGED: ReadonlySet<PlanSource['state']> = new Set(['changed', 'gone'])

/** The line under the title of the plan's page. `newest`: the number of the newest version. */
export function statusWords(plan: Plan, newest: number, writing: boolean): string {
  switch (true) {
    case writing:
      return PLAN_TEXT.writes(plan.version)

    case plan.status === 'superseded':
      return `This is version ${plan.version}. Version ${newest} is the newest.`

    // Without a look at every file it is never called ready.
    case plan.unchecked.length > 0 && plan.status !== 'rejected' && !plan.sources.some(({ state }) => CHANGED.has(state)):
      return PLAN_TEXT.staleUnchecked

    case plan.status === 'stale':
      return PLAN_TEXT.stale

    case plan.status === 'approved':
      return PLAN_TEXT.approved

    case plan.status === 'rejected':
      return PLAN_TEXT.rejected

    default:
      return PLAN_TEXT.ready
  }
}

/** "HPC, 2 hours, 4 CPUs, 16 GB, no GPU"; on this computer only the time. Null while something of it is not known. */
export function worstWords({ place, worst: { cpus, gpus, memory_mb, minutes } }: Pick<PlanSlice, 'place' | 'worst'>): null | string {
  const time = minutes === null ? null : minutes < 60 ? count(minutes, 'minute') : limitWords(minutes * 60)

  if (time === null || place !== 'hpc') {
    return time && `${PLACES[place]}, ${time}`
  }

  return cpus === null || memory_mb === null || gpus === null
    ? null
    : [PLACES.hpc, time, count(cpus, 'CPU'), memoryWords(memory_mb), gpus === 0 ? 'no GPU' : count(gpus, 'GPU')].join(', ')
}

/** Where the numbers of a worst case come from. */
export function worstFromWords(from: WorstFrom): null | string {
  switch (from.kind) {
    case 'run': {
      const used = [
        from.elapsed === null ? '' : `took ${timeWords(from.elapsed)}`,
        from.used_mb === null ? '' : `used ${memoryWords(from.used_mb)}`
      ].filter(Boolean)

      return `${from.job_id ? `Job ${from.job_id}` : 'An earlier run'} of this script asked for this${used.length > 0 ? `. It ${used.join(' and ')}.` : '.'}`
    }

    case 'script':
      return `From the #SBATCH lines of ${from.path}.`

    case 'user':
      return 'You set this.'

    default:
      return null
  }
}

const VERSION_STATES: Readonly<Record<string, string>> = {
  approved: 'approved',
  in_review: 'to review',
  rejected: 'rejected',
  superseded: 'earlier'
}

/** "Version 2, by you, to review" */
export const versionWords = ({ author, status, version }: PlanVersion): string =>
  [`Version ${version}`, `by ${author === 'user' ? 'you' : 'Athena'}`, VERSION_STATES[status]].filter(Boolean).join(', ')

/** Why this version was made, in the user's words. */
export const versionWhy = ({ asked, settled }: Pick<Plan, 'asked' | 'settled'>): null | string =>
  asked ? `You asked for: ${asked}` : settled ? `You chose “${settled}”.` : null
