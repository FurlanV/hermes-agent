// The main process, with Windows path rules: what a reply names is refused before the disk is looked at.

import type * as Fs from 'node:fs'
import nodeFs from 'node:fs'
import os from 'node:os'
import type * as Path from 'node:path'
import type * as Url from 'node:url'

import type { Session } from 'electron'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const looked = vi.hoisted(() => [] as string[])

vi.mock('node:path', async importOriginal => {
  const { win32 } = (await importOriginal<{ default: typeof Path }>()).default

  return { ...win32, default: win32 }
})

vi.mock('node:url', async importOriginal => {
  const actual = await importOriginal<typeof Url>()

  return { ...actual, fileURLToPath: (url: string | URL) => actual.fileURLToPath(url, { windows: true }) }
})

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof Fs>()

  const realpathSync = (file: string) => {
    looked.push(file)

    return actual.realpathSync(file)
  }

  return { ...actual, realpathSync }
})

vi.mock('./fs-probes', () => ({
  directoryExists: (file: string) => {
    looked.push(file)

    return false
  },
  fileExists: (file: string) => {
    looked.push(file)

    return !file.includes('%') && !file.includes('missing')
  }
}))

const { hpcLocalFile } = await import('./athena/hpc-transfer')
const { resolvePreviewFilePath, resolveReadableFileForIpc } = await import('./hardening')
const { blockNetworkShareLoads, fileUrlNamesShare, isNetworkShare } = await import('./network-share')

const SHARE_SPELLINGS = [
  '\\\\server\\share\\a.png',
  '//server/share/a.png',
  '/\\server/share\\a.png',
  '\\/server\\share/a.png',
  '\\\\server@SSL@443\\DavWWWRoot\\a.png',
  '\\\\10.0.0.5\\c$\\a.png',
  'file://server/share/a.png',
  'file:\\\\server\\share\\a.png',
  'file://%73erver/share/a.png',
  'FILE://server/share/a%20b.png'
]

// Refused already, for a click too: `\\?\` and `\\.\` names, and what no file URL may hold.
const REFUSED_SPELLINGS = [
  '\\\\?\\UNC\\server\\share\\a.png',
  '//?/UNC/server/share/a.png',
  '\\\\.\\UNC\\server\\share\\a.png',
  'file:////server/share/a.png',
  'file:///%5C%5Cserver/share/a.png',
  'file:///%2F%2Fserver/share/a.png'
]

const fsImpl = () => {
  const look = async (file: string) => {
    looked.push(file)

    return { isDirectory: () => false, isFile: () => true, size: 3 }
  }

  return {
    constants: nodeFs.constants,
    promises: {
      access: look,
      realpath: async (file: string) => {
        looked.push(file)

        // A mapped drive really is a share; that must not matter.
        return file.replace(/^Z:/i, '\\\\server\\share')
      },
      stat: look
    }
  } as never
}

const read = (file: string, opened?: boolean) => resolveReadableFileForIpc(file, { fs: fsImpl(), opened })

const preview = (target: string, opened = false, baseDir = 'C:\\work') =>
  resolvePreviewFilePath(target, target, {
    baseDir,
    hermesHome: 'C:\\Users\\me\\.hermes',
    home: 'C:\\Users\\me',
    opened
  })

beforeEach(() => {
  looked.length = 0
})

