/**
 * A project's Compute tab (F39 slice 05): its jobs with what comes next, the places with its data, and what Athena may do
 * here (autonomy.tsx).
 *
 * A job is in the table by its ticket. One that a chat started has no ticket until it fails, and one in the project's
 * folder on the HPC that Athena did not submit was started by hand: both have a row that says so. The list of the HPC's
 * jobs is the HPC page's (hpc-jobs-view.ts), read as often while this tab is open.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { requestRoute } from '@/store/recovery-requests'

import { HPC_PAGE_ROUTE } from '../../../electron/athena/hpc-view-types'
import { projectChatsStore } from '../folders/project-chats'
import { EmptyPart, Heading } from '../folders/project-parts'
import { projectJobs } from '../folders/project-running'
import { $expeditionLevel, $expeditionOverview } from '../managed/expedition-view'
import { $hpcConnection } from '../managed/hpc-connection'
import { openHpcJobChat } from '../managed/hpc-jobs-section'
import { $hpcJobsReadable, $hpcJobsView, watchHpcJobsPage } from '../managed/hpc-jobs-view'
import { $jobsClock } from '../managed/job-records'
import { JobStateMark } from '../managed/job-state-mark'

import { Autonomy } from './autonomy'
import { COMPUTE_TEXT, connectionWords, type JobRow, jobRows } from './compute-words'
import { rulesApi, useProjectLevel } from './level'
import { ActionButton, useReach } from './location-list'
import { PLACE_WORDS, placeLine, placeStatus } from './location-words'
import { type Location, openProjectSettings, useLocations } from './locations'
import { useProjectWork } from './store'
import type { ProjectTabProps } from './tabs'

export const COMPUTE_TAB = 'compute'

/** How many jobs are shown at first. */
const SHOWN = 12

/** The jobs in the project's folders on the HPC, asked again with each new list of the HPC's jobs. */
function useJobsInFolders(locations: null | readonly Location[]): readonly string[] {
  const { at } = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const [jobs, setJobs] = useState<readonly string[]>([])

  const folders = JSON.stringify((locations ?? []).filter(({ place }) => place === 'hpc').map(({ path }) => path))

  useEffect(() => {
    const paths = JSON.parse(folders) as string[]
    let there = true

    if (readable && at !== null && paths.length > 0) {
      void rulesApi()
        ?.folderJobs({ folders: paths })
        .then(
          answer => there && setJobs(answer.status === 'ok' ? answer.jobs : []),
          () => there && setJobs([])
        )
    } else {
      setJobs([])
    }

    return () => {
      there = false
    }
  }, [at, folders, readable])

  return jobs
}

const CELL = 'border-b border-(--ui-stroke-tertiary) py-3 pe-4 text-left align-top font-normal'

function Row({ onTicket, row }: { onTicket: (item: string) => void; row: JobRow }) {
  const { link } = row

  const open = () =>
    'item' in link ? onTicket(link.item) : 'chat' in link ? openHpcJobChat(link.chat) : requestRoute(HPC_PAGE_ROUTE)

  return (
    <tr data-testid="athena-project-job">
      <th className={CELL} scope="row">
        <button
          className="cursor-pointer text-left font-medium break-words text-foreground outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={open}
          type="button"
        >
          {row.title}
        </button>
        {row.note ? <span className="block text-(--ui-text-tertiary)">{row.note}</span> : null}
      </th>
      <td className={`${CELL} text-(--ui-text-secondary)`}>{row.place}</td>
      <td className={`${CELL} text-(--ui-text-secondary) [&_[data-job-look]]:items-start [&_svg]:mt-0.75 [&_[data-job-look]]:whitespace-normal`}>
        <JobStateMark look={row.look} text={row.state} />
      </td>
      <td className={`${CELL} text-(--ui-text-secondary)`}>{row.worst}</td>
      <td className={`${CELL} text-(--ui-text-secondary)`}>{row.next}</td>
    </tr>
  )
}

const WIDTHS = ['w-[26%]', 'w-[12%]', 'w-[24%]', 'w-[18%]', 'w-[20%]']

