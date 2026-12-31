/** F39 slice 11: what the window says while a plan runs, slice by slice, and while a project is paused. Pure. */

import { mostTexts, type SliceMost, type SliceOver } from '../../../electron/athena/project-slice-types'

import { expeditionProblem, type JobPlaceName } from './expedition-job'
import type { Plan, PlanSlice, SliceFile } from './plan-store'
import { nextSlice, type ScriptRefusal, sliceAtHand, waitsForSubmit } from './slice-store'
import { memoryWords, plural, type RefusalWords, submitRefusal } from './words'
import { askedSlice, type WorkItem } from './work-types'

export const SLICE_TEXT = {
  /** Also in the job dialog of a project's chat. */
  linesIgnored:
    'Slurm will not read the #PBS and #BSUB lines of this script, so the numbers here are the ones that count.',
  above: 'Submit with more than the plan',
  asIs: 'The script you approved with the plan. It did not change since.',
  asRan: 'The same script as the last time. It did not change since.',
  changedFiles: 'Files that changed since it started',
  changedFilesHint: 'All files of the project on this computer that were written since then, whoever wrote them.',
  changedFilesNone: 'No file of the project on this computer changed.',
  changedLines: 'What changed in the script',
  changedScript: 'This script changed since you approved it or since it last ran. Read it before you submit it.',
  changePlan: 'Change the plan',
  check: 'Looks right, continue',
  checkLast: 'Looks right, done',
  codeSays: 'Athena compared',
  copies: (folder: string) => `It is on this computer. Submit copies it to ${folder} on the HPC first.`,
  doIt: (position: number, title: string) => `Do slice ${position} of the plan: ${title}`,
  editDraft: (title: string, what: null | string) =>
    `The job of the ticket “${title}” stopped${what ? `: ${what}` : ''}. Write a changed job script as a new file beside the old one, and offer it on the ticket. What to change: `,
  editSlice: (position: number, title: string) =>
    `Write a changed job script for slice ${position} of the plan, ${title}, as a new file beside the old one, and offer it on the ticket. What to change: `,
  editScript: 'Edit script',
  editScriptHint: 'Athena writes a changed script in a chat. You see what changed before you submit it.',
  empty: 'This file is empty.',
  end: 'Stop here',
  file: (name: string) => `What is in ${name}`,
  filesNone: 'The plan names no file for this slice. Look at what it made yourself.',
  filesNotLooked: 'Athena has not looked for its files on the HPC yet. They show here once the HPC is connected.',
  filesNotLookedExpedition: 'Athena has not looked for its files on Expedition yet. They show here once Expedition is connected.',
  gone: 'Not there',
  inChat: 'Athena works on it in a chat.',
  jobOf: (position: number) => `The job of slice ${position}`,
  judgeOff:
    'Athena goes on by itself only after a test that it can check: that a file is there, or how many lines it has. All other results wait for you, and so does the last slice. The project’s level still decides about each job.',
  loading: 'Reading the script on the HPC…',
  loadingExpedition: 'Reading the script on Expedition…',
  made: 'What it made',
  more: 'And more.',
  newScript: 'Athena wrote this script. Read it before you submit it.',
  no: 'It does not work',
  notLinked: 'Athena could not connect this chat with its slice',
  old: 'From before this slice started',
  openChat: 'Open the chat',
  proposed: 'A changed script',
  ready: 'Show me what it made',
  rerun: 'Run the slice again',
  result: (position: number) => `Result of slice ${position}`,
  resultOf: (position: number, title: string) => `See the result of slice ${position}: ${title}`,
  resultWord: 'See the result',
  script: 'The script',
  start: (position: number) => `Start with slice ${position}`,
  starting: 'Starting…',
  stop: 'Stop',
  stopConfirm: 'Stop and cancel the job',
  stopJob: 'Its job is cancelled. What it wrote so far stays where it is. The slices before it stay done.',
  stopKeep: 'Let it go on',
  stopped: 'Stopped',
  stops: 'Stop for my check after each slice',
  stopTitle: (position: number) => `Stop slice ${position}?`,
  submitThen: 'When the job ends, you see its result here beside the test.',
  test: 'How you know it works',
  tooLarge: 'It is too large to show here.',
  tryAgain: 'Try again',
  yours: 'Your word counts, whatever Athena found.'
} as const

