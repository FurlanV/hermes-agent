// Athena's Project section (F39 slices 10 and 12): one look at a time on each place.
//
// The window lists a project's files, and a plan lists, reads and checks them again. On the login node, and on the
// workbench, they wait for each other, so that Athena never runs two of them there at once.

const last = new WeakMap<object, Promise<unknown>>()

/** Run `look` after every look at this place that was asked for before it. `place`: main's one object of it. */
export function inTurn<T>(place: object, look: () => Promise<T>): Promise<T> {
  const answer = (last.get(place) ?? Promise.resolve()).then(look)

  last.set(
    place,
    answer.catch(() => {})
  )

  return answer
}
