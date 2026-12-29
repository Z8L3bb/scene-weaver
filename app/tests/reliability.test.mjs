import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchJson } from '../src/api-client.js'
import { readSubmission, rememberSubmission, forgetSubmission, uncertainSubmission } from '../src/task-submission.js'

test('JSON client times out stalled transport and stalled response bodies', async () => {
  const original = globalThis.fetch
  try {
    for (const bodyStalls of [false, true]) {
      globalThis.fetch = async (_, { signal }) => {
        const stalled = () => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }))
        return bodyStalls ? { ok: true, status: 200, json: stalled } : stalled()
      }
      await assert.rejects(fetchJson('', '/test', { timeoutMs: 10 }), { name: 'TimeoutError' })
    }
  } finally { globalThis.fetch = original }
})
test('JSON client preserves HTTP errors, invalid body status, and explicit cancellation', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => ({ ok: false, status: 409, json: async () => ({ detail: 'conflict' }) })
    await assert.rejects(fetchJson('', '/test'), { status: 409, message: 'conflict' })
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => { throw new SyntaxError() } })
    await assert.rejects(fetchJson('', '/test'), { status: 503 })
    globalThis.fetch = async (_, { signal }) => { signal.throwIfAborted() }
    const controller = new AbortController(); controller.abort()
    await assert.rejects(fetchJson('', '/test', { signal: controller.signal }), { name: 'AbortError' })
  } finally { globalThis.fetch = original }
})
test('submission recovery keeps request identity and protects a newer tab submission', () => {
  const original = globalThis.localStorage, data = new Map()
  globalThis.localStorage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }
  try {
    const first = rememberSubmission('base', 'job', '/jobs/job/image', { generation: { seed_mode: 'random' } }, 'image')
    assert.deepEqual(readSubmission('base', 'job'), first)
    assert.equal(readSubmission('other-base', 'job'), null)
    const second = rememberSubmission('base', 'job', '/jobs/job/image', {}, 'image')
    forgetSubmission('base', first)
    assert.deepEqual(readSubmission('base', 'job'), second)
    forgetSubmission('base', second)
    assert.equal(readSubmission('base', 'job'), null)
    for (const status of [undefined, 408, 429, 500, 503]) assert.equal(uncertainSubmission({ status }), true)
    for (const status of [400, 404, 409, 422]) assert.equal(uncertainSubmission({ status }), false)
  } finally { globalThis.localStorage = original }
})
