import test from 'node:test'
import assert from 'node:assert/strict'
import {performanceProfile,AdaptiveResolution} from '../src/device-performance.js'
import {readSceneBytes,downloadLabel} from '../src/scene-download.js'
test('phone load budget reduces preview and pixel work without treating narrow mouse screens as phones',()=>{
 const phone=performanceProfile({coarse:true,width:390});assert.equal(phone.previewRadius,1);assert.equal(phone.previewDetail,1);assert.equal(phone.portalDuration,900);assert.equal(phone.scenePixels,1200000)
 assert.equal(performanceProfile({width:390,coarse:false}).limited,false)
 assert.equal(performanceProfile({saveData:true}).coverMotion,false)
})
test('adaptive rendering requires sustained pressure and recovers slowly',()=>{
 const budget=new AdaptiveResolution(.75)
 for(let i=0;i<17;i++)assert.equal(budget.sample(70),null)
 assert.ok(budget.sample(70)<.75)
 for(let i=0;i<90;i++)budget.sample(70)
 assert.equal(budget.scale,.5)
 for(let i=0;i<89;i++)assert.equal(budget.sample(10),null)
 assert.ok(budget.sample(10)>.5);assert.ok(budget.scale<=.75)
 budget.reset(1);assert.equal(budget.scale,1)
})
function response(chunks,length){return new Response(new ReadableStream({start(controller){for(const chunk of chunks)controller.enqueue(new Uint8Array(chunk));controller.close()}}),{headers:length?{'content-length':String(length)}:{}})}
test('scene download preserves bytes and reports actual progress for known and unknown lengths',async()=>{
 for(const length of [undefined,4,2,9]){const progress=[];const bytes=await readSceneBytes(response([[1,2],[3,4]],length),{onProgress:p=>progress.push(p)});assert.deepEqual([...new Uint8Array(bytes)],[1,2,3,4]);assert.deepEqual(progress.at(-1),{loaded:4,total:4})}
 assert.match(downloadLabel({loaded:1048576,total:2097152}),/1.0 \/ 2.0 MiB/)
})
test('cancelled scene streams do not return partial files',async()=>{
 const abort=new AbortController();abort.abort(new DOMException('cancelled','AbortError'))
 await assert.rejects(readSceneBytes(response([[1,2]],2),{signal:abort.signal}),{name:'AbortError'})
})
