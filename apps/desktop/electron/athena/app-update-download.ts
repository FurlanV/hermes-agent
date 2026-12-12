// Athena update while running (F27 slice 07): the payload download behind "Download update", and the folder it
// lands in.
//
// - The CLI downloads and checks it: `athena update fetch --payload --to DIR --json --progress` (athena
//   `client/athena_cli/src/athena_cli/update.py`). Its stdout is JSON lines: `{"progress": {"bytes", "total"}}`, then
//   one result, `{"ok": true, "path", "version", …}` or `{"ok": false, "error", "message"}`.
// - The folder is `<root>/desktop/update-cache/<version>/`: an upgrade does not replace `desktop/`, and the
//   launcher's update mode removes the whole cache after an install that worked. A partial file starts with `.`.

import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'

/** `<root>/desktop/update-cache`. */
export function updateCacheDir(root: string): string {
  return path.join(root, 'desktop', 'update-cache')
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

function isDir(file: string): boolean {
  try {
    return statSync(file).isDirectory()
  } catch {
    return false
  }
}

/** The payload a finished download left for `version`: the one regular file in its folder that is not partial. */
export function cachedPayload(cache: string, version: string): null | string {
  const dir = path.join(cache, version)
  const files = entries(dir).filter(name => !name.startsWith('.') && isFile(path.join(dir, name)))

  return files.length === 1 ? path.join(dir, files[0] as string) : null
}

/** Removes the partial files (`.…`) of every version's folder. */
export function removePartials(cache: string): void {
  for (const version of entries(cache)) {
    const dir = path.join(cache, version)

    if (!isDir(dir)) {
      continue
    }

    for (const name of entries(dir)) {
      if (name.startsWith('.')) {
        rmSync(path.join(dir, name), { force: true, recursive: true })
      }
    }
  }
}

/** Removes every version's folder but `keep`'s (all of them when `keep` is null), and anything else in the cache. */
export function pruneCache(cache: string, keep: null | string): void {
  for (const name of entries(cache)) {
    if (name !== keep) {
      rmSync(path.join(cache, name), { force: true, recursive: true })
    }
  }
}

export function makeVersionDir(cache: string, version: string): string {
  const dir = path.join(cache, version)

  mkdirSync(dir, { recursive: true })

  return dir
}

// ── The download ────────────────────────────────────────────────────────────

export interface DownloadDone {
  ok: true
  path: string
  version: null | string
}

export interface DownloadFailure {
  error: string
  message: string
  ok: false
}

export type DownloadResult = DownloadDone | DownloadFailure

export interface DownloadProgress {
  bytes: number
  total: null | number
}

export interface DownloadHandle {
  /** Ends the download. The result then says `cancelled`. */
  cancel: () => void
  done: Promise<DownloadResult>
}

export type StartDownload = (
  file: string,
  args: string[],
  env: Record<string, string | undefined>,
  onProgress: (progress: DownloadProgress) => void
) => DownloadHandle

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const count = (value: unknown): null | number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null

/** One line of the CLI's output: progress, the result, or nothing usable (null). */
export function parseDownloadLine(line: string): DownloadProgress | DownloadResult | null {
  let doc: unknown

  try {
    doc = JSON.parse(line)
  } catch {
    return null
  }

  if (!isRecord(doc)) {
    return null
  }

  if (isRecord(doc.progress)) {
    const bytes = count(doc.progress.bytes)

    return bytes === null ? null : { bytes, total: count(doc.progress.total) }
  }

  if (doc.ok === true && typeof doc.path === 'string' && doc.path) {
    return { ok: true, path: doc.path, version: typeof doc.version === 'string' ? doc.version : null }
  }

  if (doc.ok === false) {
    return {
      error: typeof doc.error === 'string' ? doc.error : 'failed',
      message: typeof doc.message === 'string' && doc.message ? doc.message : 'the download failed',
      ok: false
    }
  }

  return null
}

/** Runs the CLI's payload download, forwarding its progress lines; the result is its last result line. */
export const startDownload: StartDownload = (file, args, env, onProgress) => {
  let child: ChildProcess | null = null
  let cancelled = false

  const done = new Promise<DownloadResult>(resolve => {
    let result: DownloadResult | null = null
    let buffer = ''
    let stderr = ''

    try {
      child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      resolve({ error: 'spawn', message: String(error), ok: false })

      return
    }

    const take = (line: string) => {
      const parsed = parseDownloadLine(line.trim())

      if (!parsed) {
        return
      }

      if ('ok' in parsed) {
        result = parsed
      } else {
        onProgress(parsed)
      }
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      lines.forEach(take)
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000)
    })
    child.on('error', error => {
      resolve({ error: 'spawn', message: error.message, ok: false })
    })
    child.on('close', () => {
      take(buffer)

      if (cancelled) {
        resolve({ error: 'cancelled', message: 'the download was cancelled', ok: false })
      } else {
        const last = stderr.trim().split('\n').at(-1)?.trim()

        resolve(result ?? { error: 'failed', message: last || 'the download stopped', ok: false })
      }
    })
  })

  return {
    cancel: () => {
      cancelled = true
      child?.kill()
    },
    done
  }
}
