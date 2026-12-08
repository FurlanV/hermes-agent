/**
 * F14: which "Hermes" a user may still read in the Athena build, and which one names the product.
 *
 * The rule (F14 decision 3, and the owner's decisions of 2026-12-07): "Athena" for the product and the agent,
 * "SickKids" only for the maker or publisher. "Hermes" stays in the engine's version label ("Hermes Agent v1.2"),
 * in the credit to the upstream project, in licence text, in a literal command, and inside a path, a URL or an
 * identifier. Every name the owner had left pending (Hermes Cloud, Hermes profile, Hermes catalog, Hermes HUD,
 * Classic Hermes, Hermes skin) is now renamed like any other mention.
 *
 * The same table drives the engine's pass (`hermes_cli/athena_brand.py`). Its one source is
 * `hermes_cli/data/athena_brand_rules.json`; `hermes-names.test.ts` fails when the lists here differ from it, and
 * runs that file's examples through `renameHermes`. Change both together.
 *
 * The inventory (`src/athena/scripts/hermes-inventory.ts`) classifies every mention with these lists. Pure data and pure
 * functions only: the main process, the renderer and the build scripts all read this file.
 */

export interface NamingPattern {
  /** A regular expression source that means the same in JavaScript and in Python. */
  pattern: string
  why: string
}

/** Mentions kept as written: they name the engine, a Nous model, a spoken phrase or an identifier. */
export const KEEP_PATTERNS: readonly NamingPattern[] = [
  { pattern: 'Hermes Agent v?[0-9]', why: "the engine's version label" },
  { pattern: 'Hermes Agent version', why: "the engine's version label" },
  { pattern: '(?:fork of|built on|based on|powered by) Hermes Agent', why: 'the credit to the upstream project' },
  { pattern: 'Hermes Agent \\(https?://', why: 'the credit to the upstream project, with its link' },
  { pattern: 'Hey Hermes', why: 'the wake phrase a user says aloud' },
  { pattern: 'Nous Hermes', why: 'a Nous model family' },
  { pattern: 'Hermes[- ][0-9]', why: 'a Nous model name (Hermes 4, Hermes-3-Llama)' },
  { pattern: 'X-Hermes-[A-Za-z-]+', why: 'a protocol header' },
  { pattern: 'Hermes-(?:Agent|Desktop)\\b', why: 'a user-agent or package identifier' },
  { pattern: 'Hermes(?:[/\\\\@=_]|\\.[A-Za-z])', why: 'part of a path, address or identifier' },
  { pattern: '[/\\\\@=_.]Hermes', why: 'part of a path, address or identifier' }
]

/** Stretches of text never rewritten: what the model or the user types, and where a file or a page is. */
export const PROTECT_PATTERNS: readonly NamingPattern[] = [
  { pattern: '```[\\s\\S]*?(?:```|$)', why: 'a fenced code block: what the model or the user types' },
  { pattern: '~~~[\\s\\S]*?(?:~~~|$)', why: 'a fenced code block' },
  { pattern: '`[^`\\n]*`', why: 'inline code: a command, a path, a key' },
  { pattern: '[A-Za-z][A-Za-z0-9+.-]*://[A-Za-z0-9._~%+@$=&?#:;,!*{}\\\\/-]+', why: 'a URL' },
  { pattern: '(?:~|\\$[A-Za-z_]+|%[A-Za-z_]+%|[A-Za-z]:)?[/\\\\][A-Za-z0-9._~%+@${}\\\\/-]*', why: 'a file path' }
]

/** Whole sentences replaced before the rename: the agent's identity (owner, 2026-12-07). */
export const REPLACEMENTS: ReadonlyArray<{ from: string; to: string; why: string }> = [
  {
    from: 'You are Hermes Agent, built by Nous Research.',
    to: 'You are Athena, an AI assistant for researchers at SickKids.',
    why: "the agent's identity (owner, 2026-12-07)"
  },
  {
    from: 'You are Hermes Agent, an intelligent AI assistant created by Nous Research.',
    to: 'You are Athena, an AI assistant for researchers at SickKids.',
    why: 'the identity sentence of older default SOUL.md files'
  },
  {
    from: 'You are Hermes, a helpful AI assistant.',
    to: 'You are Athena, an AI assistant for researchers at SickKids.',
    why: 'the identity sentence of the SOUL.md that doctor --fix writes'
  }
]

/**
 * Names the rule does not settle; left as written until the owner decides, and listed as `flag`. Empty since
 * 2026-12-07: the owner decided every pending name becomes Athena. A phrase also matches its plural or longer
 * forms ("Hermes profiles").
 */
export const PENDING_PHRASES: readonly string[] = []

/** Translation keys whose "Hermes" stays as written, with why. */
export const KEEP_KEYS: Readonly<Record<string, string>> = {
  'sharedMetrics.collectedMachine': '"Hermes version" is the engine version that the metrics collect',
  'butterbar.legal.before': "Nous Research's own terms name its product; the notice is theirs to word",
  'settings.billing.errors.cliBillingDisabled.message':
    '"Hermes Agent page" is the real name of a page in the Nous portal'
}

/** One mention of the bare word in `text`. */
const NAME = /\bHermes\b/g

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A pattern that matches nothing, for an empty list. */
const NOTHING = /(?!)/g

const phrasePattern = (phrases: readonly string[]): RegExp =>
  phrases.length === 0
    ? NOTHING
    : new RegExp(
        [...phrases]
          .sort((a, b) => b.length - a.length)
          .map(escape)
          .join('|'),
        'g'
      )

