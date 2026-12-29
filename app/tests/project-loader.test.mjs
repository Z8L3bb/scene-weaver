import test from 'node:test'
import assert from 'node:assert/strict'
import { loadProjectData } from '../src/project-loader.js'

test('ordinary users can open shared scenes without private prompt access', async () => {
  const saved = { permissions: { write: false }, scene_ready: true }
  const result = await loadProjectData(async path => {
    if (path.endsWith('/chat/prompt')) throw Object.assign(new Error('Forbidden'), {status:403})
    return saved
  }, 'showcase', 'https://example.test')
  assert.equal(result.saved, saved)
  assert.deepEqual(result.prompt, {})
})

test('owners still load their authoring prompt', async () => {
  const saved = { permissions: { write: true } }, prompt = { prompt: 'landscape' }
  const result = await loadProjectData(async path => path.endsWith('/state') ? saved : prompt, 'owned', '')
  assert.equal(result.prompt, prompt)
})

test('private project access failures remain errors', async () => {
  await assert.rejects(loadProjectData(async () => { throw Object.assign(new Error('Not found'), {status:404}) }, 'private', ''), {status:404})
})