export const PAUSE_TEXT = {
  failed: 'Athena could not write this down, so nothing changed. Try again.',
  go: 'Go on',
  pause: 'Pause all',
  paused: 'You paused this project',
  /** What a pause holds: also what the user starts. */
  what: 'Nothing new starts in it: no plan, no slice and no job, also not when you press Submit. Jobs that run go on.'
} as const

export type Look = 'bad' | 'good' | 'quiet' | 'waiting'

/** The state under a slice's name. */
export function sliceState(slice: PlanSlice): { look: Look; text: string } {
  switch (slice.status) {
    case 'checking':
      return { look: 'waiting', text: 'Ready for your check' }

    case 'failed':
      return { look: 'bad', text: slice.work?.judged_by === 'job' ? 'Its job stopped' : 'Did not work' }

    case 'passed':
      return { look: 'good', text: slice.work?.judged_by === 'code' ? 'Done, checked by Athena' : 'Done' }

    case 'running':
      return { look: 'good', text: 'Working' }

    case 'starting':
      return waitsForSubmit(slice) ? { look: 'waiting', text: 'Waits for your Submit' } : { look: 'good', text: 'Working' }

    case 'stopped':
      return { look: 'quiet', text: SLICE_TEXT.stopped }

    default:
      return { look: 'quiet', text: 'Not started' }
  }
}

/** The line under the title while a plan runs, and after. Null before its first slice was started. */
export function runWords(plan: Pick<Plan, 'slices'>): { look: Look; text: string } | null {
  const { slices } = plan
  const now = sliceAtHand(plan)
  const next = nextSlice(plan)
  const passed = slices.filter(({ status }) => status === 'passed').length

  if (now) {
    return now.status === 'checking'
      ? { look: 'waiting', text: `Slice ${now.position} needs your check.` }
      : waitsForSubmit(now)
        ? { look: 'waiting', text: `The job of slice ${now.position} waits for your Submit.` }
        : { look: 'good', text: `Working on slice ${now.position} of ${slices.length}.` }
  }

  if (!next) {
    return slices.length > 0 ? { look: 'good', text: slices.length === 1 ? 'Its one slice is done.' : `All ${slices.length} slices done.` } : null
  }

  const kept = passed > 0 ? ` ${passed === 1 ? 'The slice' : `The ${passed} slices`} before it stay${passed === 1 ? 's' : ''} done.` : ''

  switch (next.status) {
    case 'failed':
      return { look: 'bad', text: `Slice ${next.position} did not work.${kept}` }

    case 'stopped':
      return { look: 'quiet', text: `You stopped slice ${next.position}.${kept}` }

    default:
      return passed > 0 ? { look: 'quiet', text: `Slice ${passed} of ${slices.length} is done. Slice ${next.position} has not started.` } : null
  }
}

const STATES: Readonly<Record<string, string>> = {
  checking: 'ready for your check',
  failed: 'did not work',
  passed: 'done',
  running: 'working',
  starting: 'working',
  stopped: 'stopped'
}

/** A slice where only its name and its state are known: "2. Every site, done". One that did not start is its name. */
export const sliceName = ({ position, status, title }: { position: number; status: string; title: string }): string =>
  [`${position}. ${title}`, STATES[status]].filter(Boolean).join(', ')

/** What a ticket's plan does now, while no job of it is told instead; null when nothing of it is under way. */
export function sliceNow({ plan, status }: WorkItem): { runs: boolean; words: string } | null {
  const all = plan?.status === 'approved' ? plan.slices : []
  const now = all.find(one => one.status === 'starting' || one.status === 'running')

  return status !== 'working' || !now
    ? null
    : now.status === 'running'
      ? { runs: true, words: `Working on slice ${now.position} of ${all.length}.` }
      : { runs: false, words: `Slice ${now.position} of ${all.length} was started. Its plan shows what it waits for.` }
}

/** Whether the ticket's question is about a slice of its plan: it is answered there, beside what the slice made. */
export const asksOfPlan = (item: WorkItem): boolean => askedSlice(item) !== null

/** "4 KB, 12 lines" */
export function fileFacts({ lines, old, path, size }: SliceFile): string {
  if (path === null || size === null) {
    return SLICE_TEXT.gone
  }

  const kb = size < 1024 ? plural(size, 'byte') : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : memoryWords(Math.round(size / 1024 / 1024))

  return [kb, lines === null ? '' : plural(lines, 'line'), old ? SLICE_TEXT.old : ''].filter(Boolean).join(', ')
}

