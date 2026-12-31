// Test helper (F19 slice 16): the plugin's half of the HPC socket, written here in Node with nothing shared with
// the server but the protocol's description (hpc-socket-types.ts), so a test that passes is two implementations
// agreeing. The real other half is athena's `client/athena_hpc/src/athena_hpc/client.py`.

import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import path from 'node:path'

type Message = Record<string, unknown>

export interface Pointer {
  path: string
  pid: number
  token: string
  transport: string
  v: number
}

export const readPointer = (athenaDir: string): Pointer =>
  JSON.parse(readFileSync(path.join(athenaDir, 'hpc-socket.json'), 'utf8')) as Pointer

const hmac = (token: string, label: string, nonce: string): string =>
  createHmac('sha256', token).update(`${label}:${nonce}`).digest('hex')

export interface Dialed {
  /** Close our end, as a plugin whose tool call was cancelled does. */
  close: () => void
  /** Resolves once the connection is closed, by either end. */
  closed: Promise<void>
  /** The next line the server sent, parsed; null once the connection is closed. */
  next: () => Promise<Message | null>
  /** Send raw text. */
  raw: (text: string) => void
  send: (message: Message) => void
  socket: Socket
}

/** Open a connection to the socket and read it line by line. */
export async function dial(socketPath: string): Promise<Dialed> {
  const socket = connect(socketPath)
  const lines: Message[] = []
  const waiting: ((message: Message | null) => void)[] = []
  let buffer = ''
  let over = false

  const closed = new Promise<void>(resolve => {
    socket.once('close', () => {
      over = true

      for (const wake of waiting.splice(0)) {
        wake(null)
      }

      resolve()
    })
  })

  socket.setEncoding('utf8')
  socket.on('error', () => {})
  socket.on('data', (chunk: string) => {
    buffer += chunk

    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const message = JSON.parse(buffer.slice(0, end)) as Message

      buffer = buffer.slice(end + 1)

      const wake = waiting.shift()

      if (wake) {
        wake(message)
      } else {
        lines.push(message)
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })

  return {
    close: () => socket.destroy(),
    closed,
    next: () => {
      const line = lines.shift()

      if (line || over) {
        return Promise.resolve(line ?? null)
      }

      return new Promise(resolve => waiting.push(resolve))
    },
    raw: text => socket.write(text),
    send: message => socket.write(`${JSON.stringify(message)}\n`),
    socket
  }
}

export interface Asked extends Dialed {
  id: string
  /** Whether the server proved it holds the pointer's token. */
  serverProved: boolean
}

/**
 * Dial, exchange the hellos and send one request. `token` is what the proof is made with (default: the pointer's);
 * `extra` adds fields to the request (F26: its `route`).
 */
export async function ask(
  pointer: Pointer,
  op: string,
  args: unknown = {},
  token = pointer.token,
  extra: Message = {}
): Promise<Asked> {
  const dialed = await dial(pointer.path)
  const nonce = randomBytes(16).toString('hex')

  dialed.send({ nonce, type: 'hello', v: 1 })

  const hello = await dialed.next()
  const id = randomBytes(8).toString('hex')

  dialed.send({ ...extra, args, id, op, proof: hmac(token, 'client', String(hello?.nonce)), type: 'request' })

  return { ...dialed, id, serverProved: hello?.proof === hmac(pointer.token, 'server', nonce) }
}

/** One whole request: the result line (null when the server closed without one), and the pings before it. */
export async function request(
  pointer: Pointer,
  op: string,
  args: unknown = {},
  token = pointer.token,
  extra: Message = {}
): Promise<{ pings: number; result: Message | null }> {
  const asked = await ask(pointer, op, args, token, extra)
  let pings = 0

  for (;;) {
    const message = await asked.next()

    if (message?.type === 'ping') {
      pings += 1
    } else {
      asked.close()

      return { pings, result: message }
    }
  }
}

/**
 * F26: the model check of `installAthenaHpcSocket` stood aside, for the tests of the socket's other rules, which send
 * requests with no route. `hpc-model-route.test.ts` tests the check itself.
 */
export const everyModel = (): boolean => true

/** For a test that runs the real athena_hpc plugin: Python statements (after `from athena_hpc import tools`) that list
 *  one model as allowed and say that request `r1` went to it. Pass `api_request_id="r1"` to `tools.pre_tool_call`: a
 *  call whose request is not known is refused (F26). */
export const PLUGIN_MODEL_ALLOWED = [
  'home = tools.resolve_hermes_home()',
  'listed = {"id": "m", "kind": "gateway", "model": "m", "base_url": "http://gateway.test/v1"}',
  '(home / "athena").mkdir(parents=True, exist_ok=True)',
  '(home / "athena" / "hpc-models.json").write_text(json.dumps({"models": [listed]}))',
  'tools.gate_for(home).record(api_request_id="r1", base_url=listed["base_url"], model="m", session_id="chat-1")'
]
