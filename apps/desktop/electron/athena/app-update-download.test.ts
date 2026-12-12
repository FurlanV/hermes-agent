// F27 slice 07: the CLI's payload download as main runs it (a child process whose stdout is JSON lines), and the
// update cache's rules. The CLI is a stand-in: a short Node script that prints what the real one prints.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import {
  cachedPayload,
  type DownloadProgress,
  parseDownloadLine,
  pruneCache,
  removePartials,
  startDownload,
  updateCacheDir
} from './app-update-download'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true })
  }
})

function scratch(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'athena-f27-dl-'))

  roots.push(root)

  return root
}

/** Runs `node -e <script>` as the CLI. */
function run(script: string) {
  const progress: DownloadProgress[] = []
  const handle = startDownload(process.execPath, ['-e', script], { PATH: process.env.PATH }, step => progress.push(step))

  return { handle, progress }
}

describe('the CLI download as main runs it', () => {
  test('forwards each progress line and answers the result line', async () => {
    const { handle, progress } = run(`
      const out = line => process.stdout.write(JSON.stringify(line) + '\\n')
      out({ progress: { bytes: 0, total: 300 } })
      out({ progress: { bytes: 150, total: 300 } })
      out({ progress: { bytes: 300, total: 300 } })
      out({ ok: true, kind: 'payload', path: '/root/desktop/update-cache/v/p.tar.gz', version: 'v', sha256: 'x', size: 300 })
    `)

    expect(await handle.done).toEqual({ ok: true, path: '/root/desktop/update-cache/v/p.tar.gz', version: 'v' })
    expect(progress).toEqual([
      { bytes: 0, total: 300 },
      { bytes: 150, total: 300 },
      { bytes: 300, total: 300 }
    ])
  })

  test('a failure line is the answer', async () => {
    const { handle } = run(`
      process.stdout.write(JSON.stringify({ ok: false, error: 'no_payload', message: 'release v has no macos payload' }) + '\\n')
      process.exit(1)
    `)

    expect(await handle.done).toEqual({ error: 'no_payload', message: 'release v has no macos payload', ok: false })
  })

  test('a CLI that ends with no result line fails with the last line it wrote to stderr', async () => {
    const { handle } = run(`process.stderr.write('Traceback\\nRuntimeError: boom\\n'); process.exit(1)`)

    expect(await handle.done).toEqual({ error: 'failed', message: 'RuntimeError: boom', ok: false })
  })

  test('cancel ends the process and answers cancelled', async () => {
    const { handle, progress } = run(`
      process.stdout.write(JSON.stringify({ progress: { bytes: 1, total: 10 } }) + '\\n')
      setInterval(() => {}, 1000)
    `)

    await new Promise<void>(resolve => {
      const wait = setInterval(() => {
        if (progress.length > 0) {
          clearInterval(wait)
          resolve()
        }
      }, 10)
    })
    handle.cancel()

    expect(await handle.done).toEqual({ error: 'cancelled', message: 'the download was cancelled', ok: false })
  })

  test('a CLI that cannot be started fails', async () => {
    const handle = startDownload(path.join(scratch(), 'no-such-athena'), [], {}, () => undefined)

    expect((await handle.done).ok).toBe(false)
  })

  test('parseDownloadLine ignores what is not a progress or result line', () => {
    expect(parseDownloadLine('warning: slow')).toBeNull()
    expect(parseDownloadLine('{"progress": {"bytes": -1}}')).toBeNull()
    expect(parseDownloadLine('{"progress": {"bytes": 5}}')).toEqual({ bytes: 5, total: null })
    expect(parseDownloadLine('{"something": 1}')).toBeNull()
  })
})

describe('the update cache', () => {
  test('is <root>/desktop/update-cache', () => {
    expect(updateCacheDir('/r')).toBe(path.join('/r', 'desktop', 'update-cache'))
  })

  test('a version holds a payload only when its folder has exactly one file that is not partial', () => {
    const cache = scratch()
    const dir = path.join(cache, 'v1')

    mkdirSync(dir)
    expect(cachedPayload(cache, 'v1')).toBeNull()

    writeFileSync(path.join(dir, '.p.tar.gz.part'), 'half')
    expect(cachedPayload(cache, 'v1')).toBeNull()

    writeFileSync(path.join(dir, 'p.tar.gz'), 'x')
    expect(cachedPayload(cache, 'v1')).toBe(path.join(dir, 'p.tar.gz'))

    writeFileSync(path.join(dir, 'q.tar.gz'), 'y')
    expect(cachedPayload(cache, 'v1')).toBeNull()
    expect(cachedPayload(cache, 'v2')).toBeNull()
  })

  test('removePartials leaves finished payloads; pruneCache keeps one version or none', () => {
    const cache = scratch()

    for (const version of ['v1', 'v2']) {
      mkdirSync(path.join(cache, version))
      writeFileSync(path.join(cache, version, 'p.tar.gz'), 'x')
      writeFileSync(path.join(cache, version, '.p.tar.gz.part'), 'half')
    }

    removePartials(cache)
    expect(existsSync(path.join(cache, 'v1', '.p.tar.gz.part'))).toBe(false)
    expect(existsSync(path.join(cache, 'v1', 'p.tar.gz'))).toBe(true)

    pruneCache(cache, 'v2')
    expect(existsSync(path.join(cache, 'v1'))).toBe(false)
    expect(existsSync(path.join(cache, 'v2', 'p.tar.gz'))).toBe(true)

    pruneCache(cache, null)
    expect(existsSync(path.join(cache, 'v2'))).toBe(false)
  })

  test('a missing cache is not an error', () => {
    const cache = path.join(scratch(), 'nope')

    expect(() => removePartials(cache)).not.toThrow()
    expect(() => pruneCache(cache, null)).not.toThrow()
    expect(cachedPayload(cache, 'v')).toBeNull()
  })
})
