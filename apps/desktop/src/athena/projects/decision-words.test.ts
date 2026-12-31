// F39 slice 16: what a decision's card says, which tool call has a card, and the line that "Save to project" starts with.
import { describe, expect, test } from 'vitest'

import { decisionCallOf } from './decision-calls'
import { DECISION_TEXT, reopenedWords, savedWords, TALK_TEXT } from './decision-words'
import { firstSentence, LINE_CHARS } from './save-words'
import { decisionOf } from './work-fixture'

const freed = (count: number) =>
  Array.from({ length: count }, (_, at) => ({ item_id: `w_${at}`, ref: null, title: `Task ${at + 1}` }))

describe('the card says', () => {
  test('what was saved, and what that changed', () => {
    expect(DECISION_TEXT.saved('Keep a copy')).toBe('Decision saved: keep a copy')
    expect(savedWords(decisionOf())).toBe(
      'The ticket is done, the brief is updated, and Count the samples and Plot the counts are unblocked.'
    )
    expect(savedWords(decisionOf({ unblocked: freed(1) }))).toBe(
      'The ticket is done, the brief is updated, and Task 1 is unblocked.'
    )
    expect(savedWords(decisionOf({ unblocked: freed(4) }))).toContain('Task 1 and 3 more are unblocked.')
    expect(savedWords(decisionOf({ brief: 'there', unblocked: [] }))).toBe('The ticket is done and the brief is updated.')
  })

  test('that the brief was not changed, only when there is one', () => {
    expect(savedWords(decisionOf({ brief: 'full', unblocked: [] }))).toMatch(/^The ticket is done\. The brief was not changed/)
    expect(savedWords(decisionOf({ brief: 'off', unblocked: [] }))).toBe('The ticket is done.')
  })

  test('what waits again', () => {
    const words = (count: number, status = 'needs_you') => reopenedWords(decisionOf({ unblocked: freed(count) }), { status })

    expect(words(2)).toBe('The ticket is back in Needs you, and the two tickets behind it wait again.')
    expect(words(1)).toBe('The ticket is back in Needs you, and the ticket behind it waits again.')
    expect(words(12)).toContain('the 12 tickets behind it')
    expect(words(0, 'backlog')).toBe('The ticket is open again.')
  })

  test('above the chat: the ticket, when the chat has another name', () => {
    expect(TALK_TEXT.working(null)).toBe('Working on a ticket.')
    expect(TALK_TEXT.working('Which table?')).toBe('Working on the ticket “Which table?”.')
  })
})

describe('a tool call', () => {
  const decision = { answer: '1', ask: 'a', message: 'm', project: 'p', saved: true, ticket: 'w' }
  const args = { answer: '1', quote: 'keep a copy then' }
  const call = { ...decision, quote: 'keep a copy then' }

  test('of the tool, or of the tool through the gateway’s bridge, has the decision', () => {
    expect(decisionCallOf({ args, result: { decision, ok: true }, toolName: 'project_decide' })).toEqual(call)
    expect(
      decisionCallOf({
        args: { calls: [{ arguments: args, name: 'project_decide' }] },
        result: JSON.stringify({ decision, ok: true }),
        toolName: 'tool_call'
      })
    ).toEqual(call)
  })

  test.each([
    ['refused', { args, result: { ok: false, text: 'Nothing was saved.' }, toolName: 'project_decide' }],
    ['still running', { args, toolName: 'project_decide' }],
    ['not an answer of it', { args, result: 'Error: stopped', toolName: 'project_decide' }],
    ['another tool', { args, result: { decision }, toolName: 'project_tickets' }],
    ['another tool through the bridge', { args: { calls: [{ arguments: args, name: 'x' }] }, result: { decision }, toolName: 'tool_call' }]
  ])('that is %s has none', (_name, part) => {
    expect(decisionCallOf(part)).toBeNull()
  })
})

describe('the first sentence of a message', () => {
  test.each([
    ['We keep a copy. It is read each month.', 'We keep a copy.'],
    ['Version 2.4 is the one we use, for now', 'Version 2.4 is the one we use, for now'],
    ['## What we do\n\nKeep a copy.', 'What we do'],
    ['- **Keep** the `raw` table [here](https://example.org/a.b).', 'Keep the raw table here.'],
    ['```sh\nrm -r out\n```\nThen run it again!', 'Then run it again!'],
    ['```\nonly code', '']
  ])('of %j', (message, sentence) => {
    expect(firstSentence(message)).toBe(sentence)
  })

  test('is no longer than a line may be', () => {
    expect(firstSentence('word '.repeat(300))).toHaveLength(LINE_CHARS)
  })
})
