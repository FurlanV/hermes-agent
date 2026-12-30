/**
 * What `desktop_preview` reads from the live page: its visible text, title and
 * address, with every copy of a password the page holds blanked. The browser
 * leaves a box's own contents out of `innerText`, but a page can show them
 * beside it. `readPage` is stringified into the guest page, so it names
 * nothing but its arguments.
 */

import { secretKit } from './preview-secret'

export function readPage(doc: Document, hide: (text: string) => string) {
  return {
    text: hide(doc.body ? doc.body.innerText : ''),
    title: hide(doc.title || ''),
    url: hide(doc.location ? doc.location.href : '')
  }
}

export function pageReadSource(): string {
  return `(${readPage.toString()})(document, (${secretKit.toString()})().hide(document))`
}
