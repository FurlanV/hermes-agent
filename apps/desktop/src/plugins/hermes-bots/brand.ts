// Athena (F14): Bot Mode's own text names the product the build is. Bot Mode may import only the plugin SDK, so
// the name comes from the SDK's `brandText`; in a stock build that returns the text as written.
import * as sdk from '@hermes/plugin-sdk'

/** `text` as the running build names the app. */
export function brandText(text: string): string {
  try {
    const brand = (sdk as { brandText?: (text: string) => unknown }).brandText
    const out = typeof brand === 'function' ? brand(text) : text

    // A stand-in for the SDK (a test's mock) can answer with anything: only text replaces text.
    return typeof out === 'string' ? out : text
  } catch {
    // A host without `brandText`: the text stays as written.
    return text
  }
}
