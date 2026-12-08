// Athena HPC cluster (F19 slice 17): reading what a command of the agent's shell printed.
//
// Two pieces, both working on bytes as they arrive and both holding a bounded amount whatever the command prints:
//
// - `HpcShellReader` finds the driver's two lines (hpc-shell-driver.ts) in the channel's output: what comes before
//   the begin line is dropped, what is between the two lines is the command's output, and the end line says how the
//   command ended. A line of the driver's may arrive split over any number of chunks.
// - `HpcOutputCollector` keeps the start and the end of the output and counts what it left out in between, so a
//   command that prints without end cannot fill main's memory. `take` hands over what was collected since the last
//   `take`, as text.
//
// The output is the command's standard output and standard error as one stream, read as UTF-8; bytes that are not
// UTF-8 show as U+FFFD. Output with a NUL byte in it is taken for binary and not shown at all.

import { startAtEnd } from './hpc-scrub'
import { hpcShellBeginLine, hpcShellEndMark } from './hpc-shell-driver'

/** The longest word after the end mark that is read: an exit code or a driver word. */
const MAX_END_WORD_BYTES = 32

export class HpcShellReader {
  private readonly beginLine: Buffer
  private readonly endMark: Buffer
  private pending: Buffer = Buffer.alloc(0)
  private phase: 'before' | 'ended' | 'output' = 'before'
  private sawBegin = false

  /**
   * @param onOutput Bytes of the command's output, in order.
   * @param onEnd The word of the end line: the exit code, or a driver word.
   */
  constructor(
    token: string,
    private readonly onOutput: (bytes: Buffer) => void,
    private readonly onEnd: (word: string) => void
  ) {
    this.beginLine = Buffer.from(hpcShellBeginLine(token))
    this.endMark = Buffer.from(hpcShellEndMark(token))
  }

  /** Whether the begin line was read: the driver started and went on to the command. */
  get begun(): boolean {
    return this.sawBegin
  }

  push(chunk: Buffer): void {
    if (this.phase === 'ended') {
      return
    }

    this.pending = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk

    if (this.phase === 'before') {
      const at = this.pending.indexOf(this.beginLine)

      if (at < 0) {
        // Only an end that could be the start of the line is kept.
        this.pending = this.pending.subarray(Math.max(0, this.pending.length - this.beginLine.length + 1))

        return
      }

      this.pending = this.pending.subarray(at + this.beginLine.length)
      this.phase = 'output'
      this.sawBegin = true
    }

    this.scanOutput()
  }

  /** The channel closed with no end line: what was held back as a possible start of one is output after all. */
  close(): void {
    if (this.phase === 'output' && this.pending.length > 0) {
      this.onOutput(this.pending)
    }

    this.pending = Buffer.alloc(0)
    this.phase = 'ended'
  }

  private scanOutput(): void {
    const at = this.pending.indexOf(this.endMark)

    if (at < 0) {
      // Only an end that could be the start of the end line waits: the rest is output now.
      const held = startAtEnd(this.pending, this.endMark)

      if (this.pending.length > held) {
        this.onOutput(this.pending.subarray(0, this.pending.length - held))
        this.pending = Buffer.from(this.pending.subarray(this.pending.length - held))
      }

      return
    }

    const word = at + this.endMark.length
    const newline = this.pending.indexOf(0x0a, word)

    if (newline < 0 && this.pending.length - word <= MAX_END_WORD_BYTES) {
      // The rest of the end line is still to come.
      return
    }

    if (at > 0) {
      this.onOutput(this.pending.subarray(0, at))
    }

    const end = newline < 0 ? word + MAX_END_WORD_BYTES : newline

    this.phase = 'ended'
    this.onEnd(this.pending.subarray(word, end).toString('latin1'))
    this.pending = Buffer.alloc(0)
  }
}

export interface HpcOutputLimits {
  /** How much of the start of the output is kept between two `take`s, in bytes. */
  headBytes: number
  /** How much of its end. */
  tailBytes: number
}

/** What a command printed since the last time it was asked. */
export interface HpcOutputSlice {
  /** The output had a NUL byte in it: it is not text and `output` is empty. */
  binary: boolean
  /** How many bytes of the output are not in `output`. */
  droppedBytes: number
  /** The start and the end of the output, with a line between them that says how much was left out. */
  output: string
  truncated: boolean
}

/** How many bytes at the end of `bytes` are the start of a UTF-8 character whose rest is not there yet. */
function unfinishedCharacter(bytes: Buffer): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back]!

    if ((byte & 0xc0) === 0x80) {
      continue
    }

    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1

    return length > back ? back : 0
  }

  return 0
}

export class HpcOutputCollector {
  private head: Buffer[] = []
  private headSize = 0
  private tail: Buffer[] = []
  private tailSize = 0
  private dropped = 0

  constructor(private readonly limits: HpcOutputLimits) {}

  add(bytes: Buffer): void {
    let rest = bytes

    if (this.headSize < this.limits.headBytes) {
      const part = rest.subarray(0, this.limits.headBytes - this.headSize)

      this.head.push(part)
      this.headSize += part.length
      rest = rest.subarray(part.length)
    }

    if (rest.length === 0) {
      return
    }

    this.tail.push(rest)
    this.tailSize += rest.length

    // Whole chunks the end no longer reaches go; the first one kept is cut to size in `take`.
    while (this.tail.length > 1 && this.tailSize - this.tail[0]!.length >= this.limits.tailBytes) {
      const gone = this.tail.shift()!

      this.tailSize -= gone.length
      this.dropped += gone.length
    }
  }

  /**
   * What was added since the last `take`, as text, and start anew. While more is to come (`final` false) the bytes
   * of a character that is cut at the end are kept for the next `take`.
   */
  take(final: boolean): HpcOutputSlice {
    const head = Buffer.concat(this.head)
    let tail = Buffer.concat(this.tail)
    let dropped = this.dropped

    if (tail.length > this.limits.tailBytes) {
      dropped += tail.length - this.limits.tailBytes
      tail = tail.subarray(tail.length - this.limits.tailBytes)
    }

    const last = tail.length > 0 ? tail : head
    const kept = final ? 0 : unfinishedCharacter(last)
    const carried = Buffer.from(last.subarray(last.length - kept))
    const start = tail.length > 0 ? head : head.subarray(0, head.length - kept)
    const end = tail.length > 0 ? tail.subarray(0, tail.length - kept) : tail

    this.head = carried.length > 0 ? [carried] : []
    this.headSize = carried.length
    this.tail = []
    this.tailSize = 0
    this.dropped = 0

    if (start.includes(0) || end.includes(0)) {
      return { binary: true, droppedBytes: start.length + end.length + dropped, output: '', truncated: true }
    }

    const cut = dropped > 0 ? `\n[... ${dropped} bytes of output left out here ...]\n` : ''

    return {
      binary: false,
      droppedBytes: dropped,
      output: `${start.toString('utf8')}${cut}${end.toString('utf8')}`,
      truncated: dropped > 0
    }
  }
}
