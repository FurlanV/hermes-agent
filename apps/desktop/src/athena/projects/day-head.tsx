/** The head of a project's Overview (F39 slice 06): what changed since the user was there, and how long they have now. */

import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useId } from 'react'

import { SegmentedControl } from '@/components/ui/segmented-control'

import { DAY_TEXT, quietWords, sinceWords, timeName } from './day-words'
import type { Visit } from './visit'
import { activeRun, type ProjectDay, type WorkItem } from './work-types'

/** Which of the times the user has, kept while the app runs. The shortest first: half an hour is a safe guess. */
export const $dayTime = atom(0)

function News({ day, items, visit }: { day: ProjectDay; items: readonly WorkItem[]; visit: Visit }) {
  const running = items.filter(item => activeRun(item)?.state === 'running').map(({ title }) => title)
  const news = day.news ?? []

  // A first visit has nothing to compare with: only what there is to tell is told.
  if (visit.since === null && news.length === 0) {
    return null
  }

  return (
    <div className="grid min-w-0 flex-[1_1_26rem] gap-1" data-testid="athena-news">
      {visit.since === null ? null : (
        <p className="text-label text-(--ui-text-tertiary)">{sinceWords(visit.since)}</p>
      )}
      <p className="max-w-[42rem] text-page-title font-medium text-pretty break-words text-foreground" role="status">
        {news.length > 0 ? news.join(' ') : quietWords(running)}
      </p>
    </div>
  )
}

export function DayHead({ day, items, visit }: { day: ProjectDay; items: readonly WorkItem[]; visit: null | Visit }) {
  const time = useStore($dayTime)
  const label = useId()

  return (
    <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4 empty:hidden">
      {visit ? <News day={day} items={items} visit={visit} /> : null}
      {day.rows.length > 0 ? (
        <div className="grid gap-1.5" data-testid="athena-day-time">
          <span className="text-label text-(--ui-text-tertiary)" id={label}>
            {DAY_TEXT.howLong}
          </span>
          <div aria-labelledby={label} role="group">
            <SegmentedControl
              className="[&_button]:px-3 [&_button]:py-1.5 [&_button]:text-label"
              onChange={id => $dayTime.set(Number(id))}
              options={day.times.map((_minutes, at) => ({ id: String(at), label: timeName(day.times, at) }))}
              value={String(time)}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}
