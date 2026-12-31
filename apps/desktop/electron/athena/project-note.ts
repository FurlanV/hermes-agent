// Athena's Project section (F39 slice 05): main's own note of each project's level and of each chat's project. What
// project-rules.json and hermes's two databases say can be changed by a program that runs as the user, the agent's too;
// with the note main can tell.
//
// - **The file** is `$HERMES_HOME/athena/project-note.json`, readable by the user only, written whole and renamed into
//   place:
//
//     { "v": 1, "projects": { id: { "level", "name", "paused"?, "small"? } }, "chats": { "<hermes's id>": project id }, "sig": 64 hex }
//
//   Only main writes it: when the user sets a level or pauses a project, and when a chat is first seen in a project or its move is accepted
//   (project-rules.ts). hermes_cli/athena_project_level.py reads it, and does not check the signature.
// - **The signature** is an HMAC-SHA256 with a key only this app can read: it is kept as the HPC's password is
//   (`HpcSecretStore`, hpc-credential.ts), in `project-note-key.bin`, sealed by the system's secret store. The key is
//   made at the first write. A system with no such store (a Linux without a secret service) has a note with no signature.
// - **`bad`**: the note is not main's own: its signature is another one, or it is gone or unreadable while there is a key;
//   and where there is a secret store, a note with no signature, and levels in project-rules.json with no note at all.
//   Nothing in it counts, and every project counts as one at the lowest level until the user sets one.
// - **A key that cannot be opened** (another version of the app wrote it, the user said no to the Keychain) stays where
//   it is: the note is `bad` in this run, and the next start tries again. When the user sets a level, a new key is made
//   and the old one is set aside. While the store is locked nothing is written, and no level can be set.
// - Main reads it once, when it is first asked, and goes by what it holds from then on.
// - **What it cannot tell**: that somebody took the note, the key and the rules away together, or put back an older note
//   with the rules of then. Both make a project "Prepares, then asks" again, or what it was before, and nothing is said.
//   Where there is no secret store, any change of the note. The Guard keeps the agent's tools out of these files.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { type HpcCredentialCipher, type HpcCredentialFormat, HpcSecretStore } from './hpc-credential'
import { PROJECT_LEVELS, type ProjectLevel } from './project-rule-types'

/** In `$HERMES_HOME/athena`. */
export const PROJECT_NOTE_FILE = 'project-note.json'
export const PROJECT_NOTE_KEY_FILE = 'project-note-key.bin'

const VERSION = 1

/** The most chats kept: the newest. */
const MAX_CHATS = 5000

const KEY = /^[0-9a-f]{64}$/

const KEY_FORMAT: HpcCredentialFormat<string> = Object.freeze({
  decode: ({ key }: Record<string, unknown>) =>
    typeof key === 'string' && KEY.test(key) ? { secret: key } : { unusable: 'not a key' },
  encode: (key: string) => ({ key }),
  file: PROJECT_NOTE_KEY_FILE,
  keeps: true,
  label: 'projects',
  magic: 'APRJNOTE',
  noun: 'key of the note'
})

export interface NotedProject {
  level: ProjectLevel
  name: string
  /** The user paused it (F39 slice 11). */
  paused?: true
  /** The user chose "Runs small jobs" for it once, whatever its level is now (F39 slice 17). */
  small?: true
}

interface Noted {
  /** It is there, and is not main's own. */
  bad: boolean
  chats: ReadonlyMap<string, string>
  projects: ReadonlyMap<string, NotedProject>
}

const NOTHING: Noted = Object.freeze({ bad: false, chats: new Map(), projects: new Map() })
const BAD: Noted = Object.freeze({ ...NOTHING, bad: true })

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** What is signed: the same text for the same note, whatever the order of its file. */
const signed = ({ chats, projects }: Noted): string =>
  JSON.stringify([
    VERSION,
    [...projects].map(([id, { level, name, paused, small }]) => [id, level, name, ...(paused ? ['paused'] : []), ...(small ? ['small'] : [])]).sort(([a], [b]) => (a! < b! ? -1 : 1)),
    [...chats].sort(([a], [b]) => (a < b ? -1 : 1))
  ])

