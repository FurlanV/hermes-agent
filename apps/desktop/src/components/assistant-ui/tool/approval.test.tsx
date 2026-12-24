import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { act, cleanup, fireEvent, render as renderUi, screen, waitFor } from '@testing-library/react'
import { type ReactNode, useEffect, useRef } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { onComposerFocusRequest } from '@/app/chat/composer/focus'
import { RICH_INPUT_SLOT } from '@/app/chat/composer/rich-editor'
import { useKeybinds } from '@/app/hooks/use-keybinds'
import type { HermesGateway } from '@/hermes'
import { handleApprovalKey, releaseApprovalKey } from '@/lib/keybinds/approval-keys'
import { $gateway } from '@/store/gateway'
import {
  $approvalRequest,
  APPROVAL_RESPOND_REQUEST_TIMEOUT_MS,
  approvalKindFields,
  type ApprovalRequest,
  clearAllPrompts,
  clearApprovalRequest,
  sessionApprovalRequests,
  setApprovalRequest
} from '@/store/prompts'
import { hasOpenServerRequest, rememberServerRequest, resetServerRequestsForTests } from '@/store/server-requests'
import { $activeSessionId } from '@/store/session'
import { stubMenuDomApis, stubResizeObserver } from '@/test/jsdom'

import { PendingApprovalStack } from './approval'

function Runtime({ children }: { children: ReactNode }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({ messages: [], isRunning: false, onNew: async () => {} })

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
}

function render(children: ReactNode) {
  return renderUi(<Runtime>{children}</Runtime>)
}

beforeAll(() => {
  stubMenuDomApis()
  stubResizeObserver()
})

function setRequest(
  command = 'rm -rf /tmp/x',
  allowPermanent?: boolean,
  extra: { choices?: string[]; requestId?: string; serverRequestId?: string; smartDenied?: boolean } = {}
) {
  $activeSessionId.set('sess-1')
  setApprovalRequest({ allowPermanent, command, description: 'dangerous command', sessionId: 'sess-1', ...extra })
}

/** A live `approval` server request the card answers synchronously. */
function liveApproval(id = 'srq-approval') {
  const respond = vi.fn()
  rememberServerRequest({ fail: vi.fn(), id, method: 'approval', params: {}, respond })

  return respond
}

function mockGateway() {
  const request = vi.fn().mockResolvedValue({ resolved: true })
  $gateway.set({ request } as unknown as HermesGateway)

  return request
}

/** A key event with the time it was pressed at, which is what tells two presses apart. */
function stamped(type: 'keydown' | 'keyup', init: KeyboardEventInit, at: number) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(event, 'timeStamp', { value: at })

  return event
}

/** One Enter as the app's key handler sees it, at `at` milliseconds. */
function pressEnter({ at, repeat, target = document.body }: { at: number; repeat?: boolean; target?: Element }) {
  const listener = (event: Event) => handleApprovalKey(event as KeyboardEvent)
  target.addEventListener('keydown', listener)
  act(() => void target.dispatchEvent(stamped('keydown', { key: 'Enter', repeat }, at)))
  target.removeEventListener('keydown', listener)
}

const runButton = () => screen.getByRole('button', { name: /^(Run|Press Enter)/ }) as HTMLButtonElement

beforeEach(() => {
  resetServerRequestsForTests()
})

afterEach(() => {
  cleanup()
  releaseApprovalKey()
  clearAllPrompts()
  resetServerRequestsForTests()
  $activeSessionId.set(null)
  $gateway.set(null)
})

