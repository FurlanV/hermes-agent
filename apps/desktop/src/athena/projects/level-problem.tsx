/**
 * Why the level on the Compute tab may not be the one the user chose (F39 slice 05): what main wrote down was changed, or
 * cannot be read (electron/athena/project-rules.ts `problem`). It stays until the user chooses a level, also the same one.
 */

import type { ProjectLevelProblem as Problem } from '../../../electron/athena/project-rule-types'

export const LEVEL_PROBLEM: Readonly<Record<Problem, string>> = {
  changed: 'The level you chose was changed outside this page, so the lower one counts. Choose a level to settle it.',
  unreadable: 'Athena cannot read which level you chose, so it only suggests here. Choose a level to settle it.'
}

export function LevelProblem({ problem }: { problem?: Problem }) {
  return problem ? (
    <p className="mt-2 text-label text-pretty text-(--status-warning)" data-testid="athena-project-level-problem" role="status">
      {LEVEL_PROBLEM[problem]}
    </p>
  ) : null
}
