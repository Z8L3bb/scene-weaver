import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { applyViewPose, sourceCameraPose, calibratedProjection } from '../src/camera.js'
import { actionTarget, captureTourFrame, createTourMotion, trackingStep, interpolatedView, validateTourAction, waitForTour } from '../src/agent-tour-motion.js'

import { frameCoverage, summarizeTourDepth, resolveTourFocus } from '../src/agent-tour-perception.js'

import { createSceneVisit, distantState, walkInState, gaitView, visitTarget, validateVisitDecision, unseenVisitSteps, VISIT_DURATION_MS, WALK_IN_END_MS, EXPLORATION_START_MS } from '../src/agent-tour-visit.js'

const action = { action: 'move', delta_yaw_deg: 3, delta_pitch_deg: 1, right_ratio: .01, up_ratio: 0, forward_ratio: .02, duration_ms: 3000 }
const pose = sourceCameraPose({ extrinsic: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], disparity: [.1, .5] })
const zero = { yaw: 0, pitch: 0, panX: 0, panY: 0, dolly: 0, zoom: 1 }
const walk = { action: 'move', primitive: 'walk', observation: '近景和远景可见。', reason: '前进时看左侧。', body: { heading_deg: 0, forward_ratio: .06, right_ratio: 0 }, gaze: { yaw_deg: 8, pitch_deg: 0 }, duration_ms: 6000 }
const visitScene={id:'arbitrary-image',camera:{extrinsic:[[1,0,0,0],[0,1,0,0],[0,0,1,0]],disparity:[.1,.5],image_size:[512,512],intrinsic:[[500,0,256],[0,500,256],[0,0,1]]}}
const visitDepth={columns:8,rows:6,depth_ratio_grid:Array(48).fill(1.5),sample_count:48,near_ratio:1,median_ratio:1.5,far_ratio:2}
const visitDecision={mode:'detail',focus:{label:'可见物体',u:.6,v:.4},forward_ratio:.04,zoom_ratio:1.2,reason:'观察物体细节'}

test('a real distant view exposes the scene before the fixed walk reaches its anchor, and model detail targets use source geometry',()=>{
  const anchor={...zero,zoom:1.7},far=distantState(anchor,pose.focus)
  assert.ok(far.dolly < -pose.focus);assert.equal(far.zoom,anchor.zoom)
  assert.deepEqual(walkInState(900,far,anchor),far)
  assert.deepEqual(walkInState(WALK_IN_END_MS,far,anchor),anchor)
  const target=visitTarget(anchor,visitDecision,visitScene.camera,visitDepth,pose.focus)
  assert.ok(target.yaw<0&&target.pitch>0)
  assert.equal(target.panY,anchor.panY)
  assert.equal(target.zoom,anchor.zoom*1.2)
  assert.ok(target.dolly>0&&target.dolly<=.08*pose.focus)
})

test('entry produces near/far parallax with a stable late-entry lens and eye height',()=>{
  const anchor={...zero,zoom:1.7},far=distantState(anchor,pose.focus)
  const a=walkInState(3500,far,anchor),b=walkInState(8500,far,anchor)
  assert.equal(a.zoom,b.zoom);assert.equal(a.panY,0);assert.equal(b.panY,0)
  assert.ok(Math.abs(a.panX-b.panX)>.025*pose.focus)
  function disparity(state){
    const camera=new THREE.PerspectiveCamera();applyViewPose(camera,pose,state,'look')
    calibratedProjection(camera,visitScene.camera,1280,850,state.zoom)
    const near=pose.position.clone().addScaledVector(pose.forward,pose.focus).project(camera)
    const farPoint=pose.position.clone().addScaledVector(pose.forward,2*pose.focus).project(camera)
    return (near.x-farPoint.x)*640
  }
  assert.ok(Math.abs(disparity(a)-disparity(b))>10,'depth layers must move differently, not only enlarge')
  const last=walkInState(WALK_IN_END_MS-.1,far,anchor)
  assert.ok(Math.abs(last.panX-anchor.panX)<1e-8)
})

test('entry exposes the scene by physical distance, fixes the lens throughout walking, and stops on arrival',()=>{
  const anchor={...zero,zoom:1.96},far=distantState(anchor,pose.focus,visitDepth)
  const deeper=distantState(anchor,pose.focus,{...visitDepth,median_ratio:3})
  assert.ok(deeper.dolly<far.dolly,'depth, rather than a scene-name preset, determines the exterior pose')
  let previous=walkInState(0,far,anchor)
  for(let ms=50;ms<=WALK_IN_END_MS;ms+=50){
    const state=walkInState(ms,far,anchor)
    assert.equal(state.zoom,anchor.zoom,'no lens zoom is allowed during the entrance')
    assert.ok(state.panX>=previous.panX-1e-9)
    assert.ok(state.dolly>=previous.dolly-1e-9)
    previous=state
  }
  assert.ok(EXPLORATION_START_MS-WALK_IN_END_MS>=1000)
  assert.deepEqual(walkInState(900,far,anchor),far)
  assert.deepEqual(previous,anchor)
})