const signatureOf = (note: Noted, key: string): Buffer =>
  createHmac('sha256', Buffer.from(key, 'hex')).update(signed(note)).digest()

/** The note in a file's text; null when it is none. */
function read(text: string): null | { note: Noted; sig: null | string } {
  let data: unknown

  try {
    data = JSON.parse(text)
  } catch {
    return null
  }

  if (!isRecord(data) || data.v !== VERSION || !isRecord(data.projects) || !isRecord(data.chats)) {
    return null
  }

  const projects = Object.entries(data.projects).flatMap(([id, given]): [string, NotedProject][] => {
    const level = isRecord(given) ? PROJECT_LEVELS.find(known => known === given.level) : undefined

    return isRecord(given) && level && typeof given.name === 'string'
      ? [[
          id,
          {
            level,
            name: given.name,
            ...(given.paused === true ? { paused: true as const } : {}),
            ...(given.small === true ? { small: true as const } : {})
          }
        ]]
      : []
  })

  const chats = Object.entries(data.chats).filter((entry): entry is [string, string] => typeof entry[1] === 'string')

  return {
    note: { bad: false, chats: new Map(chats), projects: new Map(projects) },
    sig: typeof data.sig === 'string' ? data.sig : null
  }
}

/** The secret stores the notes' keys are sealed by, by the Profile's folder. */
const ciphers = new Map<string, HpcCredentialCipher>()

/** What each note said when it was first asked, and what main wrote since. */
const held = new Map<string, Noted>()

/** What seals the key of a Profile's note, from now on. */
export function sealProjectNote(athenaDir: string, cipher: HpcCredentialCipher | undefined): void {
  if (cipher) {
    ciphers.set(athenaDir, cipher)
  }
}

/** The next question reads the note again, as after a start of the app (tests). */
export const forgetProjectNote = (athenaDir: string): void => {
  held.delete(athenaDir)
}

export class ProjectNote {
  constructor(
    private readonly athenaDir: string,
    private readonly log: (line: string) => void = () => {},
    /** Whether project-rules.json has a level of any project. */
    private readonly hasLevels: () => boolean = () => false
  ) {}

  /** What the note says. While its key cannot be read, before the app is ready or with a locked keyring, it is `bad`. */
  get(): Noted {
    const now = this.now()

    return now === 'later' ? BAD : now
  }

  /** Whether something can be written down now: not while its key cannot be read or made. */
  ready(): boolean {
    return this.now() !== 'later' && this.store()?.usable() !== 'later'
  }

  /**
   * The signature of another text of main's, with the same key (F39 slice 17, project-small-record.ts); null while there is
   * no key or it cannot be read. It makes none: a key is made with the note.
   */
  sign(text: string): null | string {
    const opened = this.hasKey() ? this.store()?.openSaved() : null

    return opened && 'secret' in opened
      ? createHmac('sha256', Buffer.from(opened.secret, 'hex')).update(text).digest('hex')
      : null
  }

  /**
   * Write down what changed. `gone`: projects that are no more, with what is known of their chats. Answers whether main
   * goes by it now: not while the key cannot be read, and also when the file could not be written, for this run. Never
   * throws.
   */
  keep(changed: {
    chats?: Readonly<Record<string, null | string>>
    gone?: readonly string[]
    projects?: Readonly<Record<string, NotedProject>>
  }): boolean {
    const before = this.now()

    if (before === 'later') {
      return false
    }

    const gone = new Set(changed.gone)
    const chats = new Map([...before.chats].filter(([, project]) => !gone.has(project)))

    for (const [chat, project] of Object.entries(changed.chats ?? {})) {
      // The newest last.
      chats.delete(chat)

      if (project !== null) {
        chats.set(chat, project)
      }
    }

    const note: Noted = {
      bad: false,
      chats: new Map([...chats].slice(-MAX_CHATS)),
      projects: new Map([...before.projects, ...Object.entries(changed.projects ?? {})].filter(([id]) => !gone.has(id)))
    }

    held.set(this.athenaDir, note)

    try {
      this.write(note)
    } catch (error) {
      this.log(`[athena] projects: the note was not written: ${error instanceof Error ? error.message : String(error)}`)
    }

    return true
  }

