/**
 * Athena — the SickKids skin, and the default on this branch.
 *
 * Every colour derives from branding.json: the four seeds per appearance
 * (background, foreground, accent, accentForeground) plus neutrals mixed
 * from foreground into background, so changing the brand is one file.
 * Typography is the system stack and sets an empty `fontUrl` on purpose:
 * applyTheme layers each theme's typography over the Nous skin's, whose
 * Google Fonts stylesheet would otherwise be fetched on every launch.
 */

import { mix as blend, parseColor } from '@hermes/shared/color'

import type { DesktopTheme, DesktopThemeColors } from '@/themes/types'

import branding from './branding.json'

type Seeds = (typeof branding.colors)['light']

const EMOJI_FALLBACK = '"Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji", emoji'

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)

  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

/** `amount` of `top` over `base`, in sRGB. */
export function mix(top: string, base: string, amount: number): string {
  const a = channels(top)
  const b = channels(base)

  return `#${a
    .map((channel, i) => Math.round(channel * amount + b[i] * (1 - amount)))
    .map(channel => channel.toString(16).padStart(2, '0'))
    .join('')}`
}

/**
 * What the two appearances do not share. `quietText` is the share of the foreground in secondary text (54% and 36% in
 * other skins), 4.5:1 on the page, the sidebar and the grey panels. Both steps get it: most uses of the fainter one
 * carry words too.
 */
interface Tuning {
  destructive: string
  destructiveForeground: string
  quietText: string
}

function palette(seeds: Seeds, { destructive, destructiveForeground, quietText }: Tuning): DesktopThemeColors {
  const { accent, accentForeground, background, foreground } = seeds
  const surface = mix(foreground, background, 0.04)
  const border = mix(foreground, background, 0.16)

  return {
    background,
    foreground,
    card: surface,
    cardForeground: foreground,
    muted: surface,
    mutedForeground: mix(foreground, background, 0.7),
    textTertiaryMix: quietText,
    textQuaternaryMix: quietText,
    popover: background,
    popoverForeground: foreground,
    primary: accent,
    primaryForeground: accentForeground,
    secondary: mix(accent, background, 0.16),
    secondaryForeground: foreground,
    accent: mix(accent, background, 0.1),
    accentForeground: foreground,
    border,
    input: background,
    // At least 3:1 on every surface a checkbox sits on. `input` stays the page colour: the composer's ring, the
    // switch and the scheduled-jobs page are mixed from it, and all three get heavy with this one.
    checkboxBorder: mix(foreground, background, 0.55),
    ring: accent,
    midground: accent,
    midgroundForeground: accentForeground,
    composerRing: accent,
    destructive,
    destructiveForeground,
    sidebarBackground: surface,
    sidebarBorder: border,
    userBubble: mix(accent, background, 0.12),
    userBubbleBorder: border
  }
}

export const athenaTheme: DesktopTheme = {
  name: 'athena',
  label: branding.display,
  description: `${branding.organization} colours, system fonts`,
  colors: palette(branding.colors.light, {
    destructive: '#c62828',
    destructiveForeground: '#ffffff',
    quietText: '65%'
  }),
  // The red is error text more often than it is a fill, so it is light enough to read on the navy.
  darkColors: palette(branding.colors.dark, {
    destructive: '#f07171',
    destructiveForeground: branding.colors.dark.background,
    quietText: '54%'
  }),
  typography: {
    fontSans: `${branding.fontStack}, ${EMOJI_FALLBACK}`,
    fontUrl: ''
  }
}

/**
 * F37: the window's two colours under the Athena look, for any theme. The sheet (the chat and the pages) is the theme's
 * background as it is. The frame (the left panel and the status bar) is a step behind it: a little of the text colour
 * and the accent in light, darker in dark. A dark theme with no room below its background gets a lighter sheet instead.
 */
export function lookSurfaces(colors: DesktopThemeColors, isDark: boolean): { frame: string; sheet: string } {
  const { background, foreground } = colors

  if (!isDark) {
    const accent = colors.midground ?? colors.ring

    return { frame: blend(blend(background, foreground, 0.035), accent, 0.025), sheet: background }
  }

  const nearBlack = Math.max(...(parseColor(background) ?? [255])) < 32

  return {
    frame: blend(background, '#000000', 0.24),
    sheet: nearBlack ? blend(background, foreground, 0.05) : background
  }
}