test('gait depends on physical travel, remains subtle, and fades when the body stops',()=>{
  const gait={phase:0,amplitude:0},dt=1/60
  let previous={...zero},state
  for(let i=1;i<=180;i++){
    const base={...zero,dolly:i*dt*.12*pose.focus}
    state=gaitView(base,previous,gait,pose.focus,dt)
    assert.ok(Math.abs(state.panY)<=.0018*pose.focus)
    assert.ok(Math.abs(state.pitch)<=.07*Math.PI/180)
    assert.equal(state.zoom,base.zoom)
    previous=base
  }
  assert.ok(gait.phase>0&&gait.amplitude>.1)
  const phase=gait.phase
  for(let i=0;i<120;i++)state=gaitView(previous,previous,gait,pose.focus,dt)
  assert.equal(gait.phase,phase,'a stationary observer does not randomly sway')
  assert.ok(Math.abs(state.panY)<1e-6)
  assert.deepEqual(gaitView(previous,previous,gait,pose.focus,dt,0),previous)
  assert.deepEqual(gaitView(zero,zero,{phase:0,amplitude:0},pose.focus,1),zero)
})

test('distance-driven gait is independent of frame rate at constant walking speed',()=>{
  function sample(hz){
    const gait={phase:0,amplitude:0};let previous={...zero},state
    for(let i=1;i<=hz*2;i++){
      const base={...zero,dolly:.12*pose.focus*i/hz}
      state=gaitView(base,previous,gait,pose.focus,1/hz);previous=base
    }
    return state
  }
  const slow=sample(30),fast=sample(120)
  for(const key of Object.keys(slow))assert.ok(Math.abs(slow[key]-fast[key])<1e-9,key)
})

test('the previous visible body and head sway is restored with a slower rhythm',()=>{
  const gait={phase:0,amplitude:0},dt=1/60
  let previous={...zero},height=0,lateral=0,nod=0,turn=0
  for(let i=1;i<=600;i++){
    const base={...zero,dolly:.3*pose.focus*i*dt}
    const view=gaitView(base,previous,gait,pose.focus,dt)
    height=Math.max(height,Math.abs(view.panY-base.panY)/pose.focus)
    lateral=Math.max(lateral,Math.abs(view.panX-base.panX)/pose.focus)
    nod=Math.max(nod,Math.abs(view.pitch-base.pitch)*180/Math.PI)
    turn=Math.max(turn,Math.abs(view.yaw-base.yaw)*180/Math.PI)
    previous=base
  }
  // The old stride completed ten cycles on this journey. Keep the visible
  // excursion, but take fewer, longer steps through the same camera path.
  const cycles=gait.phase/(2*Math.PI)
  assert.ok(cycles>5&&cycles<7)
  assert.ok(height>.0017&&height<=.0018)
  assert.ok(lateral>.0011&&lateral<=.0012)
  assert.ok(nod>.065&&turn>.055,'head movement must not be stabilized away')
})

const humanDecision={reason:'看近景后抬头环顾',steps:[
  {mode:'walk',focus:{label:'左侧近景',u:.35,v:.52},body:{forward_ratio:.04,right_ratio:.025},gaze:{yaw_deg:0,pitch_deg:0},zoom_ratio:1,duration_ms:4000},
  {mode:'look',focus:{label:'高处结构',u:.65,v:.25},body:{forward_ratio:.04,right_ratio:.025},gaze:{yaw_deg:0,pitch_deg:3},zoom_ratio:1,duration_ms:4000},
]}
test('image-directed body and gaze are independent and support a route without zoom',()=>{
  validateVisitDecision(humanDecision)
  validateVisitDecision({...humanDecision,steps:[humanDecision.steps[0]]})
  validateVisitDecision({...humanDecision,steps:[{...humanDecision.steps[0],duration_ms:8000}]})
  assert.throws(()=>validateVisitDecision({...humanDecision,steps:[{...humanDecision.steps[0],duration_ms:11000}]}))
  assert.throws(()=>validateVisitDecision({...humanDecision,steps:[]}))
  assert.throws(()=>validateVisitDecision({...humanDecision,steps:Array(4).fill(humanDecision.steps[0])}))
  const first=visitTarget(zero,humanDecision.steps[0],visitScene.camera,visitDepth,pose.focus)
  const second=visitTarget(zero,humanDecision.steps[1],visitScene.camera,visitDepth,pose.focus)
  assert.equal(first.panX,second.panX);assert.equal(first.dolly,second.dolly)
  // A source-contained lens is used by the actual demo. At zoom 1 no new side coverage is invented.
  const a=visitTarget({...zero,zoom:1.7},humanDecision.steps[0],visitScene.camera,visitDepth,pose.focus)
  const b=visitTarget({...zero,zoom:1.7},humanDecision.steps[1],visitScene.camera,visitDepth,pose.focus)
  assert.ok(a.yaw>b.yaw);assert.ok(b.pitch>a.pitch)
  assert.equal(a.zoom,b.zoom);assert.equal(a.panY,b.panY)
  assert.throws(()=>validateVisitDecision({...humanDecision,steps:[{...humanDecision.steps[0],body:{forward_ratio:0,right_ratio:.1}},humanDecision.steps[1]]}))
})