function JobTable({ onTicket, rows }: { onTicket: (item: string) => void; rows: readonly JobRow[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, SHOWN)

  return (
    <>
      <div className="overflow-x-auto">
        <table
          aria-label={COMPUTE_TEXT.jobs}
          className="w-full min-w-136 table-fixed border-separate border-spacing-0 text-label"
        >
          <thead>
            <tr>
              {COMPUTE_TEXT.columns.map((name, at) => (
                <th
                  className={`${WIDTHS[at]} border-b border-(--ui-stroke-tertiary) py-2 pe-4 text-left font-normal text-(--ui-text-tertiary)`}
                  key={name}
                  scope="col"
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(row => (
              <Row key={row.key} onTicket={onTicket} row={row} />
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > shown.length ? (
        <Button className="mt-1.5 -ml-2" onClick={() => setAll(true)} size="xs" type="button" variant="ghost">
          {COMPUTE_TEXT.more(rows.length - shown.length)}
        </Button>
      ) : null}
    </>
  )
}

/** The jobs of the project, by every list that knows one. */
function useJobRows(projectId: string, locations: null | readonly Location[]) {
  const work = useProjectWork(projectId)
  const chats = useStore(useMemo(() => projectChatsStore(projectId), [projectId]))
  const hpc = useStore($hpcJobsView)
  const readable = useStore($hpcJobsReadable)
  const expedition = useStore($expeditionOverview)
  const inFolders = useJobsInFolders(locations)
  const { view } = useProjectLevel(projectId)

  // A list grows old while nothing changes.
  useStore($jobsClock)

  const hpcJobs = readable && hpc.failure === null ? hpc.jobs : []

  return {
    rows:
      work.items &&
      jobRows({
        chatJobs: chats ? projectJobs(chats.has, { readable, view: hpc }, expedition) : [],
        hpcJobs,
        inFolders,
        items: work.items,
        level: view?.level ?? 'asks'
      }),
    work
  }
}

function Jobs({ locations, projectId }: { locations: null | readonly Location[]; projectId: string }) {
  const [, setParams] = useSearchParams()
  const { rows, work } = useJobRows(projectId, locations)
  const { username } = useStore($hpcConnection)
  const places = connectionWords(useReach(), username, useStore($expeditionLevel))

  return (
    <section data-testid="athena-project-jobs">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <Heading title={COMPUTE_TEXT.jobs} />
        <p className="text-label text-(--ui-text-tertiary)">{places}</p>
      </div>
      {rows && rows.length > 0 ? (
        <JobTable onTicket={item => setParams({ id: projectId, item, tab: COMPUTE_TAB })} rows={rows} />
      ) : rows ? (
        <EmptyPart title={COMPUTE_TEXT.jobsNone}>{COMPUTE_TEXT.jobsNoneHint}</EmptyPart>
      ) : work.error ? (
        <Failure onAgain={work.reload}>{COMPUTE_TEXT.jobsFailed(work.error)}</Failure>
      ) : null}
    </section>
  )
}

function Failure({ children, onAgain }: { children: string; onAgain: () => void }) {
  return (
    <div className="mt-2 grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
      <p role="alert">{children}</p>
      <Button onClick={onAgain} size="sm" type="button" variant="outline">
        {COMPUTE_TEXT.tryAgain}
      </Button>
    </div>
  )
}

function DataPlace({ all, location }: { all: readonly Location[]; location: Location }) {
  const status = placeStatus(location, useReach())

  return (
    <li className="border-b border-(--ui-stroke-tertiary) py-2.5" data-testid="athena-project-data">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 text-body font-medium break-all text-foreground">{location.label ?? location.path}</h3>
        <span className="flex shrink-0 items-baseline gap-2 text-label text-(--ui-text-tertiary)">
          {status.text}
          {status.action ? <ActionButton action={status.action} /> : null}
        </span>
      </div>
      <p className="mt-0.5 text-label text-(--ui-text-secondary)">
        {PLACE_WORDS[location.place]}. {placeLine(location, all)}
      </p>
    </li>
  )
}

function ProjectData({ places, projectId }: { places: ReturnType<typeof useLocations>; projectId: string }) {
  const { error, locations, reload } = places
  // The project's own folder is where it lives: the others are what the user connected.
  const added = locations?.filter(location => !location.main_folder)

  return (
    <section className="min-w-0">
      <Heading title={COMPUTE_TEXT.data}>
        <Button
          className="-mr-2 text-label text-primary hover:text-primary"
          onClick={() => openProjectSettings(projectId)}
          size="xs"
          type="button"
          variant="ghost"
        >
          {COMPUTE_TEXT.connectMore}
        </Button>
      </Heading>
      {added && added.length > 0 ? (
        <ul className="mt-1.5 border-t border-(--ui-stroke-tertiary)">
          {added.map(location => (
            <DataPlace all={locations ?? []} key={location.id} location={location} />
          ))}
        </ul>
      ) : added ? (
        <EmptyPart title={COMPUTE_TEXT.dataNone}>{COMPUTE_TEXT.dataNoneHint}</EmptyPart>
      ) : error ? (
        <Failure onAgain={reload}>{COMPUTE_TEXT.dataFailed(error)}</Failure>
      ) : null}
    </section>
  )
}

export function ComputeTab({ projectId }: ProjectTabProps) {
  const places = useLocations(projectId)

  useEffect(() => watchHpcJobsPage(), [])

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8">
      <Jobs locations={places.locations} projectId={projectId} />
      <div className="grid items-start gap-x-12 gap-y-8 @min-[48rem]/project:grid-cols-2">
        <ProjectData places={places} projectId={projectId} />
        <Autonomy projectId={projectId} />
      </div>
    </div>
  )
}
