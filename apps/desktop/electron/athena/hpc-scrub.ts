// Athena HPC cluster (F19 slice 17): taking the HPC password out of what a command printed.
//
// The agent never holds the password, and no command it runs is given it. A command can still print it (the user
// kept it in a file on the cluster, or exported it there), and what a command prints goes to the model. So main
// passes the output through a scrubber before it leaves: every copy of the exact password is replaced by a fixed
// word. The scrubber works on the bytes as they arrive and holds back an end that could be the start of the
// password, so a copy that comes in two pieces, or that would be cut by a size limit, is still found whole.
//
// Only the sign-in makes one (`HpcSignIn.scrubber`, hpc-session.ts): the scrubber asks it for the password each
// time and keeps no copy of its own.

/** What stands where the password was. */
export const HPC_SCRUBBED = '[removed by Athena]'

const REPLACEMENT = Buffer.from(HPC_SCRUBBED)

/** How many bytes at the end of `bytes` are a start of `needle` (and not all of it). */
export function startAtEnd(bytes: Buffer, needle: Buffer): number {
  for (let length = Math.min(bytes.length, needle.length - 1); length > 0; length -= 1) {
    if (bytes.subarray(bytes.length - length).equals(needle.subarray(0, length))) {
      return length
    }
  }

  return 0
}

export class HpcScrubber {
  private held: Buffer = Buffer.alloc(0)

  /** @param secret The password as it is now; null when there is none to look for. */
  constructor(private readonly secret: () => null | string) {}

  /** The next bytes of the output, in; what can be passed on, out. */
  push(chunk: Buffer): Buffer {
    const secret = this.secret()
    const data = this.held.length > 0 ? Buffer.concat([this.held, chunk]) : chunk

    if (!secret) {
      this.held = Buffer.alloc(0)

      return data
    }

    const needle = Buffer.from(secret, 'utf8')
    const out: Buffer[] = []
    let from = 0

    for (let at = data.indexOf(needle); at >= 0; at = data.indexOf(needle, from)) {
      out.push(data.subarray(from, at), REPLACEMENT)
      from = at + needle.length
    }

    const rest = data.subarray(from)
    const held = startAtEnd(rest, needle)

    out.push(rest.subarray(0, rest.length - held))
    // A copy: `rest` is a view of a chunk that is not ours to keep.
    this.held = Buffer.from(rest.subarray(rest.length - held))

    return Buffer.concat(out)
  }

  /** The output is over: what was held back was not the start of the password. */
  end(): Buffer {
    const held = this.held

    this.held = Buffer.alloc(0)

    return held
  }

  /** Text that never was a stream (a line of a command's own): every copy of the password replaced. */
  text(value: string): string {
    const secret = this.secret()

    return secret ? value.split(secret).join(HPC_SCRUBBED) : value
  }
}
