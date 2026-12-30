/**
 * What the page shown when the window cannot load opens with in the Athena build (`src/lib/boot-failure.ts`): the
 * SickKids wordmark over Athena's name, as the splash (splash.tsx) draws them, where a stock build draws its wing.
 *
 * Every style is inline and the logo is part of this file, as the app's stylesheet or its assets may be what failed.
 */
import logoUrl from './assets/source/sickkids-logo.svg?inline'
import branding from './branding.json'

/** Dark as index.html paints the page before anything loads; the system's choice when it could not. */
function pageIsDark(): boolean {
  const scheme = document.documentElement.style.colorScheme

  return scheme ? scheme === 'dark' : (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false)
}

/** The mark, decorative: the heading below it says the name. `accent` is the theme's, when one was stored. */
export function athenaBootMark(accent?: string): HTMLElement {
  const mark = document.createElement('div')
  mark.dataset.slot = 'athena-boot-mark'
  mark.setAttribute('aria-hidden', 'true')
  mark.style.cssText = 'align-items: center; display: flex; flex-direction: column; gap: 12px; margin: 0 0 24px'

  const logo = document.createElement('img')
  logo.alt = ''
  logo.draggable = false
  logo.src = logoUrl
  logo.style.cssText = 'height: 48px; width: auto'

  // Its own colours on a light page; white on a dark one, where the SickKids blue is too dark.
  if (pageIsDark()) {
    logo.style.filter = 'brightness(0) invert(1)'
  }

  const name = document.createElement('div')
  name.textContent = branding.display
  name.style.cssText = 'font-size: 2.25rem; font-weight: 600; letter-spacing: -0.025em; line-height: 1.2'
  name.style.color = accent ?? 'inherit'

  mark.append(logo, name)

  return mark
}
