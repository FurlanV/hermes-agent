// Test helper (F19 slice 19): an Athena window as main sees one, for the session dialog. It keeps what main sends
// to the window, and answers main the way the window does: over the IPC handlers main registered, as an event from
// the window's own main frame. A session is accepted in the tests the only way it can be: through here.

import type { IpcMain, WebContents } from 'electron'

import {
  HPC_SESSION_CHANNELS,
  type HpcSessionAnswer,
  type HpcSessionAnswerResult,
  type HpcSessionField,
  type HpcSessionRequest
} from './hpc-agent-session-types'
import { type Pointer, request } from './hpc-socket.test-helper'

type Handler = (event: unknown, payload?: unknown) => unknown

export interface FakeAthenaWindow {
  /** What main is given as the app's windows: this one, while it is open. */
  allWindows: () => { isDestroyed: () => boolean; webContents: WebContents }[]
  /** Answer an open request, as the dialog's Accept or Cancel does. */
  answer: (answer: HpcSessionAnswer) => HpcSessionAnswerResult
  /** Close the window: main has none to show a dialog in. */
  close: () => void
  /** The handlers main registered, by channel. */
  handlers: Map<string, Handler>
  /** Call a handler as this window's main frame does; `event` stands in for another sender. */
  invoke: (channel: string, payload?: unknown, event?: unknown) => unknown
  ipcMain: Pick<IpcMain, 'handle'>
  /** The open requests as main last sent them to the window. */
  requests: () => HpcSessionRequest[]
  /** Everything main sent to the window. */
  sent: { channel: string; payload: unknown }[]
}

export function fakeAthenaWindow(): FakeAthenaWindow {
  const handlers = new Map<string, Handler>()
  const sent: { channel: string; payload: unknown }[] = []
  const mainFrame = { name: 'main frame' }
  let open = true

  const webContents = {
    isDestroyed: () => !open,
    mainFrame,
    send: (channel: string, payload: unknown) => sent.push({ channel, payload })
  } as unknown as WebContents

  const invoke = (
    channel: string,
    payload?: unknown,
    event: unknown = { sender: webContents, senderFrame: mainFrame }
  ) => {
    const handler = handlers.get(channel)

    if (!handler) {
      throw new Error(`No handler registered for '${channel}'`)
    }

    return handler(event, payload)
  }

  return {
    allWindows: () => (open ? [{ isDestroyed: () => false, webContents }] : []),
    answer: answer => invoke(HPC_SESSION_CHANNELS.answer, answer) as HpcSessionAnswerResult,
    close: () => {
      open = false
    },
    handlers,
    invoke,
    ipcMain: { handle: (channel: string, listener: Handler) => void handlers.set(channel, listener) } as Pick<
      IpcMain,
      'handle'
    >,
    requests: () =>
      (sent.filter(message => message.channel === HPC_SESSION_CHANNELS.changed).at(-1)?.payload ??
        []) as HpcSessionRequest[],
    sent
  }
}

/** Wait until the window shows a request. */
export async function waitForRequest(window: FakeAthenaWindow): Promise<HpcSessionRequest> {
  for (let tries = 0; tries < 500; tries += 1) {
    const [shown] = window.requests()

    if (shown) {
      return shown
    }

    await new Promise(resolve => setTimeout(resolve, 10))
  }

  throw new Error('no session request reached the window')
}

/**
 * Propose a session over the socket (`args`: the chat and what the agent proposes) and press Accept in the window
 * on what it shows, with `changes` typed over it. Answers the socket's result line.
 */
export async function acceptSession(
  pointer: Pointer,
  window: FakeAthenaWindow,
  args: Record<string, unknown> = {},
  changes: Partial<Record<HpcSessionField, null | string>> = {}
): Promise<Record<string, unknown> | null> {
  const asked = request(pointer, 'session', args)
  const shown = await waitForRequest(window)

  const taken = window.answer({ action: 'accept', id: shown.id, values: { ...shown.values, ...changes } })

  if (!taken.ok) {
    throw new Error(`the session was not accepted: ${JSON.stringify(taken)}`)
  }

  return (await asked).result
}