function visitFixture(request,options={}) {
  let state={...zero,zoom:1.7},callback,time=0
  const viewer={setPreview(){},setNavigation(){},getViewState:()=>({...state}),setViewState:value=>{state={...value}}}
  const visit=createSceneVisit(viewer,visitScene,{now:()=>time,schedule:cb=>{callback=cb;return 1},cancel(){callback=null},inspect:async()=>({depth:visitDepth}),capture:async()=>({frame:'fixture-only',state:viewer.getViewState(),coverage:{},width:384,height:256}),request,...options})
  const tick=count=>{for(let i=0;i<count;i++){time+=1000/60;callback?.(time)}}
  return {viewer,visit,tick,advanceTo:ms=>tick(Math.max(0,Math.ceil((ms-time)/(1000/60)))),get callback(){return callback}}
}

test('model stop releases the camera without resetting pose or accepting a late reply',async()=>{
  let release,finished=0
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body)
    await new Promise(resolve=>{release=resolve})
    return {ok:true,json:async()=>({directive:'stop',reason:'没有新的可确认目标',scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id})}
  },{onFinish:()=>finished++})
  fixture.visit.start();await new Promise(setImmediate)
  fixture.advanceTo(1500);const before=fixture.viewer.getViewState()
  release();await new Promise(setImmediate)
  assert.equal(fixture.visit.active,false);assert.equal(finished,1)
  assert.deepEqual(fixture.viewer.getViewState(),before)
  fixture.tick(200);assert.deepEqual(fixture.viewer.getViewState(),before)
  assert.equal(fixture.visit.trace.at(-1).reason,'agent-stop')
})

test('renamed completed targets and duplicates in a replacement route cannot replay',()=>{
  const step=humanDecision.steps[0],next=humanDecision.steps[1]
  assert.deepEqual(unseenVisitSteps([{...step,focus:{...step.focus,label:'左侧近景细节',u:step.focus.u+.01}},next], [step.focus]),[next])
  assert.deepEqual(unseenVisitSteps([step,{...step,focus:{...step.focus,label:'新的名字'}},next],[]),[step,next])
  assert.throws(()=>validateVisitDecision({reason:'行走时缩放',steps:[{...step,zoom_ratio:1.1}]}))
  validateVisitDecision({directive:'stop',reason:'图像不足'})
})

test('unverified movement holds the actual body rather than moving back to the entry anchor',async()=>{
  let round=0
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body);round++
    const decision=round===1?humanDecision:{reason:'仅观察',steps:[{...humanDecision.steps[1],focus:{label:'新目标',u:.7,v:.7},body:{forward_ratio:0,right_ratio:0},hold_body:true}]}
    return {ok:true,json:async()=>({...decision,scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id})}
  },{entryMode:'inside'})
  fixture.visit.start();await new Promise(setImmediate)
  fixture.advanceTo(2150);const before=fixture.viewer.getViewState()
  fixture.advanceTo(2250);await new Promise(setImmediate)
  const target=fixture.visit.trace.filter(e=>e.type==='agent-step').at(-1).target
  assert.ok(target.dolly>0);assert.ok(target.panX>0)
  assert.ok(Math.abs(target.dolly-before.dolly)<.02)
  fixture.visit.stop()
})

test('early source preparation does not block entry or override a newer real render decision',async()=>{
  let completePreparation
  const preparation={sessionId:'source-session',abort:new AbortController(),promise:new Promise(resolve=>{completePreparation=resolve})}
  const sent=[]
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body);sent.push(body)
    return {ok:true,json:async()=>({...visitDecision,focus:{label:'实时画面物体',u:.5,v:.45},scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id})}
  },{preparation})
  fixture.visit.start();await new Promise(setImmediate)
  assert.equal(fixture.viewer.getViewState().zoom,1.7);assert.equal(sent.length,0)
  fixture.tick(390);await new Promise(setImmediate)
  assert.equal(sent.length,1);assert.equal(sent[0].phase,'entering')
  fixture.tick(325)
  assert.equal(fixture.visit.trace.find(e=>e.type==='agent-applied').focus.label,'实时画面物体')
  completePreparation({...visitDecision,scene_id:visitScene.id,session_id:preparation.sessionId,frame_id:0,focus:{label:'旧源图关注点',u:.4,v:.4}})
  await new Promise(setImmediate)
  assert.equal(fixture.visit.trace.filter(e=>e.type==='agent-applied').length,1)
  fixture.advanceTo(VISIT_DURATION_MS+30);assert.equal(fixture.visit.active,false);assert.equal(preparation.abort.signal.aborted,true)
})

