/**
 * F14: the renderer's brand pass. In the Athena build, text a user reads names Athena instead of Hermes, under the
 * naming rules in `electron/athena/hermes-names.ts`. In a stock build (and wherever no Athena client-config snapshot exists, such
 * as tests without the Electron bridge) every function here returns its input unchanged.
 *
 * - `brandCatalog` maps a whole translation catalog; `resolveTranslations` (`src/i18n/registry.ts`) calls it, so
 *   React's `t`, `translateNow` and backend language packs all pass through it.
 *   While the Athena look is on it also gives the few texts of `LOOK_TEXT` their own words (F37).
 * - `brandText` is for one string written directly in upstream code: the line is wrapped, the text stays upstream's.
 */
import { KEEP_KEYS, renameHermes } from '../../electron/athena/hermes-names'

import { $athenaLook } from './look/look'
import { athenaStrings } from './strings'

let override: boolean | null = null

/** True in the Athena build: the preload has a client-config snapshot whose variant is not `stock`. */
export function athenaBrandActive(): boolean {
  if (override !== null) {
    return override
  }

  if (typeof window === 'undefined') {
    return false
  }

  const snapshot = (window as { athenaDesktop?: { clientConfig?: { snapshot?: unknown } } }).athenaDesktop?.clientConfig
    ?.snapshot

  // Same reading as the managed client: a snapshot is the Athena build's unless it says `stock` (an older
  // snapshot carries no variant). No snapshot at all (no bridge, tests) is a stock build.
  return Boolean(snapshot && typeof snapshot === 'object' && (snapshot as { variant?: unknown }).variant !== 'stock')
}

/** Test seam: force the pass on or off; `null` reads the bridge again. */
export function setAthenaBrandForTests(active: boolean | null): void {
  override = active
}

/** `text` as the Athena build shows it. */
export function brandText(text: string, locale = 'en'): string {
  return athenaBrandActive() ? renameHermes(text, athenaStrings.product, locale) : text
}

type Message = (...args: unknown[]) => unknown

/** A function message whose output is renamed; its own arguments (user names, paths) are never touched. */
function brandMessage(message: Message, locale: string): Message {
  const branded = (...args: unknown[]): unknown => {
    const out = message(...args)

    return typeof out === 'string'
      ? renameHermes(
          out,
          athenaStrings.product,
          locale,
          args.filter((arg): arg is string => typeof arg === 'string')
        )
      : out
  }

  Object.defineProperty(branded, 'length', { value: message.length })

  return branded
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object') {
    return false
  }

  const proto = Object.getPrototypeOf(value)

  return proto === Object.prototype || proto === null
}

function mapTree(value: unknown, key: string, locale: string): unknown {
  if (key && KEEP_KEYS[key]) {
    return value
  }

  if (typeof value === 'string') {
    return renameHermes(value, athenaStrings.product, locale)
  }

  if (typeof value === 'function') {
    return brandMessage(value as Message, locale)
  }

  if (Array.isArray(value)) {
    return value.map((item, index) => mapTree(item, key ? `${key}.${index}` : String(index), locale))
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([child, next]) => [child, mapTree(next, key ? `${key}.${child}` : child, locale)])
    )
  }

  return value
}

/** The hint in a new chat's message box while the look is on: always the same one. */
export const NEW_CHAT_HINT = 'Ask a question or describe a task'

/** The hint once the chat has messages. */
export const REPLY_HINT = `Reply to ${athenaStrings.product}`

/** What the wireframes say in place of Hermes's words: one hint in place of a list. */
const LOOK_TEXT: Readonly<Record<string, readonly string[] | string>> = {
  'assistant.approval.reject': 'Don’t run',
  'composer.followUpPlaceholders': [REPLY_HINT],
  'composer.newSessionPlaceholders': [NEW_CHAT_HINT]
}

/** English only. Getters, because the catalog is kept and row F37 can change while the app runs. */
function withLookText(catalog: unknown): void {
  for (const [path, text] of Object.entries(LOOK_TEXT)) {
    const keys = path.split('.')
    const key = keys.pop()!
    const parent = keys.reduce<unknown>((tree, name) => (isPlainObject(tree) ? tree[name] : undefined), catalog)

    if (isPlainObject(parent) && key in parent) {
      const own = parent[key]

      Object.defineProperty(parent, key, { enumerable: true, get: () => ($athenaLook.get() ? text : own) })
    }
  }
}

/** A message tree (an app catalog or a plugin bundle) as the Athena build shows it; the input itself is untouched. */
export function brandCatalog<T>(catalog: T, locale: string): T {
  if (!athenaBrandActive()) {
    return catalog
  }

  const branded = mapTree(catalog, '', locale)

  if (locale === 'en') {
    withLookText(branded)
  }

  return branded as T
}
