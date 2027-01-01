// Athena's Project section (F39 slice 22): a job in a project's folder on the HPC that was not started from here, as main
// and the renderer both name it. No runtime imports, so the renderer and the sandboxed preload can use these. What main
// does with them is in project-foreign-jobs.ts.

import type { ProjectRunCancelResult } from './project-run-types'

/** renderer → main (mirrored in preload-bridge.ts): the user did not start this job, and cancels it. */
export const PROJECT_FOREIGN_CANCEL = 'athena:projects:foreign-cancel'

/** What `window.athenaDesktop.projects` has for these jobs. Refused while row F39 or F19 is off. */
export interface ProjectForeignJobsApi {
  /**
   * Cancel a job that was not started from here, by the token main gave it, and take the project's level back to
   * `asks`. The window asks the user first. `unknown_run`: main has no such job. With `already_ended` and `not_found`
   * there was nothing to cancel, and the level went back all the same.
   */
  cancelForeign: (job: { token: string }) => Promise<ProjectRunCancelResult>
}
