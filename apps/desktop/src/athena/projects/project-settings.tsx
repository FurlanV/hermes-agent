/**
 * F39 slice 04: a project's settings, from the project's menu: `/folder?id=<project>&settings=1`. It has the folders and
 * repositories of the project. The New project dialog adds folders with the same parts (`NewPlaces`).
 *
 * - Every change is made at once. One that is refused says why on its row, and the row is as it was.
 * - Removing a folder takes it off the project and deletes nothing on any computer. The question says how many chats
 *   leave with it. The project's own folder stays: its files and its instructions are there.
 */

import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { ChevronLeft } from '@/lib/icons'
import { confirm } from '@/store/confirm'

import { canAddFiles } from '../folders/files'
import { Heading } from '../folders/project-parts'

import { ClonePlace } from './clone-place'
import { $projectFilesOn } from './gate'
import { AddPlace } from './location-add'
import { ActionButton, AddMenu, PlaceRow, useReach } from './location-list'
import { gitWords, HOLDS_WORDS, LOCATION_TEXT, placeLine, type PlaceProblem, placeStatus } from './location-words'
import {
  addLocation,
  changeLocation,
  chatsWith,
  type Location,
  lookAgain,
  type NewPlace,
  type Place,
  removeLocation,
  useLocations
} from './locations'

const pathOf = (place: { label: null | string; path: string }): string => place.label ?? place.path

