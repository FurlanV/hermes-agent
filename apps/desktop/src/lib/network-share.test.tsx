// A reply on Windows that names a network share: nothing drawn from it may reach the server, and a
// click still opens it. The bridge below refuses like the main process (electron/network-share.ts).

import { LOCAL_CONNECTION_ID } from '@hermes/shared'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { artifactImageSrc } from '@/app/artifacts/artifact-utils'
import { DirectiveContent } from '@/components/assistant-ui/directive-text'
import { InlinePreviewDirective } from '@/components/assistant-ui/inline-preview-directive'
import { MarkdownImage, MarkdownTextContent } from '@/components/assistant-ui/markdown-text'
import { GeneratedImage } from '@/components/chat/generated-image-result'
import { PreviewAttachment } from '@/components/chat/preview-attachment'
import { resolveMediaDisplaySrc } from '@/lib/media'
import { isNetworkShare } from '@/lib/network-share'
import type * as Platform from '@/lib/platform'
import { $previewTabs, closeRightRail } from '@/store/preview'
import { $connection, $currentCwd } from '@/store/session'
import { $toolDisclosureStates } from '@/store/tool-view'

const host = vi.hoisted(() => ({ windows: true }))

vi.mock('@/lib/platform', async importOriginal => ({
  ...(await importOriginal<typeof Platform>()),
  isWindowsPlatform: () => host.windows
}))

vi.mock('@assistant-ui/react', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuiState: (select: (state: unknown) => unknown) =>
    select({ message: { id: 'msg-1', status: { type: 'complete' } }, thread: { isRunning: false } })
}))

const { ToolFallback } = await import('@/components/assistant-ui/tool/fallback')

const DATA_URL = 'data:image/png;base64,YQ=='
const SHARES = ['\\\\server\\share\\a.png', '//server/share/a.png', 'file://server/share/a.png']
const LOCALS = ['C:\\work\\a.png', 'Z:\\project\\a.png', 'file:///C:/work/a.png', '\\\\wsl$\\Ubuntu\\a.png']

/** Paths the main process would have looked at. */
let contacted: string[]
let openExternal: ReturnType<typeof vi.fn>
const original = window.hermesDesktop

const admit = (path: string, mode?: string) => {
  if (mode !== 'opened' && isNetworkShare(path)) {
    throw new Error('network share')
  }

  contacted.push(path)
}

beforeEach(() => {
  contacted = []
  host.windows = true
  openExternal = vi.fn(async () => undefined)
  $connection.set({ mode: 'local' } as never)
  window.hermesDesktop = {
    // The local gateway is a program on this computer: what it reads counts.
    api: vi.fn(async ({ path }: { path: string }) => {
      if (path.startsWith('/api/fs/')) {
        contacted.push(new URL(path, 'http://gateway').searchParams.get('path') ?? '')
      }

      return { dataUrl: DATA_URL }
    }),
    normalizePreviewTarget: vi.fn(async (target: string, cwd?: string, mode?: string) => {
      const path = /^(?:[\\/]|[a-z]+:)/i.test(target) ? target : `${cwd}\\${target}`

      try {
        admit(path, mode)
      } catch {
        return null
      }

      return { kind: 'file', label: 'a', path, previewKind: 'image', source: target, url: path }
    }),
    openExternal,
    readFileDataUrl: vi.fn(async (path: string, mode?: string) => {
      admit(path, mode)

      return DATA_URL
    }),
    readFileText: vi.fn(async (path: string, mode?: string) => {
      admit(path, mode)

      return { path, text: '<p>card</p>' }
    })
  } as never
})

afterEach(() => {
  cleanup()
  closeRightRail()
  $connection.set(null)
  $currentCwd.set('')
  $toolDisclosureStates.set({})
  window.hermesDesktop = original
})

/** Every source the page would load by itself. */
const sources = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[src]'), node => node.getAttribute('src') ?? '')

function expectNothingReached(container: HTMLElement) {
  expect(contacted).toEqual([])
  expect(sources(container).filter(isNetworkShare)).toEqual([])
}

const toolRow = (path: string) => {
  const props = {
    args: { image_url: path, question: 'Inspect' },
    result: 'Image attached natively for the main model (12.3 KB).',
    toolCallId: 'call-vision',
    toolName: 'vision_analyze'
  } as unknown as ComponentProps<typeof ToolFallback>

  return <ToolFallback {...props} />
}

