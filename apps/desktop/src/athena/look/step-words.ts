/**
 * F37: the words for a run of steps, from the clauses Hermes makes of them (tool/run-summary.ts): "Read 2 files and ran
 * 1 script" in place of "Explored 2 files, ran 1 command". Files that were only read are read, not explored, and the
 * agent's own Python is a script. In another language, and without the look, the clauses are joined as Hermes joins them.
 */

import { getRuntimeI18nLocale } from '@/i18n/runtime'

import { athenaBrandActive } from '../brand-text'

import { $athenaLook } from './look'

export function joinSteps(clauses: readonly string[], toolNames: readonly string[]): string {
  if (!athenaBrandActive() || !$athenaLook.get() || getRuntimeI18nLocale() !== 'en') {
    return clauses.join(', ')
  }

  const searched = toolNames.some(name => name === 'search_files' || name === 'list_files')
  const commanded = toolNames.includes('terminal')

  const words = clauses.map(clause => {
    const read = searched ? clause : clause.replace(/^(e)xplor(ed|ing) /i, (_, e, end) => READ[`${e}${end}`]!)

    return commanded ? read : read.replace(/^(ran|running) (\d+) command/i, '$1 $2 script')
  })

  return [words.slice(0, -1).join(', '), ...words.slice(-1)].filter(Boolean).join(' and ')
}

const READ: Readonly<Record<string, string>> = { Eed: 'Read ', Eing: 'Reading ', eed: 'read ', eing: 'reading ' }
