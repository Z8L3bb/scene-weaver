import test from 'node:test'
import assert from 'node:assert/strict'
import {unfoldPortalScene} from '../src/portal-scene-entry.js'
import {RESTORE_END,SPLASH_BEGIN,SCREEN_FILLED,PORTAL_ENTRY_DURATION,portalSceneMotion,sourceRect,portalOpeningShape} from '../src/portal-entry-motion.js'
import {FIRST_ARRIVAL,SPLASH_START} from '../src/gaussian-handoff.js'
test('restore full image before splashing, and cover screen before scene formation',()=>{
  assert.ok(RESTORE_END<SPLASH_BEGIN)
  assert.equal(portalSceneMotion(RESTORE_END).expansion,0)
  assert.equal(portalSceneMotion(SPLASH_BEGIN).time,SPLASH_START)
  assert.equal(portalSceneMotion(SCREEN_FILLED).expansion,1)
  assert.ok(portalSceneMotion(SCREEN_FILLED).time<FIRST_ARRIVAL)
  assert.equal(portalSceneMotion(PORTAL_ENTRY_DURATION).fade,1)
  for(const time of [0,RESTORE_END,SCREEN_FILLED]){
    assert.equal(portalSceneMotion(time).yaw,0)
    assert.equal(portalSceneMotion(time).separation,0)
  }
})
test('restoration preserves image aspect and removes the arch crop before expanding to screen',()=>{
  for(const [width,height] of [[1842,1088],[390,844]])for(const aspect of [1,1.5,.7]){
    const rect=sourceRect({left:0,top:0,width,height},aspect)
    assert.ok(Math.abs(rect.width/rect.height-aspect)<1e-10)
    assert.ok(rect.width<=width && rect.height<=height)
    const initial={center:width/2,halfWidth:100,top:100,spring:200,bottom:400}
    const shape=portalOpeningShape(RESTORE_END,initial,rect,{width,height})
    assert.equal(shape.top,shape.spring)
    assert.ok(Math.abs(shape.halfWidth*2-rect.width)<1e-8)
    const full=portalOpeningShape(SCREEN_FILLED,initial,rect,{width,height})
    assert.ok(full.center-full.halfWidth<0 && full.center+full.halfWidth>width)
    assert.ok(full.top<0 && full.bottom>height)
  }
})
test('reduced motion skips portal replay and cancellation cannot enter it',async()=>{
  await unfoldPortalScene({reducedMotion:true})
  const controller=new AbortController();controller.abort()
  await assert.rejects(unfoldPortalScene({signal:controller.signal}),{name:'AbortError'})
})