describe('a network share named in a chat is not contacted when it is drawn', () => {
  it.each(SHARES)('inline image %s, and a click opens it', async path => {
    const { container } = render(<MarkdownImage alt="plot" src={path} />)

    const open = await screen.findByText(/Couldn't load/)
    expectNothingReached(container)

    fireEvent.click(open.closest('button, a') ?? screen.getByRole('button'))
    expect(openExternal).toHaveBeenCalledWith(path.startsWith('file:') ? path : '\\\\server\\share\\a.png')
  })

  it('images in Markdown text, in every spelling', async () => {
    const images = ['//server/share/a.png', '\\/server/share/a.png', '\\\\\\\\server\\share\\a.png', 'file://server/a.png']
    const text = [...images.map(src => `![a](${src})`), '<img src="//server/share/a.png">', 'end'].join('\n\n')
    const { container } = render(<MarkdownTextContent isRunning={false} text={text} />)

    await screen.findByText('end')
    await waitFor(() => expect(container.querySelector('img, button, a')).toBeTruthy())
    await new Promise(resolve => setTimeout(resolve, 100))

    // The Markdown renderer itself turns `//server/share/a.png` into the local `/share/a.png`.
    expect(contacted.filter(isNetworkShare)).toEqual([])
    expect(sources(container).filter(isNetworkShare)).toEqual([])
  })

  it.each(SHARES)('image chip %s', async path => {
    const { container } = render(<DirectiveContent text={`look @image:\`${path}\``} />)

    await waitFor(() => expect(container.textContent).toContain('a.png'))
    expectNothingReached(container)
  })

  it.each(SHARES)('preview card %s, and a click opens it', async path => {
    const { container } = render(<PreviewAttachment target={path} />)

    await waitFor(() => expect(window.hermesDesktop.normalizePreviewTarget).toHaveBeenCalled())
    expectNothingReached(container)

    fireEvent.click(await screen.findByRole('button', { name: /preview/i }))
    await waitFor(() => expect($previewTabs.get()).toHaveLength(1))
    expect(contacted).toEqual([path])
  })

  it('a card for a folder on a share, which a click opens', async () => {
    const openDir = vi.fn(async () => ({ ok: true }))
    const folder = '\\\\server\\share\\results'

    window.hermesDesktop = {
      ...window.hermesDesktop,
      normalizePreviewTarget: vi.fn(async (target: string, _cwd?: string, mode?: string) =>
        mode === 'opened' ? { kind: 'file', label: 'results', path: target, previewKind: 'directory' } : null
      ),
      openDir
    } as never
    render(<PreviewAttachment target={folder} />)

    fireEvent.click(await screen.findByRole('button', { name: /preview/i }))
    await waitFor(() => expect(openDir).toHaveBeenCalledWith(folder))
    expect($previewTabs.get()).toEqual([])
  })

  it.each(SHARES)('tool row %s', async path => {
    const { container } = render(toolRow(path))

    fireEvent.click(screen.getByRole('button', { expanded: false }))
    await screen.findByText(/Couldn't load/)
    expectNothingReached(container)
  })

  it.each(SHARES)('generated image %s', async path => {
    const { container } = render(<GeneratedImage result={{ image: path, success: true }} />)

    await waitFor(() => expect(container.textContent).toMatch(/a\.png/))
    expectNothingReached(container)
  })

  it.each(SHARES)('artifact thumbnail %s', async path => {
    await expect(artifactImageSrc(path)).rejects.toThrow()
    expect(contacted).toEqual([])
  })

  it('an HTML page in a chat folder that is on a share', async () => {
    $currentCwd.set('\\\\server\\home\\project')
    const { container } = render(<InlinePreviewDirective attrs={{ file: 'card.html' }} streaming={false} />)

    await waitFor(() => expect(window.hermesDesktop.readFileText).toHaveBeenCalled())
    await waitFor(() => expect(window.hermesDesktop.normalizePreviewTarget).toHaveBeenCalled())
    expect(container.querySelector('iframe')).toBeNull()
    expectNothingReached(container)
  })

  it('a chat of another profile on this computer, whose gateway would read it', async () => {
    for (const owner of [{ profile: 'work' }, { connectionId: LOCAL_CONNECTION_ID, profile: 'work' }]) {
      await expect(resolveMediaDisplaySrc(SHARES[0], owner)).rejects.toThrow()
    }

    expect(contacted).toEqual([])
  })
})

describe('what is not a share is drawn as before', () => {
  it.each(LOCALS)('%s', async path => {
    render(<MarkdownImage alt="plot" src={path} />)

    expect((await screen.findByRole('img')).getAttribute('src')).toBe(DATA_URL)
    expect(contacted).toHaveLength(1)
  })

  it('a share path of a remote gateway, which reads its own', async () => {
    $connection.set({ mode: 'remote' } as never)
    await expect(resolveMediaDisplaySrc(SHARES[0])).resolves.toBe(DATA_URL)
  })

  it('a path with two leading slashes on macOS and Linux', async () => {
    host.windows = false
    await expect(resolveMediaDisplaySrc('//tmp/a.png')).resolves.toBe(DATA_URL)
    expect(window.hermesDesktop.readFileDataUrl).toHaveBeenCalledWith('//tmp/a.png')
  })
})

describe('isNetworkShare', () => {
  it.each([
    ['/\\server/share/a.png', true],
    ['\\/server/share/a.png', true],
    ['\t//ser\nver/share/a.png', true],
    ['\\\\?\\UNC\\server\\share\\a.png', true],
    ['file:////server/share/a.png', true],
    ['file:\\\\server\\share\\a.png', true],
    ['file://%73erver/share/a.png', true],
    ['file:///%5C%5Cserver/share/a.png', true],
    ['https://server/a.png', false],
    ['plots//a.png', false],
    ['file://localhost/C:/a.png', false],
    ['file://wsl.localhost/Ubuntu/a.png', false],
    ['C:\\work\\a.png', false],
    ['/mnt/c/a.png', false]
  ])('%j: %s', (path, share) => {
    expect(isNetworkShare(path)).toBe(share)
  })
})
