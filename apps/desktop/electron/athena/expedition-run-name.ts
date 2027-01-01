// Athena's Project section (F39 slice 18): the name of a job on the workbench. A job there has no tag, so the token of its
// run, by which main finds a job whose creation was never answered, is the end of its name: `Yearly table (athena
// 0123456789abcdef)`. A name that is too long with it is cut; the token never is.

import { EXPEDITION_JOB_LIMITS } from './expedition-submit-types'

const MARK = / ?\(athena ([0-9a-f]{16})\)$/

/** `name` without the mark of a run. */
export const expeditionPlainName = (name: string): string => name.replace(MARK, '')

/** The token at the end of a job's name; null for a job without one. */
export const expeditionRunTokenOf = (name: string): null | string => MARK.exec(name)?.[1] ?? null

/** The name a job is created with: the user's, cut where the workbench's limit asks for it, and the token. */
export function expeditionRunName(name: string, token: string): string {
  const mark = ` (athena ${token})`
  const room = EXPEDITION_JOB_LIMITS.maxNameChars - mark.length
  const plain = expeditionPlainName(name)

  // Never half of a character that takes two.
  return `${plain.length <= room ? plain : plain.slice(0, room).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}${mark}`
}