const sourcesPattern = (patterns: readonly NamingPattern[]): RegExp =>
  patterns.length === 0 ? NOTHING : new RegExp(patterns.map(item => `(?:${item.pattern})`).join('|'), 'g')

const KEEP_PATTERN = sourcesPattern(KEEP_PATTERNS)
const PROTECT_PATTERN = sourcesPattern(PROTECT_PATTERNS)
const PENDING_PATTERN = phrasePattern(PENDING_PHRASES)

/** Character ranges of `text` that `pattern` matches. */
function spans(text: string, pattern: RegExp): Array<[number, number]> {
  return [...text.matchAll(new RegExp(pattern.source, 'g'))]
    .filter(match => match[0].length > 0)
    .map(match => [match.index, match.index + match[0].length])
}

const inside = (index: number, ranges: Array<[number, number]>): boolean =>
  ranges.some(([start, end]) => index >= start && index < end)

export type MentionAction = 'flag' | 'keep' | 'replace'

/**
 * What to do with the mentions of "Hermes" in one piece of text: `flag` when any is a pending name, `keep` when
 * every one is a kept mention, otherwise `replace`. `null` when the text does not mention the name.
 *
 * `prose` says the text is what a reader sees, so a mention inside code, a URL or a path (`PROTECT_PATTERNS`) is
 * kept too. Leave it off for a line of source code, where a backtick opens a template string, not inline code.
 */
export function classifyMentions(text: string, prose = false): MentionAction | null {
  const mentions = [...text.matchAll(NAME)].map(match => match.index)

  if (mentions.length === 0) {
    return null
  }

  const pending = spans(text, PENDING_PATTERN)

  if (mentions.some(index => inside(index, pending))) {
    return 'flag'
  }

  const kept = [...spans(text, KEEP_PATTERN), ...(prose ? spans(text, PROTECT_PATTERN) : [])]

  return mentions.every(index => inside(index, kept)) ? 'keep' : 'replace'
}

/** A function message's output for placeholder arguments (‹1›, ‹2›, …); `''` when it throws or is not text. */
export function sampleMessage(message: (...args: unknown[]) => unknown): string {
  const args = Array.from({ length: Math.max(message.length, 1) }, (_, index) => `‹${index + 1}›`)

  try {
    const out = message(...args)

    return typeof out === 'string' ? out : ''
  } catch {
    return ''
  }
}

/** "Hermes" with what the rename needs around it: a short preceding word, " Desktop" or " Agent", a possessive. */
const RENAME = /(\b\p{L}{1,3} )?\bHermes\b( Desktop\b| Agent\b)?(['’]s?(?=\s\p{L}))?/gu

const startsWithVowel = (word: string): boolean => /^[aeiou]/i.test(word)

/** French elisions before a vowel: "de Hermes" → "d’Athena". */
const FRENCH_ELISION: Readonly<Record<string, string>> = {
  de: 'd’',
  De: 'D’',
  la: 'l’',
  La: 'L’',
  le: 'l’',
  Le: 'L’',
  que: 'qu’',
  Que: 'Qu’'
}

/**
 * `text` with every bare "Hermes" that names the product or the agent renamed to `product` (F14 decision 3).
 *
 * Left as written: kept mentions (`KEEP_PATTERNS`: the engine's version label, the upstream credit, model names,
 * identifiers), protected stretches (`PROTECT_PATTERNS`: code, URLs, paths), pending names, and every occurrence
 * of a `protect` string (the arguments a message was built from, such as a user's own names). The sentences in
 * `REPLACEMENTS` are swapped whole first. "Hermes Desktop" and "Hermes Agent" become the product name alone.
 * English fixes the article ("a Hermes" → "an Athena") and the possessive ("Hermes' files" → "Athena's files");
 * German writes "Athenas"; French elides ("de" → "d’"). Other grammar is left to the mechanical swap (F14
 * decision 4).
 */
export function renameHermes(input: string, product: string, locale = 'en', protect: readonly string[] = []): string {
  if (!input.includes('Hermes')) {
    return input
  }

  const text = REPLACEMENTS.reduce((out, { from, to }) => out.split(from).join(to), input)

  const kept = [
    ...spans(text, KEEP_PATTERN),
    ...spans(text, PROTECT_PATTERN),
    ...spans(text, PENDING_PATTERN),
    ...protect.filter(value => value.includes('Hermes')).flatMap(value => spans(text, new RegExp(escape(value), 'g')))
  ]

  const language = locale.split('-')[0]

  return text.replace(
    RENAME,
    (match: string, before: string | undefined, _desktop, possessive: string | undefined, offset: number) => {
      const at = offset + (before?.length ?? 0)

      if (inside(at, kept)) {
        return match
      }

      let lead = before ?? ''
      let name = product

      if (language === 'en' && /^(a|A) $/.test(lead) && startsWithVowel(product)) {
        lead = `${lead[0]}n `
      } else if (language === 'fr' && before && FRENCH_ELISION[before.trim()] && startsWithVowel(product)) {
        lead = FRENCH_ELISION[before.trim()]!
      }

      if (possessive) {
        name =
          language === 'en'
            ? `${product}${possessive[0]}s`
            : language === 'de'
              ? `${product}s`
              : `${product}${possessive}`
      }

      return `${lead}${name}`
    }
  )
}