  private now(): 'later' | Noted {
    const known = held.get(this.athenaDir)

    if (known) {
      return known
    }

    const found = this.load()

    if (found !== 'later') {
      held.set(this.athenaDir, found)

      if (found.bad) {
        this.log('[athena] projects: the note is not the one Athena wrote; every project only suggests until its level is set')
      }
    }

    return found
  }

  private store(): HpcSecretStore<string> | null {
    const cipher = ciphers.get(this.athenaDir)

    return cipher
      ? new HpcSecretStore({ athenaDir: this.athenaDir, cipher, enabled: () => true, format: KEY_FORMAT, log: this.log })
      : null
  }

  private hasKey(): boolean {
    return existsSync(path.join(this.athenaDir, PROJECT_NOTE_KEY_FILE))
  }

  private load(): 'later' | Noted {
    const file = path.join(this.athenaDir, PROJECT_NOTE_FILE)
    const hasKey = this.hasKey()
    // Without a secret store there never was a signature; with one, main wrote none without it.
    const signs = hasKey || (this.store()?.usable() ?? 'never') !== 'never'

    if (!existsSync(file)) {
      return hasKey || (signs && this.hasLevels()) ? BAD : NOTHING
    }

    let found: ReturnType<typeof read>

    try {
      found = read(readFileSync(file, 'utf8'))
    } catch {
      found = null
    }

    if (!found || (found.sig === null) === signs || (found.sig !== null && !hasKey)) {
      return BAD
    }

    if (found.sig === null) {
      return found.note
    }

    const opened = this.store()?.openSaved()

    if (!opened) {
      return 'later'
    }

    if ('unusable' in opened) {
      return BAD
    }

    const sig = Buffer.from(found.sig, 'hex')
    const own = signatureOf(found.note, opened.secret)

    return sig.length === own.length && timingSafeEqual(sig, own) ? found.note : BAD
  }

  /** The key to sign with, made where there is none that opens; null where the system has no secret store. */
  private key(): null | string {
    const store = this.store()
    const file = path.join(this.athenaDir, PROJECT_NOTE_KEY_FILE)
    const old = `${file}.old`
    const has = this.hasKey()
    const opened = has ? store?.openSaved() : { unusable: 'none' }

    if (!opened) {
      throw new Error('its key cannot be read now')
    }

    if ('secret' in opened) {
      return opened.secret
    }

    if (!store || (!has && store.usable() === 'never')) {
      return null
    }

    const made = randomBytes(32).toString('hex')

    if (has) {
      renameSync(file, old)
    }

    if (store.saveSecret(made)) {
      return made
    }

    if (has) {
      renameSync(old, file)
    }

    throw new Error('its key could not be made')
  }

  private write(note: Noted): void {
    const key = this.key()
    const file = path.join(this.athenaDir, PROJECT_NOTE_FILE)
    const tmp = `${file}.${process.pid}.tmp`

    const data = {
      chats: Object.fromEntries(note.chats),
      projects: Object.fromEntries(note.projects),
      ...(key === null ? {} : { sig: signatureOf(note, key).toString('hex') }),
      v: VERSION
    }

    mkdirSync(this.athenaDir, { recursive: true })
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })

    try {
      chmodSync(tmp, 0o600)
    } catch {
      // Windows has no mode bits; the file is in the user's own profile.
    }

    renameSync(tmp, file)
  }
}
