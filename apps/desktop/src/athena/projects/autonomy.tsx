/**
 * "What Athena may do here" on the Compute tab (F39 slice 05): the project's level, and what it means for each thing
 * Athena does. The rules are main's own table (electron/athena/project-rule-types.ts): this only shows it, and says
 * which of them main holds, which are a check, and which one no level holds. A level that cannot be chosen says why.
 */

import { useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Lock } from '@/lib/icons'
import { cn } from '@/lib/utils'

import {
  PROJECT_LEVELS,
  PROJECT_RULES,
  type ProjectAnswer,
  type ProjectLevel,
  type ProjectLevelView
} from '../../../electron/athena/project-rule-types'
import { dayWords } from '../folders/overview-text'
import { Heading } from '../folders/project-parts'

import { ACTION_WORDS, answerWords, COMPUTE_TEXT, LEVEL_WORDS } from './compute-words'
import { chooseLevel, useProjectLevel } from './level'
import { LevelProblem } from './level-problem'
import { SmallJobs } from './small-jobs'

const ANSWER_LOOKS: Readonly<Record<ProjectAnswer, string>> = {
  asks: 'text-(--status-warning)',
  never: 'text-(--ui-text-secondary)',
  own: 'text-(--status-success)'
}

function Levels({ onChoose, view }: { onChoose: (level: ProjectLevel) => void; view: ProjectLevelView }) {
  const id = useId()

  return (
    <div
      aria-label={COMPUTE_TEXT.levels}
      className="mt-3 flex flex-wrap gap-0.5 rounded-lg border border-(--ui-stroke-secondary) bg-(--ui-bg-quinary) p-0.75"
      role="group"
    >
      {PROJECT_LEVELS.map(level => {
        const why = view.off[level]

        return (
          <button
            aria-describedby={why ? `${id}-${why}` : undefined}
            aria-disabled={why ? true : undefined}
            aria-pressed={level === view.level}
            className={cn(
              'flex min-h-8 flex-auto flex-wrap items-center justify-center gap-x-1.5 rounded-md px-3 py-1 text-label outline-none focus-visible:outline-2 focus-visible:outline-ring',
              level === view.level
                ? 'bg-(--ui-row-active-background) font-medium text-foreground'
                : why
                  ? 'cursor-default text-(--ui-text-tertiary)'
                  : 'cursor-pointer text-(--ui-text-secondary) hover:text-foreground'
            )}
            key={level}
            onClick={() => {
              if (!why && (level !== view.level || view.problem)) {
                onChoose(level)
              }
            }}
            type="button"
          >
            {why === 'admin' ? <Lock aria-hidden className="size-3.5 shrink-0" /> : null}
            {LEVEL_WORDS[level]}
            {why === 'not_yet' ? <span className="text-(--ui-text-tertiary)">({COMPUTE_TEXT.notYet})</span> : null}
          </button>
        )
      })}
      <span className="sr-only" id={`${id}-not_yet`}>
        {COMPUTE_TEXT.notYetHint}
      </span>
      <span className="sr-only" id={`${id}-admin`}>
        {COMPUTE_TEXT.adminLimit(LEVEL_WORDS[highest(view)])}
      </span>
    </div>
  )
}

/** The highest level the admin allows. */
const highest = ({ off }: ProjectLevelView): ProjectLevel =>
  PROJECT_LEVELS.filter(level => off[level] !== 'admin').at(-1) ?? PROJECT_LEVELS[0]!

function Rules({ level }: { level: ProjectLevel }) {
  return (
    <dl className="m-0 mt-1.5" data-testid="athena-project-rules">
      {PROJECT_RULES.map(({ action, answers }) => (
        <div
          className="flex justify-between gap-4 border-b border-(--ui-stroke-tertiary) py-2.5 text-label"
          data-action={action}
          key={action}
        >
          <dt className="min-w-0 text-foreground">{ACTION_WORDS[action]}</dt>
          <dd className={cn('m-0 shrink-0', ANSWER_LOOKS[answers[level]])}>{answerWords(action, answers[level])}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Autonomy({ projectId }: { projectId: string }) {
  const { failed, reload, view } = useProjectLevel(projectId)
  const [notSaved, setNotSaved] = useState(false)

  const choose = async (level: ProjectLevel) => {
    setNotSaved(false)
    setNotSaved(!(await chooseLevel(projectId, level)))
  }

  return (
    <section className="min-w-0" data-testid="athena-project-autonomy">
      <Heading title={COMPUTE_TEXT.may} />
      {view ? (
        <div className="mt-1.5 border-t border-(--ui-stroke-tertiary)">
          <Levels onChoose={level => void choose(level)} view={view} />
          <LevelProblem problem={view.problem} />
          {view.back ? (
            <p className="mt-2 text-label text-pretty text-(--ui-text-secondary)" data-testid="athena-project-level-back">
              {COMPUTE_TEXT.levelBack(view.back.job, dayWords(Date.parse(view.back.at) / 1000))}
            </p>
          ) : null}
          {notSaved ? (
            <p className="mt-2 text-label text-(--status-danger)" role="alert">
              {COMPUTE_TEXT.notSaved}
            </p>
          ) : null}
          {Object.values(view.off).includes('admin') ? (
            <p aria-hidden className="mt-2 text-label text-(--ui-text-secondary)" data-testid="athena-project-admin-limit">
              {COMPUTE_TEXT.adminLimit(LEVEL_WORDS[highest(view)])}
            </p>
          ) : null}
          <SmallJobs projectId={projectId} />
          <Rules level={view.level} />
          <div className="mt-3 grid gap-1.5 text-label text-pretty text-(--ui-text-tertiary)">
            <p>{COMPUTE_TEXT.hospital}</p>
            <p>{COMPUTE_TEXT.kept}</p>
            {view.level === 'suggests' ? <p>{COMPUTE_TEXT.submitYourself}</p> : null}
            <p>{COMPUTE_TEXT.stop}</p>
          </div>
        </div>
      ) : failed ? (
        <div className="mt-2 grid justify-items-start gap-2 text-body text-(--ui-text-secondary)">
          <p role="alert">{COMPUTE_TEXT.levelFailed}</p>
          <Button onClick={reload} size="sm" type="button" variant="outline">
            {COMPUTE_TEXT.tryAgain}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
