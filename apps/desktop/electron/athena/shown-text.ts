// Athena's Project section (F39 slice 05): texts of the agent's and of other people's in main's own dialogs. A chat's title,
// a project's name and a path can hold characters nobody sees, turn the direction of a line, or be long enough to push the
// rest of a dialog out of sight. What is shown is made to look like what it is. Nothing is done with these texts.

/** Control characters, those that turn the direction of a text, and blanks that are not the space bar's. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]|(?! )\p{Zs}/gu

const NAME_CHARS = 100

/** A text on one line: what cannot be seen shows as "\uFFFD", and each of several spaces as "\u2423". */
export const readable = (text: string): string =>
  text.replace(UNSEEN, '\uFFFD').replace(/ {2,}/g, spaces => '\u2423'.repeat(spaces.length))

/** The name of a chat or a project, or the like: on one line, and cut where it is long. */
export function shownName(text: string): string {
  const letters = [...readable(text.trim())]

  return letters.length > NAME_CHARS ? `${letters.slice(0, NAME_CHARS - 1).join('')}…` : letters.join('')
}

/** The beginning of a file's text, on its own lines. */
export const shownText = (text: string, max: number): string =>
  [...text.slice(0, max * 2)]
    .slice(0, max)
    .join('')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.replace(/\t/g, '    ').replace(UNSEEN, '\uFFFD'))
    .join('\n')