/** One place of the project, with what can be done to it. */
function Row({ all, location, onGone }: { all: readonly Location[]; location: Location; onGone: () => void }) {
  const reach = useReach()
  const [problem, setProblem] = useState<null | PlaceProblem>(null)
  const hasCopy = all.some(other => other.id !== location.id && (other.same_as ?? other.id) === (location.same_as ?? location.id))

  const change = async (changed: Parameters<typeof changeLocation>[1]) => {
    setProblem(null)
    await changeLocation(location, changed).catch((error: unknown) =>
      setProblem({ text: error instanceof Error ? error.message : String(error) })
    )
  }

  const remove = async () => {
    setProblem(null)

    try {
      const chats = await chatsWith(location)

      const removed = await confirm({
        confirmLabel: LOCATION_TEXT.remove,
        description: LOCATION_TEXT.removeAsk(chats),
        destructive: true,
        onConfirm: () => removeLocation(location),
        title: LOCATION_TEXT.removeTitle(pathOf(location))
      })

      if (removed) {
        onGone()
      }
    } catch (error) {
      setProblem({ text: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <PlaceRow
      holds={location.holds}
      line={placeLine(location, all)}
      onCheck={() => {
        setProblem(null)
        void lookAgain(location).then(setProblem)
      }}
      onHolds={holds => void change({ holds })}
      onMain={hasCopy && !location.is_main ? () => void change({ is_main: true }) : null}
      onRemove={location.main_folder ? undefined : () => void remove()}
      path={pathOf(location)}
      place={location.place}
      problem={
        problem ? (
          <span className="flex flex-wrap items-center gap-2">
            {problem.text}
            {problem.action ? <ActionButton action={problem.action} /> : null}
          </span>
        ) : null
      }
      status={placeStatus(location, reach)}
    />
  )
}

/** The folders of a project that is there. `beside`: next to the project's files (files.tsx), under this title and without
 *  the word on what chats are told. */
export function Places({ beside, projectId }: { beside?: string; projectId: string }) {
  const { error, locations, reload } = useLocations(projectId)
  const [adding, setAdding] = useState<'clone' | null | Place>(null)
  const canClone = useStore($projectFilesOn) && canAddFiles()
  const main = locations?.find(place => place.main_folder)
  const section = useRef<HTMLElement>(null)

  // The row, or the form, that had the focus is gone.
  const focusSection = () => section.current?.focus()

  return (
    <section
      aria-label={beside ?? LOCATION_TEXT.heading}
      className="outline-none"
      data-testid="athena-project-places"
      ref={section}
      tabIndex={-1}
    >
      <Heading title={beside ?? LOCATION_TEXT.heading}>
        {locations ? (
          <AddMenu
            disabled={adding !== null}
            onChoose={setAdding}
            onClone={canClone ? () => setAdding('clone') : undefined}
          />
        ) : null}
      </Heading>
      {error && !locations ? (
        <div className="mt-2 grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
          <p role="alert">{LOCATION_TEXT.failed(error)}</p>
          <Button onClick={reload} size="sm" type="button" variant="outline">
            {LOCATION_TEXT.tryAgain}
          </Button>
        </div>
      ) : null}
      {locations ? (
        <>
          <ul className="mt-1.5 border-t border-(--ui-stroke-tertiary)">
            {locations.map(location => (
              <Row all={locations} key={location.id} location={location} onGone={focusSection} />
            ))}
          </ul>
          {adding === 'clone' ? (
            <ClonePlace
              onDone={() => {
                setAdding(null)
                focusSection()
              }}
              parent={main ? main.path.replace(/[\\/][^\\/]+[\\/]?$/, '') : ''}
              projectId={projectId}
            />
          ) : adding ? (
            <AddPlace
              key={adding}
              known={locations}
              onAdd={place => addLocation(projectId, place)}
              onDone={() => {
                setAdding(null)
                focusSection()
              }}
              place={adding}
              projectId={projectId}
            />
          ) : null}
          {beside ? null : <p className="mt-3 text-label text-(--ui-text-tertiary)">{LOCATION_TEXT.told}</p>}
        </>
      ) : null}
    </section>
  )
}

/** The folders to add to a project that is being made: they are looked at now, and added once it is there. */
export function NewPlaces({
  leave,
  onAdding,
  onChange,
  places
}: {
  /** Leaves the dialog, before Settings opens. */
  leave: () => void
  /** A folder is being chosen: the project cannot be made meanwhile. */
  onAdding: (adding: boolean) => void
  onChange: (places: readonly NewPlace[]) => void
  places: readonly NewPlace[]
}) {
  const [adding, setAdding] = useState<null | Place>(null)
  const reach = useReach()

  const choose = (place: null | Place) => {
    setAdding(place)
    onAdding(place !== null)
  }

  return (
    <section aria-label={LOCATION_TEXT.heading} className="mt-3" data-testid="athena-new-project-places">
      <Heading title={LOCATION_TEXT.heading}>
        <AddMenu disabled={adding !== null} onChoose={choose} />
      </Heading>
      {places.length > 0 ? (
        <ul className="mt-1 border-t border-(--ui-stroke-tertiary)">
          {places.map(place => (
            <PlaceRow
              holds={place.holds}
              key={`${place.place}:${place.path}`}
              leave={leave}
              line={[HOLDS_WORDS[place.holds], gitWords(place.git)].filter(Boolean).join(' · ')}
              onHolds={holds => onChange(places.map(other => (other === place ? { ...place, holds } : other)))}
              onRemove={() => onChange(places.filter(other => other !== place))}
              path={pathOf(place)}
              place={place.place}
              status={placeStatus(place, reach)}
            />
          ))}
        </ul>
      ) : null}
      {adding ? (
        <AddPlace
          key={adding}
          known={places}
          leave={leave}
          onAdd={place => onChange([...places, place])}
          onDone={() => choose(null)}
          place={adding}
          projectId={null}
        />
      ) : null}
      {places.length > 0 ? <p className="mt-2 text-label text-(--ui-text-tertiary)">{LOCATION_TEXT.told}</p> : null}
    </section>
  )
}

/** The page. `name`: the project's, for the way back. */
export function ProjectSettingsPage({ name, projectId }: { name: string; projectId: string }) {
  const [, setParams] = useSearchParams()
  const title = useRef<HTMLHeadingElement>(null)

  useEffect(() => title.current?.focus(), [])

  return (
    <div
      className="h-full overflow-y-auto [scrollbar-gutter:stable] *:mx-auto *:w-full *:max-w-320"
      data-testid="athena-project-settings"
    >
      <div className="ps-8 pe-6 pt-[calc(var(--titlebar-height)+0.125rem)] pb-7 *:max-w-[44rem]">
        <Button
          aria-label={LOCATION_TEXT.back(name)}
          className="-ml-2 mb-1.5 max-w-full text-label text-primary hover:text-primary"
          onClick={() => setParams({ id: projectId })}
          size="xs"
          type="button"
          variant="ghost"
        >
          <ChevronLeft aria-hidden />
          <span className="truncate">{name}</span>
        </Button>
        <h1 className="mb-5 text-page-title text-foreground outline-none" ref={title} tabIndex={-1}>
          {LOCATION_TEXT.settings}
        </h1>
        <Places projectId={projectId} />
      </div>
    </div>
  )
}
