/** F37: the effort in the message box in words, "Medium effort" in place of Hermes' short "Med". */

import type { Translations } from '@/i18n/types'
import { normalize } from '@/lib/text'

type EffortWords = Translations['shell']['modelOptions']

const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const

/** Null for a level with no words of its own, such as off: the short label says it. */
export function effortWords(effort: string, words: EffortWords): null | string {
  const level = LEVELS.find(name => name === normalize(effort))

  return level ? `${words[level]} ${words.effort.toLocaleLowerCase()}` : null
}
