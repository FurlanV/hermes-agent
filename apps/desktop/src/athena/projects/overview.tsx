/**
 * A project's Overview tab (F39 slice 06): what changed since the user was there, what only they can do in the time they
 * have (you.tsx), and what goes on meanwhile (meanwhile.tsx). Under it the project's brief and the message box.
 *
 * With a gateway that has no `athena_projects` it is what F37's page has first, without the files, which have a tab.
 */

import { useStore } from '@nanostores/react'
import { useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'

import { ProjectChatBox } from '../folders/project-chat-box'
import { type ProjectChats, projectChatsStore } from '../folders/project-chats'
import { Instructions } from '../folders/project-layout'
import { ProjectOverviewSection } from '../folders/project-overview'
import { ProjectRunning } from '../folders/project-running'

import { PLAN_NOW, PLAN_PARAM } from './address'
import { $dayTime, DayHead } from './day-head'
import { DAY_TEXT } from './day-words'
import { Meanwhile } from './meanwhile'
import { useLeftTicket } from './needs-you'
import { newProjectChat } from './new-chat'
import { $projectDays, type ProjectWork, useProjectWork } from './store'
import type { ProjectTabProps } from './tabs'
import { $visits } from './visit'
import type { ProjectDay, WorkItem } from './work-types'
import { You } from './you'

const COLUMNS = 'grid items-start gap-x-9 gap-y-6'

function NothingToDo({ path }: { path: string }) {
  return (
    <section aria-labelledby="athena-you" data-testid="athena-you">
      <h2 className="min-h-6 pb-1.5 text-section text-foreground" id="athena-you">
        {DAY_TEXT.you}
      </h2>
      <div className="grid justify-items-start gap-3 border-t border-(--ui-stroke-tertiary) pt-3">
        <div className="text-body">
          <p className="text-(--ui-text-secondary)">{DAY_TEXT.nothing}</p>
          <p className="mt-0.5 text-label text-(--ui-text-tertiary)">{DAY_TEXT.nothingHint}</p>
        </div>
        <Button onClick={() => void newProjectChat(path)} size="sm" type="button" variant="outline">
          {DAY_TEXT.newChat}
        </Button>
      </div>
    </section>
  )
}

function Day({
  chats,
  day,
  items,
  path,
  projectId
}: {
  chats: null | ProjectChats
  day: ProjectDay
  items: readonly WorkItem[]
  path: string
  projectId: string
}) {
  const [, setParams] = useSearchParams()
  const time = useStore($dayTime)
  const visit = useStore($visits)[projectId] ?? null
  const columns = useRef<HTMLDivElement>(null)

  const open = (ticket: string, plan?: boolean) =>
    setParams({ id: projectId, item: ticket, ...(plan ? { [PLAN_PARAM]: PLAN_NOW } : {}) })

  useLeftTicket(columns)

  return (
    <>
      <DayHead day={day} items={items} visit={visit} />
      <div className={`${COLUMNS} @min-[48rem]/project:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]`} ref={columns}>
        {day.rows.length > 0 ? <You day={day} items={items} onOpen={open} time={time} /> : <NothingToDo path={path} />}
        <div className="grid min-w-0 gap-6">
          <Meanwhile
            chats={chats}
            items={items}
            onOpen={open}
            projectId={projectId}
            since={visit ? (visit.since ?? visit.opened) : null}
          />
          <Instructions projectId={projectId} />
        </div>
      </div>
    </>
  )
}

/** Why there is nothing to see yet; nothing while the first answer is awaited. */
function NoDay({ work }: { work: ProjectWork }) {
  return work.error ? (
    <div className="grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
      <p role="alert">{DAY_TEXT.failed(work.error)}</p>
      <Button onClick={work.reload} size="sm" type="button" variant="outline">
        {DAY_TEXT.tryAgain}
      </Button>
    </div>
  ) : null
}

export function OverviewTab({ projectId, view }: ProjectTabProps) {
  const chats = useStore(useMemo(() => projectChatsStore(projectId), [projectId]))
  const work = useProjectWork(projectId)
  const day = useStore($projectDays)[projectId]

  if (!view) {
    return null
  }

  if (!work.on) {
    return (
      <div className={`${COLUMNS} @min-[48rem]/project:grid-cols-[minmax(0,1fr)_16.75rem]`}>
        <div className="grid min-w-0 gap-6">
          <ProjectChatBox path={view.folder.path} projectId={projectId} />
          <ProjectOverviewSection projectId={projectId} />
        </div>
        <div className="grid min-w-0 gap-6">
          <ProjectRunning chats={chats} />
          <Instructions projectId={projectId} />
        </div>
      </div>
    )
  }

  return (
    <>
      {work.items && day ? (
        <Day chats={chats} day={day} items={work.items} path={view.folder.path} projectId={projectId} />
      ) : (
        <NoDay work={work} />
      )}
      <ProjectOverviewSection brief={{ edit: DAY_TEXT.briefEdit, title: DAY_TEXT.brief }} projectId={projectId} />
      <ProjectChatBox path={view.folder.path} projectId={projectId} />
    </>
  )
}
