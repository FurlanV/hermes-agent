// Athena HPC cluster: one command on the login host (F19 slice 14).
//
// A command is run as its own `exec` channel on a session's live ssh2 client: no terminal is asked for, its input
// is closed at once (or is the bytes it is given, `input`: a file's content, slice 22), and it has a time limit. This is the piece the cluster's users run commands with: the
// connection test today, the command runner next.
//
// - The login host hands the command line to the user's login shell. Anything that is not a fixed word of ours goes
//   through `shellQuote`, and a script is handed whole to a named shell (`sh -c <quoted>`), so the line means the
//   same under bash, zsh and tcsh.
// - Output is kept up to a limit and the rest is dropped: a command that prints without end cannot fill main's
//   memory.

import type { Client, ClientChannel } from 'ssh2'

/** One argument of a shell command line, quoted so the shell reads exactly these characters. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

export interface HpcExecOptions {
  /** What the command reads on its input, then the input ends (default: nothing). */
  input?: Buffer
  /** How much of each of the two outputs is kept, in bytes (default 64 KiB). */
  maxBytes?: number
  /** How long the command may take. Past it the channel is closed and the answer says `timedOut`. */
  timeoutMs: number
}

export interface HpcExecResult {
  /** The exit code; null when the command was cut off (the time limit, a signal, a lost connection). */
  code: null | number
  stderr: string
  stdout: string
  timedOut: boolean
}

const MAX_OUTPUT_BYTES = 64 * 1024

/** The start of a stream, up to a limit. */
function collector(limit: number): { add: (chunk: Buffer) => void; text: () => string } {
  const chunks: Buffer[] = []
  let size = 0

  return {
    add: chunk => {
      if (size < limit) {
        chunks.push(chunk.subarray(0, limit - size))
        size += chunk.length
      }
    },
    text: () => Buffer.concat(chunks).toString('utf8')
  }
}

/**
 * Run one command on the login host and answer with what it printed and how it ended. Rejects when the command
 * could not be started (the connection is gone, or the login host refused the channel).
 */
export function hpcExec(client: Client, command: string, options: HpcExecOptions): Promise<HpcExecResult> {
  return new Promise((resolve, reject) => {
    const stdout = collector(options.maxBytes ?? MAX_OUTPUT_BYTES)
    const stderr = collector(options.maxBytes ?? MAX_OUTPUT_BYTES)
    let channel: ClientChannel | null = null
    let settled = false

    const finish = (code: null | number, timedOut: boolean) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ code, stderr: stderr.text(), stdout: stdout.text(), timedOut })
      }
    }

    const fail = (error: unknown) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }

    const timer = setTimeout(() => {
      // Closing the channel hangs the command up on the login host.
      channel?.close()
      finish(null, true)
    }, options.timeoutMs)

    timer.unref?.()

    try {
      client.exec(command, (error, opened) => {
        if (error) {
          fail(error)

          return
        }

        if (settled) {
          opened.close()

          return
        }

        channel = opened
        let code: null | number = null
        opened.on('data', (chunk: Buffer) => stdout.add(chunk))
        opened.stderr.on('data', (chunk: Buffer) => stderr.add(chunk))
        opened.on('exit', (status: unknown) => {
          code = typeof status === 'number' ? status : null
        })
        opened.on('close', () => finish(code, false))
        // Nothing is typed to the command: its input is what it was given, and then ends.
        opened.end(options.input)
      })
    } catch (error) {
      fail(error)
    }
  })
}
