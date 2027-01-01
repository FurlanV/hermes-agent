import { afterEach, beforeEach, expect, test } from 'vitest'

import { applyFoldersConfig } from '../folders/folders-fixture'
import { $managedModels } from '../managed/model-policy'

import { modelWords } from './model-words'
import { giveModels } from './start-fixture'

let undo = () => {}

beforeEach(() => {
  undo = applyFoldersConfig({ F39: 'on' })
  giveModels()
})

afterEach(() => undo())

test('a model is named with where it runs, as far as that is known', () => {
  expect(modelWords($managedModels.get(), 'gpt-6-luna')).toBe('GPT-6 Luna, through Athena’s server')
  // Not connected now, so in no list a chat could pick from.
  expect(modelWords($managedModels.get(), 'qwen')).toBe('Qwen 3.8 27B, a local model on the HPC')
})

test('one this role has not has no name', () => {
  expect(modelWords($managedModels.get(), 'retired')).toBeNull()
  expect(modelWords($managedModels.get(), null)).toBeNull()
  expect(modelWords(null, 'gpt-6-luna')).toBeNull()
})
