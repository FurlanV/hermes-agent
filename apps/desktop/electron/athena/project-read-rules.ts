// Athena's Project section (F39 slice 10): what a plan may learn of a file that is on the HPC or on Expedition.
//
// The plan is written by the plugin (athena `client/athena_projects`), which holds no connection: it asks main over the
// two local sockets (project-reads.ts). These are the rules main keeps for both places, whatever the plugin asks:
//
// - **Which file.** A path below a folder that is in a project, without `..` or a control character. Nothing hidden, but
//   for the project's notes (`.athena/notes.md`). Nothing whose name says that it holds a password or a key.
// - **What of it** (`kindOf`, by the name, and `saidOf`, by what is in it): the text of a script, a settings file or a
//   document; of a table the names of its columns, what kind of values each holds and how many lines there are, worked
//   out here, and **never a value**; of everything else (`.json`, `.sql`, a log, a notebook, a name this does not know)
//   only size and time. A script or a document that is a table inside is a table.
// - **The names of a table's columns** (`columnsOf`) are given only when the first line can be told from the rows below
//   it. A table without a heading has data in its first line.

import path from 'node:path'

import { sensitiveFileBlockReason } from '../hardening'

import { looksSecret } from './project-secret-names'

/** The most of one file that is read. */
export const PROJECT_READ_BYTES = 256 * 1024

/** The notes of the cluster's folder of a project (F22). */
export const PROJECT_NOTES = '.athena/notes.md'

/** What the values of a column are; `empty`: there is none in the first rows. */
export type ProjectColumnType = 'date' | 'empty' | 'number' | 'text'

export interface ProjectColumns {
  /** The names in the first line; null when it cannot be told from data. */
  columns: null | string[]
  /** One for each column, by the first rows. */
  types: ProjectColumnType[]
}

export type ProjectReadKind = 'other' | 'table' | 'text'

/** By what a file is known again: its content; its size and time; its size and the content of its first part. */
export type ProjectPrintMethod = 'sha256' | 'start' | 'stat'

/** Why nothing is known of one file. `late`: the time was over before its turn. */
export type ProjectPrintTrouble = 'late' | 'missing' | 'not_a_file' | 'refused' | 'unreadable'

export type ProjectPrint =
  | { fingerprint: string; method: ProjectPrintMethod; modified: null | number; size: null | number; state: 'seen' }
  | { state: ProjectPrintTrouble }

/** What main says of one file it read. */
export type ProjectRead = {
  kind?: ProjectReadKind
  /** Of a table: how many lines were looked at. */
  lines?: number
  /** Of a text. */
  text?: string
  /** Whether that is all of it. */
  whole?: boolean
} & Partial<ProjectColumns> &
  ProjectPrint

const MAX_PATH = 1024

/** Whether a plan may ask about this path, from the folder of the project. */
export function mayBeAsked(file: string): boolean {
  const parts = file.split('/')

  return (
    file.length <= MAX_PATH &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f\ufffd\\]/.test(file) &&
    parts.every(part => part !== '' && part !== '.' && part !== '..') &&
    (file === PROJECT_NOTES || !parts.some(part => part.startsWith('.'))) &&
    !looksSecret(file) &&
    !sensitiveFileBlockReason(`/${file}`)
  )
}

const TEXTS = new Set(
  (
    '.bash .cfg .cwl .do .ini .jl .m .md .nf .pl .py .qmd .r .rmd .rst .sas .sbatch .sh .slurm .smk .toml .wdl .yaml ' +
    '.yml .zsh'
  ).split(' ')
)

const TEXT_NAMES = /^(?:changelog|dockerfile|licen[cs]e|makefile|readme|requirements[\w-]*|snakefile)(?:\.txt)?$/i
const TABLES = new Set(['.csv', '.tab', '.tsv', '.txt'])

export function kindOf(file: string): ProjectReadKind {
  const name = path.posix.basename(file)
  const ending = path.posix.extname(name).toLowerCase()

  return TEXT_NAMES.test(name) || TEXTS.has(ending) ? 'text' : TABLES.has(ending) ? 'table' : 'other'
}

/** The stricter of two: a link has a name, and what it leads to has one. */
export const stricter = (one: ProjectReadKind, other: ProjectReadKind): ProjectReadKind =>
  [one, other].includes('other') ? 'other' : [one, other].includes('table') ? 'table' : 'text'

// ── The names of a table's columns ──────────────────────────────────────────

const MAX_COLUMNS = 200
const MAX_ROWS = 25
const MAX_LOOKED = 200
const MARKS = ['\t', ';', ',', '|']

