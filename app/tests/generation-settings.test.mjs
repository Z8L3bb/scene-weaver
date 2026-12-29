import assert from 'node:assert/strict'
import { normalizeGeneration, settingsFromVersion, generationPreview } from '../src/generation-settings.js'

assert.deepEqual(normalizeGeneration({ preset: 'bad', aspect: 'bad', seed_mode: 'bad', seed: -1 }), { preset: 'standard', aspect: 'landscape', seed_mode: 'random', seed: 42 })
const restored = settingsFromVersion({ generation: { preset: 'quick', aspect: 'square' }, params: { steps: 40, width: 1280, height: 720, seed: 4294967295 } })
assert.deepEqual(restored, { preset: 'detailed', aspect: 'wide', seed_mode: 'fixed', seed: 4294967295 })
const fixed = { seed_mode: 'fixed', seed: 7 }
assert.equal(generationPreview(fixed, 0), generationPreview(fixed, 8))
assert.notEqual(generationPreview({ seed_mode: 'random' }, 0), generationPreview({ seed_mode: 'random' }, 1))
assert.notEqual(generationPreview({ preset: 'quick' }), generationPreview({ preset: 'detailed' }))
assert.notEqual(generationPreview({ aspect: 'square' }), generationPreview({ aspect: 'wide' }))
console.log('generation settings: restoration, fixed/random previews and parameter illustrations passed')

assert.equal(normalizeGeneration({aspect:'square'}).aspect,'square')
assert.equal(settingsFromVersion({params:{width:1248,height:832,steps:4,seed:7}}).aspect,'broad')