test('queued decisions preserve the arrival pause, then explore and stop at two minutes',async()=>{
  const sent=[]
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body);sent.push(body)
    return {ok:true,json:async()=>({...visitDecision,session_id:body.session_id,scene_id:body.scene_id,frame_id:body.frame_id,provider_id:'fixture-only'})}
  })
  fixture.visit.start();await new Promise(setImmediate)
  const anchor=fixture.visit.trace[0].anchor
  assert.equal(sent[0].phase,'distant');assert.equal(sent[0].state.zoom,anchor.zoom)
  fixture.tick(50);assert.equal(fixture.viewer.getViewState().zoom,1.7)
  fixture.tick(350);await new Promise(setImmediate)
  assert.equal(sent[1].phase,'entering');assert.equal(sent[1].previous_decision.focus.label,'可见物体')
  assert.notDeepEqual(sent[1].state,sent[0].state)
  fixture.tick(270)
  assert.deepEqual(fixture.viewer.getViewState(),anchor)
  assert.equal(fixture.visit.trace.some(e=>e.type==='agent-applied'),false,'a ready plan cannot interrupt standing still on arrival')
  fixture.tick(45)
  assert.ok(fixture.visit.trace.find(e=>e.type==='agent-applied').elapsed_ms>=EXPLORATION_START_MS)
  fixture.advanceTo(VISIT_DURATION_MS+30);assert.equal(fixture.visit.active,false)
  assert.ok(fixture.visit.trace.at(-1).elapsed_ms>=VISIT_DURATION_MS)
  const final=fixture.viewer.getViewState();fixture.tick(120);assert.deepEqual(fixture.viewer.getViewState(),final)
})

test('the agent route advances to a different gaze while holding body position without waiting for inference',async()=>{
  const fixture=visitFixture(async(url,options)=>{const body=JSON.parse(options.body);return {ok:true,json:async()=>({...humanDecision,scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id})}})
  fixture.visit.start();await new Promise(setImmediate)
  fixture.tick(735)
  assert.ok(fixture.visit.trace.filter(e=>e.type==='agent-step').length>=1)
  fixture.advanceTo(22000)
  assert.ok(fixture.visit.trace.filter(e=>e.type==='agent-step').length>=2)
  const steps=fixture.visit.trace.filter(e=>e.type==='agent-step')
  assert.equal(steps[0].target.panX,steps[1].target.panX)
  assert.notEqual(steps[0].target.yaw,steps[1].target.yaw)
  fixture.advanceTo(VISIT_DURATION_MS+30);assert.equal(fixture.visit.active,false)
})

test('live confirmation keeps the current observation route and never restarts its gaze sequence',async()=>{
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body)
    return {ok:true,json:async()=>({...body.frame_id===1?humanDecision:{directive:'continue',reason:'当前层次清楚，继续环顾'},scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id,provider_id:'fixture-only'})}
  })
  fixture.visit.start();await new Promise(setImmediate)
  fixture.tick(735);await new Promise(setImmediate)
  assert.equal(fixture.visit.trace.filter(e=>e.type==='agent-applied').length,1)
  assert.ok(fixture.visit.trace.filter(e=>e.type==='agent-continued').length>=1)
  fixture.advanceTo(22000);await new Promise(setImmediate)
  assert.equal(fixture.visit.trace.filter(e=>e.type==='agent-step').length,2)
  assert.equal(fixture.visit.trace.filter(e=>e.type==='agent-applied').length,1)
  fixture.advanceTo(VISIT_DURATION_MS+30);assert.equal(fixture.visit.active,false)
})

test('a delayed identical plan reaffirms the route without rewinding to an already observed object',async()=>{
  let release
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body)
    if(body.frame_id===2)await new Promise(resolve=>{release=resolve})
    return {ok:true,json:async()=>({...humanDecision,reason:'新截图确认同一路线',scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id})}
  })
  fixture.visit.start();await new Promise(setImmediate)
  fixture.tick(735);await new Promise(setImmediate)
  fixture.advanceTo(22000);const before=fixture.viewer.getViewState()
  release();await new Promise(setImmediate)
  assert.equal(fixture.visit.trace.filter(e=>e.type==='agent-applied').length,1)
  assert.equal(fixture.visit.trace.filter(e=>e.type==='agent-step').length,2)
  assert.ok(fixture.visit.trace.some(e=>e.type==='agent-continued'))
  assert.deepEqual(fixture.viewer.getViewState(),before)
  fixture.advanceTo(VISIT_DURATION_MS+30);assert.equal(fixture.visit.active,false)
})

test('an unavailable or late model cannot extend the visit or override manual takeover',async()=>{
  let resolve,body
  const fixture=visitFixture(async(url,options)=>{body=JSON.parse(options.body);return new Promise(done=>{resolve=()=>done({ok:true,json:async()=>({...visitDecision,session_id:body.session_id,scene_id:body.scene_id,frame_id:body.frame_id})})})})
  fixture.visit.start();await new Promise(setImmediate)
  fixture.advanceTo(VISIT_DURATION_MS+30);assert.equal(fixture.visit.active,false)
  const stopped=fixture.viewer.getViewState();resolve();await new Promise(setImmediate)
  assert.deepEqual(fixture.viewer.getViewState(),stopped)
  assert.equal(fixture.visit.trace.some(e=>e.type==='agent-applied'),false)
  fixture.visit.start();await new Promise(setImmediate)
  const old=fixture.callback
  fixture.viewer.setViewState({...fixture.viewer.getViewState(),yaw:.05});old(11000)
  const manual=fixture.viewer.getViewState();resolve();await new Promise(setImmediate);old(12000)
  assert.deepEqual(fixture.viewer.getViewState(),manual)
  assert.equal(fixture.visit.active,false)
})

