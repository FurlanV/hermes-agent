/**
 * F24 slice 19: a conversation is a chat, everywhere a user reads. Hermes calls it a session; in the Athena build its
 * English text says "chat" instead. "Session" stays where it means something else: signing in, a voice call, a
 * browser. The sessions on the cluster and on Expedition are Athena's own text, which does not come through here.
 *
 * Code names, stored keys, slash commands, other languages and what the agent reads keep "session". Pure functions
 * only: the main process and the renderer both read this file (`brand-text.ts` in each).
 */

import { type NamingPattern, PROTECT_PATTERNS } from './hermes-names'

/** A session that is not a conversation. */
export const OTHER_SESSIONS: readonly NamingPattern[] = [
  { pattern: '[Ss]ession tokens?', why: 'what a gateway is signed in with' },
  { pattern: '(?:browser|gateway|Cloud|OAuth|[Ss]ign-in) session', why: 'being signed in' },
  { pattern: 'the session refreshes', why: 'being signed in' },
  { pattern: 'Session logged out|Your session was logged out', why: 'being signed in' },
  { pattern: 'voice session', why: 'one call in voice mode' },
  { pattern: 'real-profile session', why: 'a browser the agent works in' },
  { pattern: '(?:desktop|Wayland|Xorg|interactive) session', why: 'the login on this computer' },
  { pattern: 'hermes sessions [a-z]+', why: 'a command' },
  { pattern: '(?:HPC|Expedition) sessions?', why: 'the agent working on the cluster or on the workbench' }
]

/** Messages whose session is the time the app is open, or a sign-in, with nothing in the words to tell. */
export const OTHER_SESSION_KEYS: Readonly<Record<string, string>> = {
  'interfaceMode.sessionNote': 'until the app closes',
  'prompts.vaultUnlockDesc': 'a password manager is unlocked for the app, not for one chat',
  'settings.vault.sources.blurb': 'a password manager is unlocked for the app, not for one chat',
  'settings.vault.sources.unlocked': 'a password manager is unlocked for the app, not for one chat',
  'settings.vault.sources.unlockedDesc': 'a password manager is unlocked for the app, not for one chat'
}

/** Whole phrases, where the word alone would read badly. */
const PHRASES: ReadonlyArray<[from: string, to: string]> = [['Allow this session', 'Allow in this chat']]

/** The word, and not a part of a name: `session_search`, `session.reset`, `--resume-session`, `sessions/`. */
const WORD = /(?<![\w./\\-])(chat )?([Ss])ession(s?)(?![\w/\\=(-]|\.\w)/g

const KEPT = new RegExp([...OTHER_SESSIONS, ...PROTECT_PATTERNS].map(item => `(?:${item.pattern})`).join('|'), 'g')

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const spans = (text: string, pattern: RegExp): Array<[number, number]> =>
  [...text.matchAll(pattern)].filter(([found]) => found).map(match => [match.index, match.index + match[0].length])

/**
 * `input` with every session that is a conversation called a chat. `protect` has the values a message was built from,
 * such as a chat's own title: they stay as they are.
 */
export function sayChat(input: string, protect: readonly string[] = []): string {
  if (!/session/i.test(input)) {
    return input
  }

  const text = PHRASES.reduce((out, [from, to]) => out.split(from).join(to), input)

  const kept = [
    ...spans(text, KEPT),
    ...protect.filter(value => /session/i.test(value)).flatMap(value => spans(text, new RegExp(escape(value), 'g')))
  ]

  return text.replace(WORD, (match: string, chat: string | undefined, initial: string, plural: string, at: number) => {
    const word = at + (chat?.length ?? 0)

    if (kept.some(([start, end]) => word >= start && word < end)) {
      return match
    }

    // "Group chat sessions" are group chats.
    return `${chat ? 'chat' : initial === 'S' ? 'Chat' : 'chat'}${plural}`
  })
}