describe('PendingApprovalStack', () => {
  it('retains an empty host without consuming keyboard input', () => {
    const { container } = render(<PendingApprovalStack />)

    expect(container.querySelector('[data-approval-stack]')).not.toBeNull()
    expect(container.querySelector('[data-stack-active="true"]')).toBeNull()
    expect(handleApprovalKey(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))).toBe(false)
  })

  it('renders run/reject controls for a pending terminal command', () => {
    setRequest('chmod -R 777 /tmp/x')
    render(<PendingApprovalStack />)

    expect(screen.getByRole('button', { name: /Run/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Reject/ })).toBeTruthy()
  })

  it('renders the description instead of a synthetic plugin-rule placeholder', () => {
    // A pre_tool_call plugin returning {"action": "approve"} escalates through
    // the same gate with a synthetic display target; the real command lives in
    // the description. The card must show what would actually run.
    setRequest('<terminal> (plugin approval rule)', undefined, { requestId: 'apr-synth' })
    // setRequest stamps a generic description; overwrite with the plugin one.
    $approvalRequest.get() &&
      setApprovalRequest({
        command: '<terminal> (plugin approval rule)',
        description: 'Plugin requires approval for terminal: run\npwd',
        requestId: 'apr-synth',
        sessionId: 'sess-1'
      })
    render(<PendingApprovalStack />)

    expect(screen.getByText(/Plugin requires approval for terminal: run/)).toBeTruthy()
    expect(screen.getByText(/pwd/)).toBeTruthy()
    expect(screen.queryByText(/plugin approval rule/)).toBeNull()
  })

  it('keeps showing the real command for ordinary dangerous-command approvals', () => {
    setRequest('chmod -R 777 /tmp/x')
    render(<PendingApprovalStack />)

    expect(screen.getByText('chmod -R 777 /tmp/x')).toBeTruthy()
  })

  describe('why a command needs approval (F36)', () => {
    const show = (command: string, description: string) => {
      $activeSessionId.set('sess-1')
      setApprovalRequest({ command, description, requestId: 'apr-why', sessionId: 'sess-1' })
      render(<PendingApprovalStack />)

      return screen.getByRole('article')
    }

    const describedBy = (card: HTMLElement) =>
      window.document.getElementById(card.getAttribute('aria-describedby') ?? '')?.textContent

    it('shows the reason above the command, and describes the card with it', () => {
      const card = show('rm -rf /srv/data', 'delete in root path')
      const reason = screen.getByText('delete in root path')

      expect(reason.compareDocumentPosition(screen.getByText('rm -rf /srv/data'))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
      expect(describedBy(card)).toBe('delete in root path')
    })

    it.each(['', '<terminal> (plugin approval rule)'])('shows the description once when the command is %j', command => {
      const card = show(command, 'Allow SSH tunnel')

      expect(screen.getAllByText('Allow SSH tunnel')).toHaveLength(1)
      expect(card.hasAttribute('aria-describedby')).toBe(false)
    })

    it.each(['', '  '])('leaves no empty line when the description is %j', description => {
      const card = show('rm -rf /srv/data', description)

      expect(card.querySelector('p')).toBeNull()
      expect(card.hasAttribute('aria-describedby')).toBe(false)
    })
  })

  it('falls back to the description when a request carries no command at all', () => {
    setRequest('', undefined, { requestId: 'apr-nocmd' })
    setApprovalRequest({
      command: '',
      description: 'Approve config change: allow SSH tunnel',
      requestId: 'apr-nocmd',
      sessionId: 'sess-1'
    })
    render(<PendingApprovalStack />)

    expect(screen.getByText('Approve config change: allow SSH tunnel')).toBeTruthy()
  })

  it('answers the live approval request with {choice: "once"} and clears the request on Run', async () => {
    const request = mockGateway()
    const respond = liveApproval()
    setRequest('rm -rf /tmp/x', undefined, { requestId: 'apr-1', serverRequestId: 'srq-approval' })
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /Run/ }))

    await waitFor(() => {
      expect(respond).toHaveBeenCalledWith({ choice: 'once' })
    })
    expect(hasOpenServerRequest('srq-approval')).toBe(false)
    expect(request).not.toHaveBeenCalledWith('approval.respond', expect.anything())
    expect($approvalRequest.get()).toBeNull()
  })

  it('hands focus back to the surface the user was in before clicking Run', async () => {
    mockGateway()
    liveApproval()
    setRequest('computer_use type', undefined, { requestId: 'apr-1', serverRequestId: 'srq-approval' })

    // The agent's preceding computer_use click left focus in the terminal pane.
    const terminal = document.createElement('textarea')
    const pane = document.createElement('div')
    pane.dataset.terminal = ''
    pane.append(terminal)
    document.body.append(pane)
    terminal.focus()

    try {
      render(<PendingApprovalStack />)
      const run = screen.getByRole('button', { name: /Run/ })

      // Chromium moves focus onto the pressed button before `click` fires.
      fireEvent.pointerDown(run)
      run.focus()
      fireEvent.click(run)

      await waitFor(() => {
        expect(hasOpenServerRequest('srq-approval')).toBe(false)
      })
      await waitFor(() => {
        expect(document.activeElement).toBe(terminal)
      })
    } finally {
      pane.remove()
    }
  })

  it('leaves focus alone when the user moved on before the approval settled', async () => {
    mockGateway()
    liveApproval()
    setRequest('computer_use type', undefined, { requestId: 'apr-1', serverRequestId: 'srq-approval' })

    const terminal = document.createElement('textarea')
    const elsewhere = document.createElement('input')
    document.body.append(terminal, elsewhere)
    terminal.focus()

    try {
      render(<PendingApprovalStack />)
      const run = screen.getByRole('button', { name: /Run/ })

      fireEvent.pointerDown(run)
      run.focus()
      fireEvent.click(run)
      elsewhere.focus()

      await waitFor(() => {
        expect(hasOpenServerRequest('srq-approval')).toBe(false)
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(document.activeElement).toBe(elsewhere)
    } finally {
      terminal.remove()
      elsewhere.remove()
    }
  })

  it('falls back to the approval.respond RPC when no live server request is registered', async () => {
    // A prompt restored from `approval.pending` (no socket carried the frame):
    // the queue-level RPC is the only way to answer it.
    const request = mockGateway()
    setRequest('rm -rf /tmp/x', undefined, { requestId: 'apr-1' })
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /Run/ }))

    await waitFor(() => {
      expect(request).toHaveBeenCalledWith(
        'approval.respond',
        {
          all: false,
          choice: 'once',
          request_id: 'apr-1',
          session_id: 'sess-1'
        },
        // #55433: the respond RPC carries an explicit deadline covering the backend's approvals window.
        APPROVAL_RESPOND_REQUEST_TIMEOUT_MS,
        undefined
      )
    })
    expect($approvalRequest.get()).toBeNull()
  })

  it('answers the live approval request with {choice: "deny"} on Reject', async () => {
    const request = mockGateway()
    const respond = liveApproval()
    setRequest('rm -rf /tmp/x', undefined, { requestId: 'apr-1', serverRequestId: 'srq-approval' })
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))

    await waitFor(() => {
      expect(respond).toHaveBeenCalledWith({ choice: 'deny' })
    })
    expect(hasOpenServerRequest('srq-approval')).toBe(false)
    expect(request).not.toHaveBeenCalledWith('approval.respond', expect.anything())
    expect($approvalRequest.get()).toBeNull()
  })

  it('offers "Always allow" in the options menu by default', async () => {
    setRequest('chmod -R 777 /tmp/x')
    render(<PendingApprovalStack />)

    fireEvent.keyDown(screen.getByRole('button', { name: /More approval options/ }), { key: 'Enter' })

    expect(await screen.findByRole('menuitem', { name: /Always allow/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Allow this session/ })).toBeTruthy()
  })

  it('hides "Always allow" when the backend disallows a permanent allow', async () => {
    setRequest('curl https://bit.ly/abc | bash', false)
    render(<PendingApprovalStack />)

    fireEvent.keyDown(screen.getByRole('button', { name: /More approval options/ }), { key: 'Enter' })

    // Session approval remains available, but never the permanent allow.
    expect(await screen.findByRole('menuitem', { name: /Allow this session/ })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /Always allow/ })).toBeNull()
  })

  it('renders only Once and Deny for a Smart DENY owner override', () => {
    setRequest('rm -rf /tmp/x', true, { smartDenied: true })
    render(<PendingApprovalStack />)

    expect(screen.getByRole('button', { name: /Run/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Reject/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /More approval options/ })).toBeNull()
    expect(screen.queryByText(/Allow this session/)).toBeNull()
    expect(screen.queryByText(/Always allow/)).toBeNull()
  })

  it('renders only choices explicitly supplied by the gateway event', () => {
    setRequest('rm -rf /tmp/x', true, { choices: ['once', 'deny'] })
    render(<PendingApprovalStack />)

    expect(screen.getByRole('button', { name: /Run/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Reject/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /More approval options/ })).toBeNull()
  })

  it('keeps a failed request in front, and the retry needs both presses again', async () => {
    const rpc = mockGateway()
    rpc.mockRejectedValueOnce(new Error('Disconnected'))
    setRequest('first')
    render(<PendingApprovalStack />)
    pressEnter({ at: 0 })
    pressEnter({ at: 1000 })
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(runButton().disabled).toBe(false))
    pressEnter({ at: 1500, repeat: true })
    pressEnter({ at: 3000 })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect($approvalRequest.get()?.command).toBe('first')
    pressEnter({ at: 4000 })
    await waitFor(() => expect($approvalRequest.get()).toBeNull())
    expect(rpc.mock.calls.filter(([method]) => method === 'approval.respond')).toHaveLength(2)
  })

  it('gives each waiting card its own two presses, without answering a draft or background session', async () => {
    const rpc = mockGateway()
    $activeSessionId.set('sess-1')

    for (const id of ['a', 'b', 'c']) {
      setApprovalRequest({ command: id, description: id, requestId: id, sessionId: 'sess-1' })
    }

    setApprovalRequest({ command: 'background', description: 'background', requestId: 'other', sessionId: 'sess-2' })
    render(
      <>
        <PendingApprovalStack />
        <input aria-label="Draft" />
      </>
    )
    expect(screen.getAllByRole('button', { name: /Run/ })).toHaveLength(1)
    expect(document.querySelectorAll('[data-slot="card-stack-edge"]')).toHaveLength(1)
    const draft = screen.getByRole('textbox')
    fireEvent.change(draft, { target: { value: 'keep this' } })
    pressEnter({ at: 0, target: draft })
    pressEnter({ at: 1000, target: draft })
    expect(rpc).not.toHaveBeenCalled()

    const answered = () => rpc.mock.calls.filter(([method]) => method === 'approval.respond').map(call => call[1])

    for (const [index, id] of ['a', 'b', 'c'].entries()) {
      const at = (index + 1) * 10_000

      pressEnter({ at })
      expect(answered()).toHaveLength(index)
      expect(document.activeElement).toBe(runButton())
      pressEnter({ at: at + 1000 })
      await waitFor(() => expect(answered()).toHaveLength(index + 1))
      expect(answered()[index]).toEqual({ all: false, choice: 'once', request_id: id, session_id: 'sess-1' })
      await waitFor(() =>
        expect(screen.queryAllByRole('button', { name: /^(Run|Press Enter)/ })).toHaveLength(index === 2 ? 0 : 1)
      )
      // Still held: the next card must not take these.
      pressEnter({ at: at + 2000, repeat: true })
      pressEnter({ at: at + 3000, repeat: true })
      expect(answered()).toHaveLength(index + 1)
    }

    expect(
      sessionApprovalRequests('sess-2')
        .get()
        .map(request => request.requestId)
    ).toEqual(['other'])
    expect((draft as HTMLInputElement).value).toBe('keep this')
  })

  it('answers only the front live server request on each second Enter', async () => {
    const rpc = mockGateway()
    const responses = ['a', 'b', 'c'].map(id => ({ id, respond: liveApproval(`srq-${id}`) }))
    $activeSessionId.set('sess-1')

    for (const { id } of responses) {
      setApprovalRequest({
        command: id,
        description: id,
        requestId: id,
        serverRequestId: `srq-${id}`,
        sessionId: 'sess-1'
      })
    }

    render(<PendingApprovalStack />)

    for (const [index, { id, respond }] of responses.entries()) {
      const at = index * 10_000

      pressEnter({ at })
      expect(respond).not.toHaveBeenCalled()
      pressEnter({ at: at + 1000 })
      await waitFor(() => expect(respond).toHaveBeenCalledExactlyOnceWith({ choice: 'once' }))
      expect(hasOpenServerRequest(`srq-${id}`)).toBe(false)

      for (const next of responses.slice(index + 1)) {
        expect(next.respond).not.toHaveBeenCalled()
        expect(hasOpenServerRequest(`srq-${next.id}`)).toBe(true)
      }

      await waitFor(() =>
        expect(screen.queryAllByRole('button', { name: /Run/ })).toHaveLength(index === responses.length - 1 ? 0 : 1)
      )
    }

    expect(rpc).not.toHaveBeenCalledWith('approval.respond', expect.anything())
    expect($approvalRequest.get()).toBeNull()
  })
})

