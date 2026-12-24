/** The size and the date of a project's file, in words. */

const SIZE_UNITS = ['KB', 'MB', 'GB', 'TB'] as const

/** `1536` → `1.5 KB`. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }

  let value = bytes / 1024
  let unit = 0

  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }

  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${SIZE_UNITS[unit]}`
}

export function formatFileDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
