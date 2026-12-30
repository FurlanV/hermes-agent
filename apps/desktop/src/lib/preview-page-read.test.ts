import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runPreviewTour } from '@/app/chat/right-rail/preview-tour'

import { actInPage } from './preview-act/act-in-page'
import { pageReadSource } from './preview-page-read'

vi.mock('@/app/chat/right-rail/preview-script-runner', () => ({
  activePreviewScriptRunner: () => async (code: string) => run(code)
}))

const PASSWORD = 'Made-Up!Secret 123'

// The guest runs these as source, so the tests do too.
const run = (code: string): unknown => new Function('return (' + code + ')')()
const read = () => run(pageReadSource()) as { text: string; title: string; url: string }

beforeEach(() => {
  document.title = ''
  window.history.replaceState(null, '', '/login')
  // jsdom lays nothing out: no innerText, and every rect is empty.
  Object.defineProperty(HTMLElement.prototype, 'innerText', {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent
    }
  })
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 50, 20)
})

function page(html: string, value = PASSWORD): void {
  document.body.innerHTML = html

  for (const box of document.querySelectorAll('input')) {
    box.value = value
  }
}

describe('a password the page repeats', () => {
  it('is blanked in the text, the title and the address', () => {
    page(`<input type="password"><p>You typed ${PASSWORD}.</p><p>MADE-UP!SECRET  123</p>`)
    document.title = `Hello ${PASSWORD}`
    window.history.replaceState(null, '', '/login?q=Made-Up%21Secret+123&next=home')

    const got = read()

    expect(got.text).toBe('You typed [redacted].[redacted]')
    expect(got.title).toBe('Hello [redacted]')
    expect(got.url).toMatch(/\/login\?q=\[redacted\]&next=home$/)
  })

  it('is blanked after the box was switched to plain text', () => {
    page(`<input type="password"><p>${PASSWORD}</p>`)
    read()
    document.querySelector('input')!.setAttribute('type', 'text')
    expect(read().text).toBe('[redacted]')

    // Switched before the first read: its name still says what it is.
    page(`<input name="password"><p>${PASSWORD}</p>`)
    expect(read().text).toBe('[redacted]')
  })

  it('leaves text alone for ordinary fields and for a password barely begun', () => {
    page('<input name="keyword"><p>shoes</p>', 'shoes')
    expect(read().text).toBe('shoes')

    page('<input type="password"><p>a cat sat</p>', 'a')
    expect(read().text).toBe('a cat sat')
  })

  it('is blanked in the name and ref of a control nothing ties to the box', () => {
    page(`<input type="password" aria-label="Password"><button>Use ${PASSWORD}</button>`)
    document.title = PASSWORD

    const got = actInPage(document, {}, { kind: 'elements' })

    expect(got.elements?.map(entry => [entry.ref, entry.label])).toEqual([
      ['inp-password', 'Password'],
      ['btn-use-redacted', 'Use [redacted]']
    ])
    expect(got.title).toBe('[redacted]')
  })

  it('is blanked in the targets of a guided tour, also in a shortened label', async () => {
    const lead = 'x'.repeat(68)

    page(`<input type="password" id="pw" aria-label="${PASSWORD}"><button>${lead} ${PASSWORD}</button>`)

    const got = await runPreviewTour({ kind: 'targets' })

    expect(got.targets?.map(target => target.label)).toEqual(['[redacted]', `${lead} [redacted]…`])
  })
})