describe('Enter on a waiting command (F36)', () => {
  /** The message box, a page behind it, and the stack, with the app's own key dispatcher on the window. */
  function renderChat() {
    const typed: string[] = []

    function Chat() {
      useKeybinds({
        archiveSelectedSession: vi.fn(),
        openNewSessionTab: vi.fn(),
        requestGateway: vi.fn(),
        startFreshSession: vi.fn(),
        toggleCommandCenter: vi.fn(),
        toggleSelectedPin: vi.fn()
      })

      const box = useRef<HTMLDivElement>(null)

      useEffect(
        () =>
          onComposerFocusRequest(({ typeChar }) => {
            typed.push(typeChar ?? '')
            box.current!.textContent += typeChar ?? ''
            box.current!.focus()
          }),
        []
      )

      return (
        <div data-slot="composer-root">
          <div contentEditable data-slot={RICH_INPUT_SLOT} data-testid="box" ref={box} suppressContentEditableWarning />
        </div>
      )
    }

    render(
      <MemoryRouter>
        <PendingApprovalStack />
        <Chat />
      </MemoryRouter>
    )

    const box = screen.getByTestId('box')

    return { box, typed }
  }

  /** One key on the focused element, with what a browser does next: a button is clicked by Enter and Space. */
  function key(name: string, at: number, init: KeyboardEventInit = {}) {
    const target = document.activeElement ?? document.body
    const code = { ' ': 'Space', '/': 'Slash' }[name] ?? (name.length === 1 ? `Key${name.toUpperCase()}` : name)
    const down = stamped('keydown', { code, key: name, ...init }, at)
    act(() => void target.dispatchEvent(down))

    if (!down.defaultPrevented && target instanceof HTMLButtonElement && (name === 'Enter' || name === ' ')) {
      fireEvent.click(target)
    }

    if (!init.repeat) {
      act(() => void (document.activeElement ?? document.body).dispatchEvent(stamped('keyup', { key: name }, at + 20)))
    }

    return down
  }

  const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 20)))

  let respond: ReturnType<typeof liveApproval>

  beforeEach(() => {
    mockGateway()
    respond = liveApproval()
    setRequest('rm -rf build', undefined, { requestId: 'apr-1', serverRequestId: 'srq-approval' })
  })

  it.each([
    ['the empty message box', true],
    ['the page', false]
  ])('selects Run from %s and says so, and a second Enter runs the command once', async (_from, fromBox) => {
    const { box } = renderChat()

    if (fromBox) {
      act(() => box.focus())
    }

    key('Enter', 0)
    await settle()
    expect(respond).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(runButton())
    expect(runButton().textContent).toBe('Press Enter again to run')

    key('Enter', 700)
    await waitFor(() => expect(respond).toHaveBeenCalledExactlyOnceWith({ choice: 'once' }))
    await waitFor(() => expect(document.activeElement).toBe(box))

    key('Enter', 2000)
    await settle()
    expect(respond).toHaveBeenCalledTimes(1)
  })

  it('does not take focus when it appears', () => {
    const { box } = renderChat()

    act(() => box.focus())
    act(() => setRequest('second', undefined, { requestId: 'apr-2' }))
    expect(document.activeElement).toBe(box)
    expect(runButton().textContent).toContain('Run')
  })

  it('never runs on a held Enter, however long', async () => {
    renderChat()
    key('Enter', 0)

    for (let at = 500; at < 5000; at += 500) {
      key('Enter', at, { repeat: true })
    }

    // Released and pressed again at once: still the same burst.
    key('Enter', 4700)
    await settle()
    expect(respond).not.toHaveBeenCalled()
  })

  it('does not count presses that follow each other quickly', async () => {
    renderChat()

    for (const at of [0, 200, 400, 600, 800]) {
      key('Enter', at)
    }

    await settle()
    expect(respond).not.toHaveBeenCalled()
    key('Enter', 1400)
    await waitFor(() => expect(respond).toHaveBeenCalledTimes(1))
  })

  it.each([{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }])(
    'does not run on Enter with %o',
    async modifier => {
      renderChat()
      key('Enter', 0)
      key('Enter', 1000, modifier)
      await settle()
      expect(respond).not.toHaveBeenCalled()
    }
  )

  it.each(['h', ' ', 'X', '/'])('sends %j typed on the selected Run to the message box', async letter => {
    const { box, typed } = renderChat()
    act(() => box.focus())
    key('Enter', 0)
    key(letter, 700, { shiftKey: letter === 'X' })
    key('i', 750)

    expect(typed[0]).toBe(letter)
    expect(document.activeElement).toBe(box)
    // A box with text sends on Enter; the card is left alone.
    expect(key('Enter', 2000).defaultPrevented).toBe(false)
    await settle()
    expect(respond).not.toHaveBeenCalled()
    expect(runButton().textContent).toContain('Run')
  })

  it.each(['text', 'files'])('leaves the card alone when the message box holds %s', async what => {
    const { box } = renderChat()

    if (what === 'text') {
      box.textContent = 'hello'
    } else {
      const files = document.createElement('div')
      files.dataset.slot = 'composer-attachments'
      box.parentElement!.append(files)
    }

    act(() => box.focus())
    expect(key('Enter', 0).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(box)
    expect(key('Enter', 1000).defaultPrevented).toBe(false)
    await settle()
    expect(respond).not.toHaveBeenCalled()
  })

  it('leaves the card alone while an input method is composing', async () => {
    const { box } = renderChat()
    act(() => box.focus())
    key('Enter', 0, { isComposing: true })
    expect(document.activeElement).toBe(box)
    key('Enter', 1000, { isComposing: true })
    await settle()
    expect(respond).not.toHaveBeenCalled()
  })

  it.each([
    ['focus moved to the message box and back', (box: HTMLElement) => (box.focus(), runButton().focus())],
    // Leaving the window blurs the focused element, which stays the active one.
    ['the window lost focus', () => fireEvent.blur(runButton())]
  ])('starts over when %s', async (_why, leave) => {
    const { box } = renderChat()
    key('Enter', 0)
    act(() => void leave(box))
    expect(runButton().textContent).toContain('Run')

    key('Enter', 2000)
    await settle()
    expect(respond).not.toHaveBeenCalled()
    key('Enter', 3000)
    await waitFor(() => expect(respond).toHaveBeenCalledTimes(1))
  })

  it('does not run the next card when the selected one is answered elsewhere', async () => {
    const next = liveApproval('srq-next')
    setApprovalRequest({
      command: 'rm -rf dist',
      description: 'd',
      requestId: 'apr-2',
      serverRequestId: 'srq-next',
      sessionId: 'sess-1'
    })
    renderChat()
    key('Enter', 0)
    act(() => clearApprovalRequest('sess-1', 'apr-1'))
    key('Enter', 2000)
    await settle()
    expect(respond).not.toHaveBeenCalled()
    expect(next).not.toHaveBeenCalled()
  })

  it('starts over when the selected card shows another command', async () => {
    const rpc = mockGateway()
    clearAllPrompts()
    // Requests without an id share one card, so its Run button keeps the focus.
    setRequest('ls')
    renderChat()
    key('Enter', 0)
    const button = runButton()
    act(() => setRequest('rm -rf /'))
    expect(screen.getByText('rm -rf /')).toBeTruthy()
    expect(runButton()).toBe(button)
    expect(button.textContent).toContain('Run')

    key('Enter', 2000)
    await settle()
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each(['Enter', ' '])('takes Tab as the first press: %j then runs the command', async pressed => {
    renderChat()
    act(() => runButton().focus())
    fireEvent(runButton(), stamped('keyup', { key: 'Tab' }, 0))
    expect(runButton().textContent).toContain('Run')
    key(pressed, 200)
    await settle()
    expect(respond).not.toHaveBeenCalled()
    key('Enter', 1000)
    await waitFor(() => expect(respond).toHaveBeenCalledExactlyOnceWith({ choice: 'once' }))
  })

  it('denies with Escape from the message box and from the selected Run', async () => {
    const { box } = renderChat()
    key('Enter', 0)
    key('Escape', 100)
    await waitFor(() => expect(respond).toHaveBeenCalledExactlyOnceWith({ choice: 'deny' }))
    await waitFor(() => expect(document.activeElement).toBe(box))

    const second = liveApproval('srq-2')
    act(() => setRequest('ls', undefined, { requestId: 'apr-2', serverRequestId: 'srq-2' }))
    key('Escape', 1000)
    await waitFor(() => expect(second).toHaveBeenCalledExactlyOnceWith({ choice: 'deny' }))
  })

  it('runs at once on a click, before or after the first Enter', async () => {
    renderChat()
    key('Enter', 0)
    fireEvent.click(runButton())
    await waitFor(() => expect(respond).toHaveBeenCalledExactlyOnceWith({ choice: 'once' }))
  })
})

describe('folder and site approval cards', () => {
  function setAccess(extra: Partial<ApprovalRequest> = {}) {
    $activeSessionId.set('sess-1')
    setApprovalRequest({
      choices: ['once', 'always', 'deny'],
      command: '',
      description: 'Allow read and write access to C:\\Users\\me\\docs',
      kind: 'access',
      requestId: 'sandbox-card-1',
      risk: 'The agent can change and delete files in this folder.',
      serverRequestId: 'srq-approval',
      sessionId: 'sess-1',
      target: { access: 'read_write', path: 'C:\\Users\\me\\docs' },
      ...extra
    })
  }

  function setSite(extra: Partial<ApprovalRequest> = {}) {
    $activeSessionId.set('sess-1')
    setApprovalRequest({
      choices: ['once', 'always', 'deny'],
      command: '',
      description: 'Allow the sandbox to reach example.com',
      kind: 'network',
      requestId: 'sandbox-card-2',
      risk: 'Any program in the sandbox, http and https.',
      serverRequestId: 'srq-approval',
      sessionId: 'sess-1',
      target: { host: 'example.com' },
      ...extra
    })
  }

  const reasonField = () => screen.getByRole('textbox', { name: 'Reason for denying' }) as HTMLInputElement

  it('renders a folder card: the folder, its access level, the risk line; Deny / Always allow… / Allow', async () => {
    setAccess()
    const { container } = render(<PendingApprovalStack />)

    expect(screen.getByText('Folder access')).toBeTruthy()
    expect(screen.getByText('C:\\Users\\me\\docs')).toBeTruthy()
    expect(screen.getByText(/Read and write/)).toBeTruthy()
    expect(screen.getByText('The agent can change and delete files in this folder.')).toBeTruthy()
    expect(screen.getAllByRole('button').map(button => button.textContent?.replace('↵', '').trim())).toEqual([
      'Deny',
      'Always allow…',
      'Allow'
    ])
    expect(screen.queryByText(/Command/)).toBeNull()
    expect(container.querySelector('pre')).toBeNull()
    expect(container.querySelector('[data-approval-kind="access"] .codicon-folder')).not.toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()

    fireEvent.pointerMove(screen.getByRole('button', { name: /^Allow/ }), { pointerType: 'mouse' })
    expect((await screen.findByRole('tooltip')).textContent).toContain('Until the sandbox is switched off')
  })

  it('never puts the bidirectional control characters of a site name on screen as they came', () => {
    // U+202E makes the text after it read right to left, so the name on the card would differ
    // from the host the answer is for. A card's fields come through approvalKindFields.
    setSite(approvalKindFields({ host: 'evil.example\u202Emoc.buhtig', kind: 'network' }))
    const { container } = render(<PendingApprovalStack />)
    const shown = container.querySelector('[data-slot="tool-approval-target"]')?.textContent

    expect(shown).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/)
    expect(shown).toContain('evil.example\\u202emoc.buhtig')
  })

  it('offers no Allow on a folder card whose request names no folder', () => {
    // A card that names nothing to allow must not be answerable with a grant: such a request
    // is refused and never parked.
    setAccess({ risk: undefined, target: undefined })
    render(<PendingApprovalStack />)

    expect(sessionApprovalRequests('sess-1').get()).toEqual([])
    expect(screen.queryByRole('button', { name: /^Allow/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Always allow…' })).toBeNull()
  })

  it('never shows "dangerous command" on a folder card', () => {
    // "dangerous command" is the handler's stand-in description for a command that has none.
    setAccess({ description: 'dangerous command', risk: undefined, target: undefined })
    render(<PendingApprovalStack />)

    expect(screen.queryByText('dangerous command')).toBeNull()
  })

  it.each([
    ['a folder', () => setAccess(approvalKindFields({ access: 'read', kind: 'access', path: '/srv/Project  Files' }))],
    ['a site', () => setSite(approvalKindFields({ host: 'example.com', kind: 'network', label: 'Web  search' }))]
  ])('draws %s with its spaces as they are, on the card and in the Always allow dialog', async (_name, park) => {
    // Ordinary text joins a run of spaces into one, and "/srv/Project  Files" would read as
    // "/srv/Project Files", which is another folder.
    park()
    const { container } = render(<PendingApprovalStack />)
    const name = /Project {2}Files|Web {2}search/

    // The white-space values that draw every space of a text.
    const keepsSpaces = /^(pre|pre-wrap|break-spaces)$/

    const drawnAsWritten = (root: ParentNode) =>
      Array.from(root.querySelectorAll('[data-slot="tool-approval-target"] *'))
        .filter(element => name.test(element.textContent ?? '') && !element.children.length)
        .map(element => keepsSpaces.test(getComputedStyle(element).whiteSpace))

    expect(drawnAsWritten(container)).toEqual([true])

    fireEvent.click(screen.getByRole('button', { name: 'Always allow…' }))

    expect(drawnAsWritten(await screen.findByRole('dialog'))).toEqual([true])
  })

  it('names a read-only folder as read only', () => {
    setAccess({ target: { access: 'read', path: 'C:\\Users\\me\\docs' } })
    render(<PendingApprovalStack />)

    expect(screen.getByText(/Read only/)).toBeTruthy()
    expect(screen.queryByText(/Read and write/)).toBeNull()
  })

  it('hides the turn activity row for a folder card and shows it for a command', () => {
    setAccess()
    const { container, unmount } = render(<PendingApprovalStack />)

    expect(container.querySelector('[data-approval-activity]')).toBeNull()
    unmount()

    setRequest('rm -rf /tmp/x', undefined, { requestId: 'apr-cmd' })
    const second = render(<PendingApprovalStack />)
    expect(second.container.querySelector('[data-approval-activity]')).not.toBeNull()
  })

  it('renders a site card: the host and the risk line', () => {
    setSite()
    const { container } = render(<PendingApprovalStack />)

    expect(screen.getByText('Website access')).toBeTruthy()
    expect(screen.getByText('example.com')).toBeTruthy()
    expect(screen.getByText('Any program in the sandbox, http and https.')).toBeTruthy()
    expect(container.querySelector('.codicon-globe')).not.toBeNull()
    expect(container.querySelector('.codicon-terminal')).toBeNull()
  })

  it('names a site by its label when the request carries one', () => {
    setSite({ target: { host: 'api.keenable.ai', label: 'Web search (api.keenable.ai)' } })
    render(<PendingApprovalStack />)

    expect(screen.getByText('Web search (api.keenable.ai)')).toBeTruthy()
  })

  it('answers Allow with {choice: "once"}', async () => {
    mockGateway()
    const respond = liveApproval()
    setSite()
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /^Allow/ }))
    await waitFor(() => expect(respond).toHaveBeenCalledWith({ choice: 'once' }))
  })

  it('Deny opens a reason field; Enter sends the reason with {choice: "deny"}', async () => {
    mockGateway()
    const respond = liveApproval()
    setSite()
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /^Deny$/ }))
    expect(respond).not.toHaveBeenCalled()
    const field = reasonField()
    expect(document.activeElement).toBe(field)
    expect(field.placeholder).toBe('Tell Hermes why (optional)')
    expect(field.maxLength).toBe(500)
    // While the field is open the card offers Cancel and Deny only.
    expect(screen.getAllByRole('button').map(button => button.textContent?.replace('↵', '').trim())).toEqual([
      'Cancel',
      'Deny'
    ])

    fireEvent.change(field, { target: { value: '  Not this site  ' } })
    fireEvent.submit(field.closest('form')!)

    await waitFor(() => expect(respond).toHaveBeenCalledWith({ choice: 'deny', reason: 'Not this site' }))
    await waitFor(() => expect(sessionApprovalRequests('sess-1').get()).toEqual([]))
  })

  it('sends no reason when the field is left empty', async () => {
    mockGateway()
    const respond = liveApproval()
    setAccess()
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /^Deny$/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Deny/ }))

    await waitFor(() => expect(respond).toHaveBeenCalledWith({ choice: 'deny' }))
  })

  it('Escape in the reason field cancels: nothing is sent and the card is back', async () => {
    mockGateway()
    const respond = liveApproval()
    setAccess()
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /^Deny$/ }))
    fireEvent.change(reasonField(), { target: { value: 'draft' } })
    fireEvent.keyDown(reasonField(), { key: 'Escape' })

    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: /^Allow/ })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Deny$/ })))
    expect(respond).not.toHaveBeenCalled()
    expect(sessionApprovalRequests('sess-1').get()).toHaveLength(1)
  })

  it('the stack’s Escape opens the reason field, Escape closes it, Enter then denies', async () => {
    mockGateway()
    const respond = liveApproval()
    setSite()
    render(<PendingApprovalStack />)

    act(() => {
      handleApprovalKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    releaseApprovalKey()
    expect(reasonField()).toBeTruthy()
    expect(respond).not.toHaveBeenCalled()

    // Focus left the field: the stack's keys act on Cancel and Deny.
    act(() => reasonField().blur())
    act(() => {
      handleApprovalKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    releaseApprovalKey()
    expect(screen.queryByRole('textbox')).toBeNull()

    act(() => {
      handleApprovalKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    releaseApprovalKey()
    act(() => reasonField().blur())
    act(() => {
      handleApprovalKey(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    })

    await waitFor(() => expect(respond).toHaveBeenCalledWith({ choice: 'deny' }))
  })

  describe('the Enter key', () => {
    /** One Enter keydown that starts on `target`, as the app's key handler sees it. */
    function pressEnterOn(target: Element) {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' })
      const listener = (keydown: Event) => handleApprovalKey(keydown as KeyboardEvent)

      target.addEventListener('keydown', listener)
      act(() => {
        fireEvent(target, event)
      })
      target.removeEventListener('keydown', listener)
      releaseApprovalKey()

      return event
    }

    const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 300)))

    it.each([
      ['a folder card', setAccess],
      ['a site card', setSite]
    ])('sends no answer for %s when Enter starts in an empty composer or on the page', async (_name, park) => {
      // The card can outlive its turn: an Enter meant for something else must not allow anything.
      mockGateway()
      const respond = liveApproval()
      park()

      const { container } = render(
        <>
          <PendingApprovalStack />
          <div data-slot={RICH_INPUT_SLOT} data-testid="composer" />
        </>
      )

      pressEnterOn(screen.getByTestId('composer'))
      pressEnterOn(container)
      await settle()

      expect(respond).not.toHaveBeenCalled()
      expect(sessionApprovalRequests('sess-1').get()).toHaveLength(1)
    })

    it('answers neither a folder card in front nor a command card behind it', async () => {
      mockGateway()
      const folder = liveApproval()
      const command = liveApproval('srq-command')
      setAccess()
      setApprovalRequest({
        command: 'rm -rf build',
        description: 'd',
        requestId: 'cmd',
        serverRequestId: 'srq-command',
        sessionId: 'sess-1'
      })
      const { container } = render(<PendingApprovalStack />)

      pressEnterOn(container)
      await settle()

      expect(folder).not.toHaveBeenCalled()
      expect(command).not.toHaveBeenCalled()
      expect(sessionApprovalRequests('sess-1').get()).toHaveLength(2)
    })

    it('still allows when Enter is pressed on the focused Allow button', async () => {
      mockGateway()
      const respond = liveApproval()
      setSite()
      render(<PendingApprovalStack />)
      const allow = screen.getByRole('button', { name: /^Allow/ })

      allow.focus()

      // A browser presses the focused button on Enter unless a handler took the key.
      if (!pressEnterOn(allow).defaultPrevented) {
        fireEvent.click(allow)
      }

      await waitFor(() => expect(respond).toHaveBeenCalledWith({ choice: 'once' }))
      expect(respond).toHaveBeenCalledTimes(1)
    })

    it('still denies with Escape and then Enter in the reason form', async () => {
      mockGateway()
      const respond = liveApproval()
      setAccess()
      render(<PendingApprovalStack />)

      act(() => {
        handleApprovalKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      })
      releaseApprovalKey()

      // A browser submits the form on Enter in its text field unless a handler took the key.
      if (!pressEnterOn(reasonField()).defaultPrevented) {
        fireEvent.submit(reasonField().closest('form')!)
      }

      await waitFor(() => expect(respond).toHaveBeenCalledWith({ choice: 'deny' }))
    })
  })

  it('carries the reason on the approval.respond fallback of a restored card', async () => {
    const rpc = mockGateway()
    setAccess({ serverRequestId: undefined })
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: /^Deny$/ }))
    fireEvent.change(reasonField(), { target: { value: 'Private' } })
    fireEvent.submit(reasonField().closest('form')!)

    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'approval.respond',
        { all: false, choice: 'deny', reason: 'Private', request_id: 'sandbox-card-1', session_id: 'sess-1' },
        APPROVAL_RESPOND_REQUEST_TIMEOUT_MS,
        undefined
      )
    )
  })

  it('never offers a per-session allow, and drops Always allow… when the request does not list it', () => {
    setSite({ choices: ['once', 'session', 'always', 'deny'] })
    const { unmount } = render(<PendingApprovalStack />)

    expect(screen.queryByText(/session/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /More approval options/ })).toBeNull()
    unmount()
    clearAllPrompts()

    setSite({ choices: ['once', 'deny'] })
    render(<PendingApprovalStack />)

    expect(screen.queryByRole('button', { name: 'Always allow…' })).toBeNull()
    expect(screen.getByRole('button', { name: /^Allow/ })).toBeTruthy()
  })

  it('confirms Always allow with folder copy, no command block and no config.yaml claim', async () => {
    mockGateway()
    const respond = liveApproval()
    setAccess()
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: 'Always allow…' }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Always allow this folder?')
    expect(dialog.textContent).toContain('profile’s sandbox')
    expect(dialog.textContent).not.toMatch(/config\.yaml|command/i)
    expect(dialog.querySelector('pre')).toBeNull()
    expect(respond).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }))
    await waitFor(() => expect(respond).toHaveBeenCalledWith({ choice: 'always' }))
  })

  it('titles the site confirm with site copy', async () => {
    mockGateway()
    liveApproval()
    setSite()
    render(<PendingApprovalStack />)

    fireEvent.click(screen.getByRole('button', { name: 'Always allow…' }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Always allow this site?')
    expect(dialog.textContent).toContain('allowed sites')
    expect(dialog.textContent).toContain('example.com')
  })
})
