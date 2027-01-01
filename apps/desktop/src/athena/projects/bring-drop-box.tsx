/**
 * F39 slice 13: the drop area of a project's Files tab. What is dropped or chosen is looked at first; Athena says where it
 * should live (bring-drop.ts), and nothing is copied before the user's yes. A name that is there already gets a question.
 */

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { X } from '@/lib/icons'
import { confirm } from '@/store/confirm'

import type { MeasuredFile } from '../../../electron/athena/project-bring-types'
import { formatFileSize } from '../folders/file-details'
import { addFilesToFolder } from '../folders/files'
import { DropFiles } from '../folders/project-layout'

import { hpcTarget, type SuggestedGroup, suggestions, type Way } from './bring-drop'
import { addFolderHere, measure, sendToHpc } from './bring-store'
import { existsQuestion } from './bring-words'
import { shownName } from './file-words'
import type { Location } from './locations'

export const DROP_BOX = {
  dismiss: 'Leave these files out',
  drop: 'Drop files here. Athena suggests where they should live and asks before moving them.',
  go: { folder: 'Add as a folder', here: 'Copy to this project', hpc: 'Copy to the HPC' } as Readonly<Record<Way, string>>,
  heading: 'Where these files should live',
  leave: 'Not now',
  looking: 'Looking at the files…',
  nothing: 'Athena cannot read what was dropped.',
  ok: 'OK',
  other: { folder: '', here: 'This project instead', hpc: 'The HPC instead' } as Readonly<Record<Way, string>>,
  working: 'Copying…'
} as const

const NAMES = 5
const words = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const sizeOf = ({ more, size }: MeasuredFile): string => `${more ? 'over ' : ''}${formatFileSize(size)}`

export interface Dropped {
  /** Null while they are looked at. */
  groups: null | SuggestedGroup[]
  problem: null | string
}

/** What was dropped and is not answered yet. */
export function useDropped(projectId: string, locations: readonly Location[], hpcOn: boolean) {
  const [dropped, setDropped] = useState<Dropped | null>(null)

  const take = (paths: string[]) => {
    if (paths.length === 0) {
      return
    }

    setDropped({ groups: null, problem: null })
    void measure(projectId, paths).then(
      files => setDropped({ groups: suggestions(files, hpcOn ? hpcTarget(locations) : null), problem: files.length > 0 ? null : DROP_BOX.nothing }),
      (error: unknown) => setDropped({ groups: [], problem: words(error) })
    )
  }

  return { dropped, setDropped, take }
}

function Group({
  group,
  names,
  onDone,
  projectId,
  target
}: {
  group: SuggestedGroup
  /** The names at the top of the project's folder. */
  names: ReadonlySet<string>
  onDone: () => void
  projectId: string
  target: Location | null
}) {
  const [working, setWorking] = useState(false)
  const [problems, setProblems] = useState<string[]>([])
  const { files, other, way, why } = group

  const copyHere = async () => {
    const taken = files.filter(({ name }) => names.has(name))
    const yes = taken.length === 0 || (await confirm(existsQuestion(taken[0]!.name)))
    const chosen = yes ? files : files.filter(file => !taken.includes(file))

    await addFilesToFolder(projectId, chosen.map(({ path }) => path))
  }

  /** What went wrong, by file. */
  const each = async (run: (file: MeasuredFile) => Promise<null | string>): Promise<string[]> => {
    const said: string[] = []

    for (const file of files) {
      const problem = await run(file).catch(words)

      if (problem) {
        said.push(files.length > 1 ? `${shownName(file.name)}: ${problem}` : problem)
      }
    }

    return said
  }

  const go = async (chosen: Way) => {
    setWorking(true)
    setProblems([])

    const said =
      chosen === 'here'
        ? await copyHere().then(() => [], (error: unknown) => [words(error)])
        : chosen === 'hpc'
          ? await each(file => sendToHpc(projectId, target!.id, file.path))
          : await each(file => addFolderHere(projectId, file.path).then(() => null))

    setWorking(false)

    if (said.length > 0) {
      setProblems(said)
    } else {
      onDone()
    }
  }

  const shown = files.slice(0, files.length === NAMES + 1 ? NAMES + 1 : NAMES)

  return (
    <li className="grid gap-1.5 border-t border-(--ui-stroke-tertiary) pt-2.5" data-testid="athena-dropped">
      <ul className="grid gap-0.5">
        {shown.map(file => (
          <li className="flex items-baseline justify-between gap-3 text-body" key={file.path}>
            <span className="min-w-0 font-medium break-words text-foreground">{shownName(file.name)}</span>
            <span className="shrink-0 text-label text-(--ui-text-tertiary)">{sizeOf(file)}</span>
          </li>
        ))}
        {shown.length < files.length ? (
          <li className="text-label text-(--ui-text-tertiary)">and {(files.length - shown.length).toLocaleString()} more</li>
        ) : null}
      </ul>
      <p className="text-body break-words text-(--ui-text-secondary)">{why}</p>
      <div className="grid gap-1 text-label break-words text-(--status-danger) empty:hidden" role="alert">
        {problems.map(problem => (
          <p key={problem}>{problem}</p>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {way ? (
          <Button disabled={working} onClick={() => void go(way)} size="xs" type="button">
            {working ? DROP_BOX.working : DROP_BOX.go[way]}
          </Button>
        ) : null}
        {other ? (
          <Button disabled={working} onClick={() => void go(other)} size="xs" type="button" variant="outline">
            {DROP_BOX.other[other]}
          </Button>
        ) : null}
        <Button disabled={working} onClick={onDone} size="xs" type="button" variant={way ? 'ghost' : 'outline'}>
          {way ? DROP_BOX.leave : DROP_BOX.ok}
        </Button>
      </div>
    </li>
  )
}

export function DropBox({
  dropped,
  names,
  onChange,
  onTake,
  projectId,
  target
}: {
  dropped: Dropped | null
  names: ReadonlySet<string>
  onChange: (next: Dropped | null) => void
  onTake: (paths: string[]) => void
  projectId: string
  target: Location | null
}) {
  const groups = dropped?.groups

  const answered = (group: SuggestedGroup) => {
    const left = groups?.filter(other => other !== group) ?? []

    onChange(left.length > 0 ? { groups: left, problem: null } : null)
  }

  return (
    <div className="grid gap-3">
      <DropFiles onPaths={onTake} projectId={projectId} text={DROP_BOX.drop} />
      {/* Always there, so that what comes in it is read aloud. */}
      <div aria-label={DROP_BOX.heading} className="empty:hidden" role="status">
        {dropped && !groups ? <p className="text-body text-(--ui-text-secondary)">{DROP_BOX.looking}</p> : null}
        {dropped?.problem ? (
          <p className="flex items-start justify-between gap-2 text-body text-(--status-danger)">
            {dropped.problem}
            <Button aria-label={DROP_BOX.dismiss} onClick={() => onChange(null)} size="icon-xs" type="button" variant="ghost">
              <X aria-hidden />
            </Button>
          </p>
        ) : null}
        {groups && groups.length > 0 ? (
          <ul className="grid gap-3">
            {groups.map(group => (
              <Group group={group} key={group.files[0]!.path} names={names} onDone={() => answered(group)} projectId={projectId} target={target} />
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}