test('a restricted provider switches to a local depth-guided route instead of leaving browsing static',async()=>{
  let calls=0
  const fixture=visitFixture(async()=>{
    calls++
    return {ok:false,status:403,json:async()=>({detail:'account restricted'})}
  })
  fixture.visit.start();await new Promise(setImmediate)
  fixture.advanceTo(EXPLORATION_START_MS+120)
  const local=fixture.visit.trace.find(entry=>entry.type==='local-fallback')
  const applied=fixture.visit.trace.find(entry=>entry.type==='agent-applied')
  assert.ok(local,'the local fallback must start when the provider is restricted')
  assert.ok(applied,'the fallback must plan an actual observation route')
  assert.equal(applied.steps.length,3)
  assert.ok(applied.steps.every(step=>step.mode==='look'&&step.body.forward_ratio===0))
  assert.equal(calls,1,'a provider restriction must not be retried every frame')
  const anchor=fixture.visit.trace[0].anchor
  fixture.advanceTo(EXPLORATION_START_MS+1200)
  assert.notDeepEqual(fixture.viewer.getViewState(),anchor,'the fallback must move the gaze')
  fixture.advanceTo(30000)
  assert.ok(fixture.visit.trace.filter(entry=>entry.type==='local-fallback').length>=2,'local browsing should continue after a route completes')
  fixture.advanceTo(VISIT_DURATION_MS+30)
  assert.equal(fixture.visit.active,false)
})

test('tour action moves along the current view and preserves the calibrated lens', () => {
  const camera = new THREE.PerspectiveCamera()
  applyViewPose(camera, pose, zero, 'look')
  const { state, clipped } = actionTarget(zero, action, pose, camera)
  assert.equal(clipped, false)
  assert.ok(Math.abs(state.yaw - Math.PI / 60) < 1e-10)
  assert.equal(state.panX, .02); assert.equal(state.dolly, .04); assert.equal(state.zoom, 1)
})

test('repeated agent actions stop at the tour boundary instead of drifting out of the source view', () => {
  const camera = new THREE.PerspectiveCamera()
  let state = { ...zero }, clipped = false
  for (let i = 0; i < 20; i++) {
    applyViewPose(camera, pose, state, 'look')
    const next = actionTarget(state, action, pose, camera)
    state = next.state; clipped ||= next.clipped
  }
  assert.equal(clipped, true)
  assert.ok(state.yaw <= Math.PI / 15 + 1e-10)
  assert.ok(state.pitch <= Math.PI * 8 / 180 + 1e-10)
  assert.ok(Math.abs(state.panX) <= .16)
  assert.ok(state.dolly <= .24)
})

test('interpolation has exact endpoints and an aborted wait never executes a delayed move', async () => {
  const end = { ...zero, yaw: .1, dolly: .05 }
  assert.deepEqual(interpolatedView(zero, end, 0), zero)
  assert.deepEqual(interpolatedView(zero, end, 1), end)
  assert.deepEqual(interpolatedView(zero, end, .5), { ...zero, yaw: .05, dolly: .025 })
  const controller = new AbortController()
  const waiting = waitForTour(10000, controller.signal)
  controller.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
})

test('the client also rejects invalid and contradictory model motion', () => {
  for (const invalid of [{ delta_yaw_deg: 100 }, { duration_ms: 10 }, { right_ratio: NaN }, { action: 'hold' }]) {
    assert.throws(() => validateTourAction({ ...action, ...invalid }))
  }
})

test('stopping during an awaited render does not capture or render a disposed scene', async () => {
  const controller = new AbortController()
  const viewer = { settled: async () => controller.abort(), renderer: { render: () => assert.fail('The aborted capture must not render') } }
  await assert.rejects(captureTourFrame(viewer, 640, controller.signal), { name: 'AbortError' })
})

function motionFixture() {
  let state = { ...zero }, callback, time = 0
  const camera = new THREE.PerspectiveCamera()
  const viewer = {
    camera, getViewState: () => ({ ...state }),
    setViewState(value) { state = { ...value }; applyViewPose(camera, pose, state, 'look') },
  }
  viewer.setViewState(state)
  const abort = new AbortController()
  const motion = createTourMotion(viewer, pose, abort.signal, { schedule: cb => { callback = cb; return 1 }, cancel: () => { callback = null } })
  const tick = (count = 1) => { for (let i = 0; i < count; i++) { time += 1000 / 60; const cb = callback; callback = null; cb?.(time) } }
  return { viewer, motion, abort, tick }
}

