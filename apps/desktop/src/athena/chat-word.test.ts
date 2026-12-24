// F24 slice 19: in the Athena build a conversation is a chat, everywhere a user reads English. A merge from Hermes can
// bring a new text that says "session": the catalogs are changed by the pass, a string written in the code fails here
// until its line calls `chatText`, and a message about signing in fails until somebody has read it (SIGN_IN).
import { readFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { afterEach, describe, expect, test } from 'vitest'

import { TRANSLATIONS } from '@/i18n/catalog'
import { resetAppLocaleRegistry, resolveTranslations } from '@/i18n/registry'
import { BOTS_LOCALES } from '@/plugins/hermes-bots/i18n'
import { KANBAN_LOCALES } from '@/plugins/kanban/i18n'

import { OTHER_SESSION_KEYS, sayChat } from '../../electron/athena/chat-word'
import { sampleMessage } from '../../electron/athena/hermes-names'

import { brandCatalog, chatText, foundByBothWords, setAthenaBrandForTests } from './brand-text'
import { DESKTOP } from './scripts/hermes-inventory'
import { sourceFiles } from './scripts/hermes-scan'

/** Every message of a catalog with its key; a function by its output for placeholders. */
function messages(tree: unknown, key = ''): Array<[key: string, text: string]> {
  if (typeof tree === 'string') {
    return [[key, tree]]
  }

  if (typeof tree === 'function') {
    return [[key, sampleMessage(tree as (...args: unknown[]) => unknown)]]
  }

  return tree && typeof tree === 'object'
    ? Object.entries(tree).flatMap(([child, next]) => messages(next, key ? `${key}.${child}` : child))
    : []
}

const at = (tree: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree)

/** Still says "session" for something the pass was not told about, also inside a word ("cross-session"). */
const leftOver = (text: string): boolean => {
  const apart = text.replace(/-(?=sessions?\b)|(?<=\bsessions?)-/gi, ' ')

  return sayChat(apart) !== apart
}

afterEach(() => {
  setAthenaBrandForTests(null)
  resetAppLocaleRegistry()
})

describe('the word for a conversation', () => {
  test.each([
    ['New session', 'New chat'],
    ['Search sessions…', 'Search chats…'],
    ['Show all 12 sessions', 'Show all 12 chats'],
    ['Compressed 3 group chat sessions', 'Compressed 3 group chats'],
    ['Allow this session', 'Allow in this chat'],
    ["Couldn't load this session", "Couldn't load this chat"]
  ])('%s → %s', (hermes, athena) => {
    expect(sayChat(hermes)).toBe(athena)
  })

  test.each([
    'Paste the remote session token',
    'Your remote gateway session has expired. Sign in again to reconnect.',
    'You are signed in; the session refreshes automatically.',
    'Could not start voice session',
    'Start an HPC session',
    'Expedition session…',
    'Run `hermes sessions recover` or read ~/.hermes/sessions/x',
    'session_search, session.reset, session-scoped'
  ])('stays in: %s', text => {
    expect(sayChat(text)).toBe(text)
  })

  test("a user's own words in a message stay", () => {
    expect(sayChat('No sessions match “My session notes”.', ['My session notes'])).toBe(
      'No chats match “My session notes”.'
    )
  })
})

describe('English in the Athena build', () => {
  test('the catalog says chat, also in a message built from values, and keeps the values', () => {
    setAthenaBrandForTests(true)
    const t = resolveTranslations('en')

    expect(t.sidebar.nav['new-session']).toBe('New chat')
    expect(t.keybinds.actions['session.new']).toBe('New chat')
    expect(t.sidebar.noMatch('session 3')).toBe('No chats match “session 3”.')
    expect(messages(t).filter(([key, text]) => !OTHER_SESSION_KEYS[key] && leftOver(text))).toEqual([])
  })

  test.each([
    ['hermes-bots', BOTS_LOCALES.en],
    ['kanban', KANBAN_LOCALES.en]
  ])("so does the %s plugin's", (_id, bundle) => {
    setAthenaBrandForTests(true)

    expect(messages(brandCatalog(bundle, 'en')).filter(([, text]) => leftOver(text))).toEqual([])
  })

  test('a message kept by its key is still there, and still says session', () => {
    setAthenaBrandForTests(true)
    const t = resolveTranslations('en')

    for (const key of Object.keys(OTHER_SESSION_KEYS)) {
      const message = at(t, key)

      expect(typeof message === 'function' ? sampleMessage(message as never) : message, key).toMatch(/session/i)
    }
  })

  // The pass cannot tell a sign-in from a conversation. These were read: each is about a chat.
  test('a message that the pass changes and that speaks of signing in was read by a person', () => {
    const signIn = /sign\w*(?: you)?[ -]?(?:in|out)\b|log(?:ged)? ?(?:in|out)\b|token|expired|cookie|password/i

    const changed = messages(TRANSLATIONS.en)
      .filter(([key, text]) => !OTHER_SESSION_KEYS[key] && signIn.test(text) && sayChat(text) !== text)
      .map(([key]) => key)

    expect(changed.sort()).toEqual(SIGN_IN)
  })
})

const SIGN_IN = [
  'freeTier.busyBody',
  'freeTier.setupFailed.locked',
  'freeTier.unreachableBody',
  'prompts.sudoDesc',
  'settings.toolsets.browserRealProfile.description',
  'settings.toolsets.browserRealProfile.disabledMessage',
  'shell.statusbar.cacheHitRateTitle'
]

test('other languages keep their words', () => {
  setAthenaBrandForTests(true)

  expect(resolveTranslations('fr').sidebar.nav['new-session']).toBe(TRANSLATIONS.fr.sidebar.nav['new-session'])
  expect(brandCatalog({ hint: 'Cette session' }, 'fr')).toEqual({ hint: 'Cette session' })
})

test('a stock build says session', () => {
  setAthenaBrandForTests(false)

  expect(resolveTranslations('en')).toBe(TRANSLATIONS.en)
  expect(chatText('New session')).toBe('New session')

  const groups = [{ items: [{ label: 'New session' }] }]
  expect(foundByBothWords(groups)).toBe(groups)
})

test('the command palette finds a row by both words', () => {
  setAthenaBrandForTests(true)

  const [group] = foundByBothWords([
    {
      items: [{ keywords: ['create'], label: 'New chat' }, { keywords: ['session'], label: 'Pin' }, { label: 'Theme' }]
    }
  ])

  expect(group!.items.map(item => (item.keywords ?? []).join(' '))).toEqual(['create sessions', 'session chats', ''])
})

// ── Text written in the code ──────────────────────────────────────────────────────────────────────────────────────

/** Files whose "session" no user reads as a conversation, or that Athena does not show. */
const ELSEWHERE: ReadonlyArray<[file: RegExp, why: string]> = [
  [/^electron\/(windows-)?remote-lifecycle\.ts$/, 'scripts run on a remote host'],
  [/^src\/plugins\/hermes-bots\//, 'Bot Mode, which Athena does not have (row S123)'],
  [/gateway-event\/server-request|^electron\/window-below\.ts$/, 'answers to the agent'],
  [/^src\/lib\/desktop-slash-commands\.ts$/, 'descriptions, changed where they are read (desktopSlashDescription)'],
  [/^src\/app\/chat\/right-rail\/preview-annotate-host\.ts$/, 'a script run in the preview'],
  [/^src\/components\/pane-shell\/tree\/renderer\/index\.tsx$/, 'a stylesheet']
]

/** Calls whose text goes to a log or to code, and the ones that change it. An error's text is the engine's or a
 *  programmer's; the ones a user meets are changed with `chatText` as well. */
const NOT_SHOWN =
  /^(chatText|loadWindowUrl|console\.\w+|rememberLog|log|super|\w*Error|\w+\.(log|warn|includes|fail|decline))$/

/** The text a user may read in `source` that calls a conversation a session, with its line. */
function saysSession(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const found: string[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || (ts.isJsxAttribute(node) && node.name.getText() === 'className')) {
      return
    }

    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && NOT_SHOWN.test(node.expression.getText())) {
      return
    }

    const text = ts.isTemplateExpression(node)
      ? node.head.text + node.templateSpans.map(span => `{}${span.literal.text}`).join('')
      : ts.isStringLiteralLike(node) || ts.isJsxText(node)
        ? node.text
        : ''

    // Words, and not a name in the code: with a space inside, or a capital.
    if ((/\w \w/.test(text.trim()) || /^[A-Z]/.test(text.trim())) && sayChat(text) !== text) {
      found.push(
        `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${text.replace(/\s+/g, ' ').trim()}`
      )
    }

    ts.forEachChild(node, visit)
  }

  visit(tree)

  return found
}

describe('text written in the code', () => {
  test('each line that calls a conversation a session calls chatText', () => {
    const open = sourceFiles(DESKTOP)
      .filter(file => !ELSEWHERE.some(([pattern]) => pattern.test(file)))
      .flatMap(file => {
        const source = readFileSync(path.join(DESKTOP, file), 'utf8')

        return /\bsessions?\b/i.test(source) ? saysSession(file, source) : []
      })

    expect(open).toEqual([])
  }, 60_000)

  test('the check finds a new one', () => {
    expect(
      saysSession(
        'x.tsx',
        `const a = { label: 'Sessions', kind: 'session', hint: 'Paste a session token' }
         const b = <p title="Open this session">Archive the session</p>
         const c = chatText('New session')
         console.warn('no session here')`
      )
    ).toEqual(['x.tsx:1 Sessions', 'x.tsx:2 Open this session', 'x.tsx:2 Archive the session'])
  })
})