const NAME = /^[\p{L}_][\p{L}\p{N}_ .()/%#:+-]{0,79}$/u
const DATE = /^(?:\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}|\d{1,2}:\d{2})/
const NUMBER = /^[-+]?(?:\d+[.,]?\d*|[.,]\d+)(?:e[-+]?\d+)?%?$/i
const NOTHING = /^(?:|\.|-|na|nan|null|none|n\/a)$/i

/** The fields of one line. A field in quotes may hold the mark. */
function fieldsOf(line: string, mark: string): string[] {
  const fields: string[] = []
  let field = ''
  let quoted = false

  for (const one of line) {
    if (one === '"') {
      quoted = !quoted
    } else if (one === mark && !quoted) {
      fields.push(field.trim())
      field = ''
    } else {
      field += one
    }
  }

  return [...fields, field.trim()]
}

const count = (line: string, mark: string) => line.split(mark).length - 1

function markOf(file: string, first: string): null | string {
  switch (path.posix.extname(file).toLowerCase()) {
    case '.tab':

    case '.tsv':
      return '\t'

    case '.csv':
      return count(first, ';') > count(first, ',') ? ';' : ','

    default:
      return MARKS.find(mark => first.includes(mark)) ?? null
  }
}

/** What stands in a row and is no name of a column, as the plugin's `shown.py` has it. */
const VALUE =
  /^(?:n\/?a|nan|null|none|nil|missing|unknown|yes|no|true|false|m|f|male|female|positive|negative|oui|non|homme|femme)$|\d{5}/i

const isHeld = (value: string | undefined) => value !== undefined && !NOTHING.test(value)

function typeOf(values: readonly (string | undefined)[]): ProjectColumnType {
  const held = values.filter(isHeld) as string[]

  return held.length === 0
    ? 'empty'
    : held.every(value => NUMBER.test(value))
      ? 'number'
      : held.every(value => DATE.test(value))
        ? 'date'
        : 'text'
}

/**
 * The names of a table's columns and what kind of values stand under them. No names when the first line may be data: a
 * field that is no name or is there again below it, or no column whose name stands above numbers or dates only.
 */
export function columnsOf(file: string, text: string): ProjectColumns {
  const lines = text
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .filter(line => line.trim() !== '' && !line.startsWith('##'))
    .slice(0, MAX_ROWS + 1)

  const first = lines[0]?.replace(/^#/, '')
  const mark = first === undefined ? null : markOf(file, first)

  if (first === undefined || mark === null) {
    return { columns: null, types: [] }
  }

  const names = fieldsOf(first, mark)
  const rows = lines.slice(1).map(line => fieldsOf(line, mark))
  const types = names.map((_name, at) => typeOf(rows.map(row => row[at])))

  // The column of the rows' own names has none in a table of R's.
  const named = names.every(
    (name, at) =>
      (at === 0 && name === '') ||
      (NAME.test(name) &&
        !DATE.test(name) &&
        !VALUE.test(name) &&
        !rows.some(row => row[at]?.toLowerCase() === name.toLowerCase()))
  )

  const measured = names.some((name, at) => name !== '' && ['date', 'number'].includes(types[at]!))

  return named && measured && new Set(names).size === names.length
    ? { columns: names.slice(0, MAX_COLUMNS), types: types.slice(0, MAX_COLUMNS) }
    : // The first line is a row like the others.
      {
        columns: null,
        types: names.map((name, at) => typeOf([name, ...rows.map(row => row[at])])).slice(0, MAX_COLUMNS)
      }
}

/** Whether a text is a table, whatever its name says: nearly all its lines have the same number of one mark. */
export function isTabular(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .filter(line => line.trim() !== '')
    .slice(0, MAX_LOOKED)

  return (
    lines.length >= 4 &&
    MARKS.some(mark => {
      const counts = lines.map(line => count(line, mark))
      const usual = [...counts].sort((one, other) => one - other)[Math.floor(counts.length / 2)]!

      // One comma in each line is a list or a sentence.
      return usual >= 2 && counts.filter(one => one === usual).length >= lines.length * 0.8
    })
  )
}

/** What may be said of the bytes that were read. `whole`: they are the whole file. */
export function saidOf(
  file: string,
  kind: ProjectReadKind,
  text: null | string,
  whole: boolean
): Pick<ProjectRead, 'columns' | 'kind' | 'lines' | 'text' | 'types' | 'whole'> {
  if (kind === 'other' || text === null || text.includes('\0')) {
    return { kind: 'other' }
  }

  if (kind === 'text' && !isTabular(text)) {
    return { kind, text, whole }
  }

  // The last line may have been cut.
  const lines = whole ? text : text.slice(0, text.lastIndexOf('\n') + 1)

  return {
    ...columnsOf(file, lines),
    kind: 'table',
    lines: lines.split('\n').length - (lines.endsWith('\n') || lines === '' ? 1 : 0),
    whole
  }
}