test('continuous tracking carries velocity through a new decision and keeps moving during inference', () => {
  const { viewer, motion, tick, abort } = motionFixture()
  motion.retarget(action, 10000)
  tick(240)
  const before = viewer.getViewState().yaw
  tick(); const at = viewer.getViewState().yaw, incoming = at - before
  motion.retarget({ ...action, delta_yaw_deg: -3, forward_ratio: 0 }, 10000)
  tick(); const outgoing = viewer.getViewState().yaw - at
  assert.ok(incoming > 0)
  assert.ok(outgoing > incoming * .9, 'retargeting must not reset the velocity or jump to the new target')
  const during = viewer.getViewState()
  tick(300)
  assert.notDeepEqual(viewer.getViewState(), during, 'movement continues while the next decision is pending')
  assert.notDeepEqual(motion.snapshot().target, viewer.getViewState(), 'the planned target must remain distinct from actual execution feedback')
  abort.abort(); const stopped = viewer.getViewState(); tick(300)
  assert.deepEqual(viewer.getViewState(), stopped)
})

test('tracking stays bounded on reversal, honors hold and never overwrites external movement', () => {
  const { viewer, motion, tick } = motionFixture()
  for (let i = 0; i < 25; i++) { motion.retarget(action, 8000); tick(600) }
  assert.ok(viewer.getViewState().yaw <= Math.PI / 15)
  assert.ok(viewer.getViewState().dolly <= .24)
  const hold = { ...action, action: 'hold', delta_yaw_deg: 0, delta_pitch_deg: 0, right_ratio: 0, up_ratio: 0, forward_ratio: 0 }
  motion.retarget(hold, 8000); const held = viewer.getViewState(); tick(120)
  assert.deepEqual(viewer.getViewState(), held)
  const manual = { ...held, yaw: .04 }
  viewer.setViewState(manual); tick(60)
  assert.deepEqual(viewer.getViewState(), manual)
  assert.throws(() => motion.assertOwned(), /其他操作/)
})

test('damped integration is independent of the frame subdivision', () => {
  const whole = trackingStep(0, .002, .05, .3, .1)
  const half = trackingStep(0, .002, .05, .3, .05)
  const split = trackingStep(half.position, half.velocity, .05, .3, .05)
  assert.ok(Math.abs(whole.position - split.position) < 1e-12)
  assert.ok(Math.abs(whole.velocity - split.velocity) < 1e-12)
})

test('resuming a manually selected view outside the envelope returns only by small model moves', () => {
  const camera = new THREE.PerspectiveCamera()
  const start = { ...zero, yaw: .7, panX: .4 }
  applyViewPose(camera, pose, start, 'look')
  const inward = actionTarget(start, { ...action, delta_yaw_deg: -3, right_ratio: -.01 }, pose, camera).state
  assert.ok(Math.abs(inward.yaw - (start.yaw - Math.PI / 60)) < 1e-10)
  assert.ok(inward.panX <= start.panX && inward.panX > .35)
  const outward = actionTarget(start, { ...action, forward_ratio: 0 }, pose, camera).state
  assert.equal(outward.yaw, start.yaw)
  assert.equal(outward.panX, start.panX)
  const { viewer, motion } = motionFixture()
  motion.stop()
  viewer.setViewState(start)
  const controller = new AbortController()
  let callback
  const resumed = createTourMotion(viewer, pose, controller.signal, { schedule: cb => { callback = cb; return 1 }, cancel: () => {} })
  resumed.retarget({ ...action, delta_yaw_deg: -3 }, 10000)
  callback(0); callback(16)
  assert.ok(Math.abs(viewer.getViewState().yaw-start.yaw) < .00001)
  controller.abort()
})

const plan = { title: '展示前后景层次', style: 'parallax', focus: { label: '主体', u: .5, v: .5 }, steps: [{ ...action, primitive: 'slide' }, { ...action, primitive: 'approach' }] }

test('the depth summary and focus use reconstructed samples and preserve missing cells', () => {
  const samples = [{ u: .1, v: .1, depth: 2 }, { u: .1, v: .1, depth: 4 }, { u: .9, v: .9, depth: 10 }]
  const depth = summarizeTourDepth(samples, 2)
  assert.equal(depth.depth_ratio_grid.length, 48)
  assert.equal(depth.sample_count, 3)
  assert.equal(resolveTourFocus(depth, { u: .1, v: .1 }), 1)
  assert.equal(resolveTourFocus(depth, { u: .5, v: .5 }), null)
  assert.equal(resolveTourFocus(depth, { u: .9, v: .9 }), 5)
  const pixels = new Uint8ClampedArray([11,15,20,255, 200,100,50,255, 11,15,20,255, 200,100,50,255])
  assert.equal(frameCoverage(pixels,2,2).background_fraction,.5)
})