const OVER: Readonly<Record<SliceOver, string>> = { cpus: 'CPUs', gpus: 'GPUs', memory: 'memory', time: 'time' }

const listed = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '')

/** What a job asks for beyond its slice's worst case, before the second press that sends it all the same. */
export function overWords(over: readonly SliceOver[], most: SliceMost): string {
  const texts = mostTexts(most)

  return `This is more ${listed(over.map(name => OVER[name]))} than the worst case you approved with the plan (${over.map(name => `${OVER[name]}: ${texts[name]}`).join(', ')}, for all its tasks together). Nothing was submitted. Change the numbers, or press again to submit with more.`
}

/** "At most 4 CPUs, 16G of memory, 2:00:00, no GPU for the whole slice." */
export function mostWords(most: SliceMost): string {
  const { cpus, gpus, memory, time } = mostTexts(most)

  return `At most ${cpus} CPU${cpus === '1' ? '' : 's'}, ${memory} of memory, ${time} and ${gpus === '0' ? 'no GPU' : `${gpus} GPU${gpus === '1' ? '' : 's'}`}, for all its tasks together.`
}

const SCRIPT = {
  gone: (script: string) => `The script ${script} is not there any more. Change the plan, or run the slice in a chat, where Athena writes one.`,
  here: (script: string) =>
    `The script ${script} is on this computer, and Athena could not copy it to the HPC. The project needs a folder there. Add one, or copy the script there under the same name, then start again.`,
  other: (script: string) =>
    `The project has another file named ${script} on the HPC than the one you approved. Make them the same, or change the plan.`,
  unread: (script: string) => `Athena cannot read the script ${script} as text, or may not go where it is.`
} as const

const EXPEDITION_SCRIPT: Partial<typeof SCRIPT> = {
  gone: script => `The script ${script} is not in its project on Expedition any more. Change the plan, or ask Athena in a chat to write it there again.`
}

export const scriptWords = (
  { problem, script }: { problem: keyof typeof SCRIPT; script: string },
  place: JobPlaceName = 'hpc'
): string => `${((place === 'expedition' && EXPEDITION_SCRIPT[problem]) || SCRIPT[problem])(script)} Nothing was started.`

const OFFLINE: RefusalWords = {
  action: 'connect',
  text: 'The HPC is not connected, so nothing was started. Connect, then start again.'
}

const NO_FOLDER: RefusalWords = {
  text: 'You have not let Athena work where this slice’s script is on the HPC, so nothing was started. Ask Athena in a chat of this project to work there, allow it, then start again.'
}

/** Why a slice was not started: main was asked before anything changed. */
export function startRefusal(refusal: ScriptRefusal, place: JobPlaceName = 'hpc'): RefusalWords {
  switch (refusal.status) {
    case 'expedition':
      return expeditionProblem(refusal.failure, 'Nothing was started.')

    case 'slice_script':
      return { text: scriptWords(refusal, place) }

    case 'not_connected':
      return refusal.reason === 'host_key_mismatch' || refusal.reason === 'host_key_unknown'
        ? submitRefusal(refusal)
        : refusal.reason === 'not_configured'
          ? { action: 'hpc', text: 'The HPC is not set up yet, so nothing was started. Set it up on the HPC page.' }
          : OFFLINE

    case 'no_folder':

    case 'session_refused':
      return NO_FOLDER

    case 'paused':
      return place === 'expedition'
        ? {
            action: 'expedition',
            text: 'You paused Athena’s access to Expedition, so nothing was started. Resume it in Settings, then start again.'
          }
        : {
            action: 'hpc',
            text: 'You paused Athena’s access to the HPC, so nothing was started. Resume it on the HPC page, then start again.'
          }

    case 'project_paused':
      return { text: 'You paused this project, so nothing was started.' }

    case 'unknown_run':
      return { text: 'Athena no longer has the record of this slice’s last job, so nothing was started. Change the plan to run it anew.' }

    default:
      return { text: 'Athena did not get an answer, so nothing was started. Try again.' }
  }
}

/** A start that found the plan's files changed. */
export const changedWords = (count: number): string =>
  `${count === 1 ? 'A file' : `${count} files`} of this plan changed, so nothing was started. Athena checked the plan again: look at what is different, then start.`
