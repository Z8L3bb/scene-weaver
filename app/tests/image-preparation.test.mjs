import test from 'node:test'
import assert from 'node:assert/strict'
import { dialogueKeywords, preparationState, advanceFormation } from '../src/image-preparation.js'

test('immediate dialogue words come from confirmed input and leave excluded subjects out', () => {
  const text = '森林中的茶室，晨光落在原木地板上。不要人物、水印和文字'
  const words = dialogueKeywords(text)
  assert.ok(words.includes('森林') && words.includes('茶室'))
  assert.ok(words.length >= 4 && words.length <= 6)
  assert.ok(words.every(word => text.includes(word)))
  assert.ok(!words.some(word => ['人物', '水印', '文字'].includes(word)))
  assert.deepEqual(dialogueKeywords(''), ['构思画面'])
})

test('unknown compilation duration cannot finish glyph formation before real noise is ready', () => {
  const task = { status: 'running', version_id: 'v-test', phase: 'compiling_prompt' }
  const state = preparationState(task, { keywords: [] })
  let level = 0
  for (let i = 0; i < 3000; i++) level = advanceFormation(level, state.level, 100)
  assert.ok(level <= .36 && level > .35)
  assert.equal(state.key, 'compiling')
  const ready = preparationState(task, { keywords: [{ text_zh: '茶室' }] }, true)
  assert.equal(ready.level, 1)
  for (let i = 0; i < 30; i++) level = advanceFormation(level, ready.level, 100)
  assert.ok(level > .995)
})

test('queued GPU and loaded model are distinct preparation milestones', () => {
  const keywords = { keywords: [{ text_zh: '茶室' }] }
  assert.equal(preparationState({ status: 'queued', queue_position: 2 }, {}).key, 'queued')
  const waiting = preparationState({ phase: 'waiting_gpu' }, keywords)
  const loading = preparationState({ phase: 'model_running' }, keywords)
  assert.equal(waiting.key, 'waiting_gpu')
  assert.ok(waiting.level < loading.level && loading.level < 1)
})