test('a visible head turn finishes quickly while body translation continues and never changes the lens', () => {
  const { viewer, motion, tick, abort } = motionFixture()
  motion.retarget(walk, 40000)
  tick(180)
  const afterThreeSeconds = viewer.getViewState()
  assert.ok(afterThreeSeconds.yaw > Math.PI * 7.5 / 180, 'the left look must be perceptible in three seconds')
  assert.ok(afterThreeSeconds.dolly > .05 && afterThreeSeconds.dolly < .12)
  assert.equal(afterThreeSeconds.panX, 0); assert.equal(afterThreeSeconds.panY, 0)
  motion.retarget({ ...walk, gaze: { yaw_deg: -8, pitch_deg: 0 } }, 40000)
  tick(180)
  assert.ok(viewer.getViewState().yaw < -Math.PI * 7 / 180)
  assert.ok(viewer.getViewState().dolly > afterThreeSeconds.dolly)
  assert.equal(viewer.getViewState().panX, 0); assert.equal(viewer.getViewState().zoom, 1)
  abort.abort()
})

test('an Agent pause gently stops within the previous walking target without a backwards spring rebound', () => {
  const { viewer, motion, tick, abort } = motionFixture()
  motion.retarget(walk, 6000);tick(300)
  const before = viewer.getViewState()
  const pause = { ...walk, primitive: 'pause', body: { heading_deg: 0, forward_ratio: 0, right_ratio: 0 }, gaze: { yaw_deg: -8, pitch_deg: 0 } }
  motion.retarget(pause, 6000)
  let previous=before.dolly
  for(let i=0;i<600;i++){
    tick();const state=viewer.getViewState()
    assert.ok(state.dolly>=previous-1e-12&&state.dolly<=.12+1e-12)
    assert.equal(state.panX,0);assert.equal(state.panY,0)
    previous=state.dolly
  }
  assert.ok(viewer.getViewState().yaw < -Math.PI * 7 / 180)
  abort.abort()
})

test('portal visit starts at the rendered inside anchor and immediately joins observation without an exterior reset',async()=>{
  const anchor={...zero,zoom:1},updates=[]
  const preparation={abort:new AbortController(),sessionId:'inside-session',promise:Promise.resolve({...humanDecision,scene_id:visitScene.id,session_id:'inside-session',frame_id:0})}
  const fixture=visitFixture(async()=>new Promise(()=>{}),{entryMode:'inside',entryAnchor:anchor,entryDepth:visitDepth,preparation,onFrame:value=>updates.push(value)})
  fixture.viewer.setViewState(anchor)
  fixture.visit.start()
  assert.deepEqual(fixture.viewer.getViewState(),anchor)
  assert.equal(fixture.visit.trace[0].origin,'portal-inside-live-agent')
  assert.equal(updates[0].phase,'orienting');assert.equal(updates[0].atmosphere,0)
  await new Promise(setImmediate)
  fixture.tick(55)
  assert.deepEqual(fixture.viewer.getViewState(),anchor)
  fixture.tick(15)
  assert.ok(fixture.visit.trace.some(event=>event.type==='agent-applied' && event.elapsed_ms<1200))
  assert.ok(fixture.viewer.getViewState().dolly>anchor.dolly)
  assert.ok(updates.every(update=>!['distant','entering'].includes(update.phase)))
  fixture.advanceTo(VISIT_DURATION_MS+30)
  assert.equal(fixture.visit.active,false)
  assert.ok(fixture.visit.trace.some(event=>event.type==='finished' && event.elapsed_ms>=VISIT_DURATION_MS))
  const held=fixture.viewer.getViewState();fixture.tick(100)
  assert.deepEqual(fixture.viewer.getViewState(),held)
})

test('inside visit honors manual takeover even while its source analysis is pending',async()=>{
  let complete
  const preparation={abort:new AbortController(),sessionId:'late-inside',promise:new Promise(resolve=>{complete=resolve})}
  const fixture=visitFixture(async()=>new Promise(()=>{}),{entryMode:'inside',entryAnchor:zero,entryDepth:visitDepth,preparation})
  fixture.visit.start();fixture.tick(20);fixture.visit.stop('manual')
  const held=fixture.viewer.getViewState()
  complete({...humanDecision,scene_id:visitScene.id,session_id:'late-inside',frame_id:0})
  await new Promise(setImmediate);fixture.tick(100)
  assert.deepEqual(fixture.viewer.getViewState(),held)
  assert.equal(fixture.visit.active,false)
  assert.equal(preparation.abort.signal.aborted,true)
})