describe('a path from a chat, on Windows', () => {
  test.each([...SHARE_SPELLINGS, ...REFUSED_SPELLINGS])('%s is not looked at', async spelling => {
    await expect(read(spelling)).rejects.toThrow()
    expect(() => preview(spelling)).toThrow()
    expect(looked).toEqual([])
  })

  test.each(SHARE_SPELLINGS)('%s is read when the user asks', async spelling => {
    expect((await read(spelling, true)).resolvedPath).toMatch(/^\\\\/)
    expect(preview(spelling, true)).toMatch(/^\\\\/)
  })

  test('a relative path in a folder on a share waits for the user', () => {
    expect(() => preview('plots/a.png', false, '\\\\server\\home\\project')).toThrow(/network share/)
    expect(looked).toEqual([])
    expect(preview('plots/a.png', true, '\\\\server\\home\\project')).toBe('\\\\server\\home\\project\\plots\\a.png')
  })

  test('an encoded path that decodes to a share is not looked at', () => {
    // Missing as written; the decoded retry must not leave this computer.
    for (const target of ['%5C%5Cserver%5Cshare%5Ca.png', '%2F%2Fserver/share/a.png', '/%5Cserver/share/a.png']) {
      expect(isNetworkShare(preview(target)), target).toBe(false)
    }

    expect(looked.filter(isNetworkShare)).toEqual([])
  })

  test('local paths, mapped drives and WSL files are read as before', async () => {
    for (const file of ['C:\\work\\a.png', 'C:/work/a.png', 'file:///C:/work/a.png', 'Z:\\project\\a.png', 'z:/a.png']) {
      await expect(read(file), file).resolves.toBeTruthy()
      expect(preview(file), file).toMatch(/^[CZ]:\\/i)
    }

    for (const file of ['\\\\wsl$\\Ubuntu\\home\\me\\a.png', '//wsl.localhost/Ubuntu/home/me/a.png']) {
      await expect(read(file), file).resolves.toBeTruthy()
      expect(preview(file), file).toMatch(/^\\\\wsl/)
    }

    expect(preview('plots/a%20b.png')).toBe('C:\\work\\plots\\a b.png')
  })

  test('a server whose name starts like a WSL one is a share', () => {
    expect(isNetworkShare('\\\\wsl.localhost.example.org\\a')).toBe(true)
    expect(isNetworkShare('\\\\wsl$x\\a')).toBe(true)
  })
})

describe('what the page loads itself', () => {
  test.each([
    ['file://server/share/a.png', true],
    ['file:////server/share/a.png', true],
    ['file:///\\server\\share\\a.png', true],
    ['file:///%5C%5Cserver/share/a.png', true],
    [new URL('//server/share/a.png', 'file:///C:/Athena/index.html').href, true],
    [new URL('\\/server/share/a.png', 'file:///C:/Athena/index.html').href, true],
    ['file:///C:/Athena/assets/index.js', false],
    ['file://localhost/C:/Athena/a.png', false],
    ['file://wsl.localhost/Ubuntu/a.png', false]
  ])('%s: blocked %s', (url, blocked) => {
    expect(fileUrlNamesShare(url)).toBe(blocked)
  })

  test('the session cancels a share, and still loads an app that is installed on one', () => {
    const onBeforeRequest = vi.fn()

    blockNetworkShareLoads({ webRequest: { onBeforeRequest } } as unknown as Session, 'file://apps/Athena/index.html')

    const [filter, listener] = onBeforeRequest.mock.calls[0]

    const cancelled = (url: string) => {
      const callback = vi.fn()
      listener({ url }, callback)

      return callback.mock.calls[0][0].cancel
    }

    expect(filter).toEqual({ urls: ['file://*/*'] })
    expect(cancelled('file://server/share/a.png')).toBe(true)
    expect(cancelled('file://apps/Athena/assets/index.js')).toBe(false)
  })
})

describe('the local side of a cluster transfer, on Windows', () => {
  const rules = { homeDir: '/nowhere/me', platform: 'win32' as const, protectedFolders: [] }

  test('a share the agent names is refused without looking at it', () => {
    const folder = nodeFs.mkdtempSync(`${os.tmpdir()}/share-transfer-`)

    try {
      for (const direction of ['upload', 'download'] as const) {
        for (const file of ['\\\\server\\share\\a.txt', '//server/share/a.txt']) {
          expect(hpcLocalFile(folder, file, direction, rules)).toEqual({ code: 'outside_local_folder' })
        }
      }

      expect(looked).toContain(folder)
      expect(looked.filter(isNetworkShare)).toEqual([])
    } finally {
      nodeFs.rmSync(folder, { recursive: true })
    }
  })
})
