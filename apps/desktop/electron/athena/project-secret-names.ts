// Athena's Project section (F39 slice 13): the names of files that likely hold a password or a key, which main copies
// nowhere. The list is athena's (`SECRET_NAMES`), one for the whole section, and these few lines are its
// `never_read` (client/athena_projects/src/athena_projects/secret_names.py) in TypeScript. Both sides test themselves on
// the examples in the list, so the two cannot come apart.

import { SECRET_NAMES } from './secret-names-data'

const FOLDERS = new Set(SECRET_NAMES.folders)
const ENDINGS = new Set(SECRET_NAMES.endings)
const NAMES = new Set(SECRET_NAMES.names)
const SHOWN_ENV = new Set(SECRET_NAMES.shown_env)
const FOLDER_WORDS = new RegExp(SECRET_NAMES.folder_words, 's')
const WORDS = new RegExp(SECRET_NAMES.words, 's')
const LAST_WORDS = new RegExp(SECRET_NAMES.last_words, 's')
const KEY_PAIRS = new RegExp(`^(?:${SECRET_NAMES.key_pairs})$`, 's')

/** Accents and what shows as nothing: controls, formats, fillers and the marks that choose how a letter looks. */
const NOT_SEEN = /[\p{Cc}\p{Cf}\p{Mn}\u115f\u1160\u3164\uffa0]/gu

/** As a name reads: small letters, the words of `apiKey` apart. */
const plain = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(NOT_SEEN, '')
    .replace(/(?<=[a-z])(?=[A-Z])/g, '_')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ß/g, 'ss')

/** Whether a file with this path or name likely holds a password or a key. */
export function looksSecret(file: string): boolean {
  const folders = plain(file.replace(/\\/g, '/'))
    .split('/')
    .map(part => part.trim())

  const name = folders.pop()!

  if (FOLDERS.has(name) || folders.some(folder => FOLDERS.has(folder) || FOLDER_WORDS.test(folder))) {
    return true
  }

  // The half of a key that is given away.
  if (name.endsWith('.pub')) {
    return false
  }

  if (name.startsWith('.env')) {
    return !SHOWN_ENV.has(name.slice('.env'.length).replace(/^\./, ''))
  }

  const [stem, ...endings] = name.replace(/^\.+/, '').split('.')

  return (
    NAMES.has(name) ||
    endings.some(ending => ENDINGS.has(ending)) ||
    WORDS.test(name) ||
    LAST_WORDS.test(stem!) ||
    KEY_PAIRS.test(name)
  )
}