test('a fresh two-minute visit submits three live frames and can apply a new observation after twenty seconds',async()=>{
  const sent=[]
  const preparation={abort:new AbortController(),sessionId:'fresh-session',promise:Promise.resolve({...humanDecision,scene_id:visitScene.id,session_id:'fresh-session',frame_id:0})}
  let releaseLast
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body);sent.push(body)
    if(body.frame_id===3)await new Promise(resolve=>{releaseLast=resolve})
    const decision=body.frame_id===3?{...humanDecision,steps:humanDecision.steps.map(step=>({...step,focus:{...step.focus,u:.7,label:'实时新目标'}}))}:{directive:'continue',reason:'完成当前观察'}
    return {ok:true,json:async()=>({...decision,scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id})}
  },{entryMode:'inside',preparation})
  fixture.visit.start();await new Promise(setImmediate)
  for(const time of [2300,10100,19100]){fixture.advanceTo(time);await new Promise(setImmediate)}
  assert.equal(sent.length,3)
  assert.ok(sent.every(body=>body.session_id==='fresh-session'&&body.phase==='inside'))
  assert.ok(sent[2].completed_observations.length>0)
  assert.ok(sent[2].current_step_progress>=0&&sent[2].current_step_progress<=1)
  fixture.advanceTo(23000);releaseLast();await new Promise(setImmediate)
  const latest=fixture.visit.trace.filter(event=>event.type==='agent-applied').at(-1)
  assert.ok(latest.elapsed_ms>20000&&latest.elapsed_ms<27000)
  assert.equal(latest.focus.label,'实时新目标')
  assert.equal(fixture.visit.active,true)
  fixture.advanceTo(VISIT_DURATION_MS+30)
  assert.equal(fixture.visit.active,false)
  assert.equal(VISIT_DURATION_MS,120000)
})

test('a single live observation keeps its short dwell and reports completion instead of stretching through the remaining visit',async()=>{
  const sent=[],decision={...humanDecision,steps:[humanDecision.steps[0]]}
  const preparation={abort:new AbortController(),sessionId:'single-session',promise:Promise.resolve({...decision,scene_id:visitScene.id,session_id:'single-session',frame_id:0})}
  const fixture=visitFixture(async(url,options)=>{sent.push(JSON.parse(options.body));return new Promise(()=>{})},{entryMode:'inside',preparation})
  fixture.visit.start();await new Promise(setImmediate)
  fixture.advanceTo(10100);await new Promise(setImmediate)
  assert.equal(sent.at(-1).current_step_progress,1)
  assert.equal(sent.at(-1).completed_observations.length,1)
  assert.equal(sent.at(-1).completed_observations[0].label,decision.steps[0].focus.label)
  assert.equal(fixture.visit.active,true)
  fixture.visit.stop('manual')
})

test('two-minute browsing keeps normal step durations and submits new frames and decisions in the second minute',async()=>{
  const sent=[]
  const preparation={abort:new AbortController(),sessionId:'long-session',promise:Promise.resolve({...humanDecision,scene_id:visitScene.id,session_id:'long-session',frame_id:0})}
  const fixture=visitFixture(async(url,options)=>{
    const body=JSON.parse(options.body);sent.push(body)
    const decision={...humanDecision,steps:humanDecision.steps.map((step,index)=>({...step,focus:{...step.focus,label:`观察${body.frame_id}-${index}`,u:.25+.03*body.frame_id}}))}
    return {ok:true,json:async()=>({...decision,scene_id:body.scene_id,session_id:body.session_id,frame_id:body.frame_id})}
  },{entryMode:'inside',preparation})
  fixture.visit.start();await new Promise(setImmediate)
  for(const time of [2300,10100,19100,31100,43100,55100,67100,79100,91100,103100]){
    fixture.advanceTo(time);await new Promise(setImmediate)
  }
  assert.equal(sent.length,10)
  assert.ok(sent.some(body=>body.elapsed_ms>90000&&body.frame_id>3))
  assert.ok(fixture.visit.trace.some(event=>event.type==='agent-applied'&&event.elapsed_ms>90000))
  const steps=fixture.visit.trace.filter(event=>event.type==='agent-step')
  assert.ok(steps.some((step,index)=>index>0&&step.index===1&&step.elapsed_ms-steps[index-1].elapsed_ms<4100),'a normal four-second step must not stretch across the two-minute budget')
  fixture.advanceTo(119000);assert.equal(fixture.visit.active,true)
  fixture.advanceTo(120030);assert.equal(fixture.visit.active,false)
  const held=fixture.viewer.getViewState();fixture.tick(100)
  assert.deepEqual(fixture.viewer.getViewState(),held)
})

test('slow feedback stays bounded to two pending captures and cannot extend the two-minute visit',async()=>{
  const sent=[]
  const preparation={abort:new AbortController(),sessionId:'slow-long-session',promise:Promise.resolve(null)}
  const fixture=visitFixture(async(url,options)=>{sent.push(JSON.parse(options.body));return new Promise(()=>{})},{preparation})
  fixture.visit.start();await new Promise(setImmediate)
  for(const time of [3100,12100,20000,60000,110000]){fixture.advanceTo(time);await new Promise(setImmediate)}
  assert.equal(sent.length,2)
  fixture.advanceTo(120030);assert.equal(fixture.visit.active,false)
  assert.equal(preparation.abort.signal.aborted,true)
})

test('visit gaze uses the real filled viewport lens rather than assuming source containment',()=>{
  const a=visitTarget(zero,humanDecision.steps[0],visitScene.camera,visitDepth,pose.focus,[1440,1000])
  const b=visitTarget(zero,humanDecision.steps[0],visitScene.camera,visitDepth,pose.focus,[1440,1000],1.5)
  assert.equal(a.zoom,b.zoom)
  assert.ok(Math.abs(b.yaw)>Math.abs(a.yaw))
  assert.ok(Math.abs(b.yaw)<=Math.PI/15)
})
