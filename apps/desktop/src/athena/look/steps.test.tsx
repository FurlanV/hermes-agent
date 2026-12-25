// F37: the line for a run of steps in a chat: a mark that says how it stands, and plain words for what was done.
import type { ThreadMessage } from '@assistant-ui/react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { stubThreadEnvironment, stubThreadViewportSize, ThreadRuntime } from '@/components/assistant-ui/test-utils'
import { Thread } from '@/components/assistant-ui/thread'
import { summarizeToolRun, type ToolCallLike } from '@/components/assistant-ui/tool/run-summary'
import { setRuntimeI18nLocale } from '@/i18n/runtime'

import { setAthenaBrandForTests } from '../brand-text'
import { $clientConfig } from '../managed/client-config'

import { lookConfig } from './look-fixture'

stubThreadEnvironment()
stubThreadViewportSize()

beforeEach(() => setAthenaBrandForTests(true))

afterEach(() => {
  cleanup()
  setAthenaBrandForTests(null)
  setRuntimeI18nLocale('en')
  $clientConfig.set(null)
})

const tool = (toolName: string, args: object = {}, result: unknown = {}) =>
  ({ args, result, toolCallId: `${toolName}-${JSON.stringify(args)}`, toolName }) as ToolCallLike

const read = (path: string) => tool('read_file', { path }, { content: '' })
const command = (text: string, result: object = { exit_code: 0 }) => tool('terminal', { command: text }, result)

describe('the words', () => {
  const steps = [read('a.vcf'), read('b.vcf'), tool('execute_code', { code: 'print(1)' })]

  test('files that were only read are read, the agent`s Python is a script, and the last two are joined by "and"', () => {
    expect(summarizeToolRun(steps, false)).toBe('Read 2 files and ran 1 script')
    expect(summarizeToolRun([read('a.vcf'), read('b.vcf'), command('ls'), command('pwd')], false)).toBe(
      'Read 2 files and ran 2 commands'
    )
  })

  test('a search stays "explored"', () => {
    expect(summarizeToolRun([tool('search_files', { query: 'x' }), read('a.vcf'), command('ls')], false)).toBe(
      'Explored 2 files and ran 1 command'
    )
  })

  test('Hermes`s words with the look off, in a stock build and in another language', () => {
    const hermes = 'Explored 2 files, ran 1 command'

    $clientConfig.set(lookConfig('off'))
    expect(summarizeToolRun(steps, false)).toBe(hermes)

    $clientConfig.set(null)
    setAthenaBrandForTests(false)
    expect(summarizeToolRun(steps, false)).toBe(hermes)

    setAthenaBrandForTests(true)
    setRuntimeI18nLocale('de')
    expect(summarizeToolRun(steps, false)).not.toMatch(/ and |Read|script/)
  })
})

describe('the mark', () => {
  const show = (calls: ToolCallLike[]) => {
    const message = {
      content: calls.map(call => ({ ...call, argsText: JSON.stringify(call.args), type: 'tool-call' })),
      createdAt: new Date('2026-12-23T12:00:00Z'),
      id: 'a1',
      metadata: { custom: {}, steps: [], unstable_annotations: [], unstable_data: [], unstable_state: null },
      role: 'assistant',
      status: { reason: 'stop', type: 'complete' }
    } as unknown as ThreadMessage

    render(
      <ThreadRuntime messages={[message]}>
        <Thread />
      </ThreadRuntime>
    )

    return document.querySelector('[data-slot="athena-step-mark"] svg')?.getAttribute('class')
  }

  test('a check for a run that is done, and a warning for one with a step that failed', () => {
    expect(show([read('a.vcf'), command('ls')])).toContain('tabler-icon-check')
    cleanup()
    expect(show([read('a.vcf'), command('ls', { error: 'It was stopped.', success: false })])).toContain(
      'tabler-icon-alert-triangle'
    )
  })

  test('none with the look off', () => {
    $clientConfig.set(lookConfig('off'))
    expect(show([read('a.vcf'), command('ls')])).toBeUndefined()
  })
})
