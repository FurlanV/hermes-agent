// @vitest-environment node
// F24 slice 02: a project is called a project. "Folder" is only the folder on disk. This reads the text a user can
// see out of Athena's own files and fails on "folder" outside the disk-folder phrases below.
//
// It reads every directory of `src/athena` but the ones named in `ELSEWHERE`, so a new one is read too. The gateway's
// text for the Desktop is read by `tests/hermes_cli/test_athena_folder_words.py` in the same way.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { describe, expect, test } from 'vitest'

import { FEATURE_ROWS } from '../../../electron/athena/feature-registry'

const athena = path.resolve(import.meta.dirname, '..')

/** Their "folder" is one on the cluster, on the workbench or of a skill, never a project. */
const ELSEWHERE = new Set(['catalog', 'managed', 'scripts'])

/** The words for the places a project has on disks (F39 slice 04), and for what is brought to and from them (slice 13):
 *  each "folder" in them is one on a disk. */
const PLACES = new Set(['projects/location-words.ts', 'projects/bring-words.ts'].map(file => path.normalize(file)))

/** What "folder" may mean: the folder on disk. */
const DISK_FOLDER: readonly RegExp[] = [
  /\bproject[’']s folder\b/gi, // the project's folder
  /\bproject folders?\b/gi, // "Project folder", "Where project folders are kept"
  /\bwhose folder\b/gi,
  /^Show \{\} in its folder$/g, // a file, in the Finder or Explorer
  /^Open folder$/g, // shows the project's folder in the Finder or Explorer
  /\b(an existing|a) folder\b/gi, // one on disk; a project is "a project"
  /\bthe folder \{\}/gi // the folder <path>
]

/** The text of `source` a user may read: strings and JSX text with a space or a capital, `{}` for each value. */
function shownText(source: ts.SourceFile): string[] {
  const found: string[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      return
    }

    if (ts.isTemplateExpression(node)) {
      found.push(node.head.text + node.templateSpans.map(span => `{}${span.literal.text}`).join(''))
    } else if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) {
      found.push(node.text)
    }

    ts.forEachChild(node, visit)
  }

  visit(source)

  return found.map(text => text.trim()).filter(text => /\s/.test(text) || /^[A-Z]/.test(text))
}

/** `text` when it says "folder" for something that is not a folder on disk. */
const saysFolder = (text: string): boolean =>
  /folder/i.test(DISK_FOLDER.reduce((left, phrase) => left.replace(phrase, ''), text))

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)

    if (entry.isDirectory()) {
      return ELSEWHERE.has(path.relative(athena, full)) ? [] : sources(full)
    }

    // Tests, and the fixtures only tests read.
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|fixture|upstream-when-off/.test(entry.name) ? [full] : []
  })
}

describe('the word for a project', () => {
  test('no text of Athena’s says "folder" for one', () => {
    const files = sources(athena).filter(file => !PLACES.has(path.relative(athena, file)))

    const wrong = files.flatMap(file =>
      shownText(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true))
        .filter(saysFolder)
        .map(text => `${path.relative(athena, file)}: ${text}`)
    )

    expect(files.some(file => file.endsWith('folder-page.tsx'))).toBe(true)
    expect(wrong).toEqual([])
  })

  test('no feature row of the Projects area does', () => {
    const titles = FEATURE_ROWS.filter(row => row.area === 'Projects').map(row => row.title)

    expect(titles.length).toBeGreaterThan(1)
    expect(titles.filter(saysFolder)).toEqual([])
  })

  test('the check finds the old words, and lets the folder on disk be one', () => {
    const source = ts.createSourceFile(
      'x.tsx',
      `const t = { a: 'New folder', b: 'Folders', c: (p: string) => \`This folder is gone: \${p}\`, icon: 'folder' }
       const j = <p>Move to folder</p>`,
      ts.ScriptTarget.Latest,
      true
    )

    expect(shownText(source).filter(saysFolder)).toEqual([
      'New folder',
      'Folders',
      'This folder is gone: {}',
      'Move to folder'
    ])
    expect(saysFolder('Use an existing folder')).toBe(false)
    expect(saysFolder('This project’s folder is missing: {}')).toBe(false)
  })
})
