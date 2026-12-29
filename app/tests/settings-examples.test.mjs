import assert from 'node:assert/strict'
import { settingsExample } from '../src/settings-example-choice.js'
for(const aspect of ['landscape','broad','square','wide'])for(const preset of ['quick','standard','detailed']){
 const fixed=settingsExample({aspect,preset,seed_mode:'fixed'},1)
 assert.equal(fixed.seed,42)
 assert.equal(fixed.id,`${aspect}-${preset}-0`)
 const random=settingsExample({aspect,preset,seed_mode:'random'},1)
 assert.equal(random.seed,314159)
 assert.notEqual(random.id,fixed.id)
 assert.equal(settingsExample({aspect,preset,seed_mode:'random'},2).id,fixed.id)
}
assert.deepEqual(settingsExample({aspect:'broad',preset:'detailed'}).size,[1248,832])
assert.equal(settingsExample({preset:'detailed'}).steps,8)
console.log('Real generation sample mapping: fixed seeds, random variants, all 24 combinations passed')
