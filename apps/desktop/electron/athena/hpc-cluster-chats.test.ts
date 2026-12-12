// F26 slice 16: a chat whose HPC request reached the cluster is marked, the mark outlives a restart, and deleting
// the chat removes it.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { HPC_CLUSTER_CHATS_FILE, hpcClusterChatKey, HpcClusterChats, MAX_CLUSTER_CHATS } from './hpc-cluster-chats'

let athenaDir: string

beforeEach(() => {
  athenaDir = mkdtempSync(path.join(tmpdir(), 'hcc-'))
})

afterEach(() => {
  rmSync(athenaDir, { force: true, recursive: true })
})

describe('HpcClusterChats', () => {
  test('marks a chat once, keeps it across a restart, and forgets it when the chat is deleted', () => {
    const chats = new HpcClusterChats(athenaDir)

    expect(chats.mark('chat-1')).toBe(true)
    expect(chats.mark('chat-1')).toBe(false)
    expect(chats.mark('chat-2')).toBe(true)

    const again = new HpcClusterChats(athenaDir) // a restart: read from the file

    expect(again.list()).toEqual([hpcClusterChatKey('chat-1'), hpcClusterChatKey('chat-2')])
    expect(again.has('chat-1')).toBe(true)
    expect(again.which(['chat-2', 'chat-3', 7])).toEqual(['chat-2'])
    expect(again.forget('chat-1')).toBe(true)
    expect(new HpcClusterChats(athenaDir).list()).toEqual([hpcClusterChatKey('chat-2')])
    // The chat's id is in no file: its key is.
    expect(readFileSync(path.join(athenaDir, HPC_CLUSTER_CHATS_FILE), 'utf8')).not.toContain('chat-2')
    expect(statSync(path.join(athenaDir, HPC_CLUSTER_CHATS_FILE)).mode & 0o777).toBe(0o600)
  })

  test('a request with no chat marks nothing, and a file that cannot be read is no mark', () => {
    const chats = new HpcClusterChats(athenaDir)

    expect(chats.mark(null)).toBe(false)
    expect(chats.mark('')).toBe(false)
    expect(chats.mark(7)).toBe(false)
    writeFileSync(path.join(athenaDir, HPC_CLUSTER_CHATS_FILE), '{')
    expect(new HpcClusterChats(athenaDir).list()).toEqual([])
  })

  test('keeps the newest chats when there are too many', () => {
    const chats = new HpcClusterChats(athenaDir)

    for (let n = 0; n < MAX_CLUSTER_CHATS + 2; n += 1) {
      ;(chats as unknown as { chats: string[] }).chats = (chats.list() as string[])
        .concat(hpcClusterChatKey(`c${n}`))
        .slice(-MAX_CLUSTER_CHATS)
    }

    chats.mark('newest')
    const kept = new HpcClusterChats(athenaDir).list()

    expect(kept).toHaveLength(MAX_CLUSTER_CHATS)
    expect(kept.at(-1)).toBe(hpcClusterChatKey('newest'))
    expect(kept).not.toContain(hpcClusterChatKey('c0'))
  })

  test.each([
    ['run', true, true],
    ['files', false, true],
    ['session', false, true],
    ['status', true, true],
    ['status', false, false],
    ['ask_first', true, false],
    ['cancel_ask', true, false],
    ['model_refused', true, false],
    ['forget_chat', true, false]
  ])('%s while signed in %s reaches the cluster: %s', (op, signedIn, expected) => {
    expect(HpcClusterChats.reachesCluster(op, signedIn)).toBe(expected)
  })
})

test("a chat's key is the plugin's (athena cluster_chats.cluster_chat_key)", () => {
  expect(hpcClusterChatKey('chat-1')).toBe('66e2a0a689051b17eda900fcfef8309e')
})
