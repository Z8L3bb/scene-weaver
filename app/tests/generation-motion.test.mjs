import test from 'node:test'
import assert from 'node:assert/strict'
import { GENERATION_PERIOD, WAIT_POSITION, REVEAL_DURATION, CROSSFADE_START, generationMotion, completionStart, completionMotion, spaceMotion } from '../src/generation-motion.js'
import { depthAt, imageFlowField, sceneFlowField, sourceRay } from '../src/image-space-data.js'
import { arrivalDelay, splatTransition, SPLASH_START, FLIGHT_DURATION, FIRST_ARRIVAL, LAST_ARRIVAL, CLEANUP_START, HANDOFF_END } from '../src/gaussian-handoff.js'
import { colorExtracted, DEPTH_SPAN, sourceDepthPosition, sampleWidthFactor } from '../src/source-flow.js'
import { reconstructionProgress, advanceProgress } from '../src/reconstruction-progress.js'

test('long reconstruction waits use backend progress and never finish scanning on a timer',()=>{
  for(const elapsed of [0,2,30,180,900]) {
    const state=generationMotion(elapsed,4/9)
    assert.equal(state.sampling,4/9);assert.equal(state.expansion,4/9)
    assert.equal(state.separation,0);assert.equal(state.stage,0)
  }
  const task={status:'running',stage:'generating_scene',phase:'inference',events:[{stage:'generating_image',data:{progress:{current:9,total:9}}},{stage:'generating_scene',data:{progress:{current:4,total:9}}}]}
  assert.equal(reconstructionProgress(task).fraction,4/9)
  assert.equal(reconstructionProgress({...task,status:'queued'}).fraction,0)
  assert.equal(reconstructionProgress({...task,stage:'validating'}).fraction,8/9)
  assert.equal(reconstructionProgress({...task,status:'succeeded'}).fraction,1)
})

test('scan and width advance smoothly to reported progress without overshoot or regressions',()=>{
  let value=0
  for(let i=0;i<300;i++){const next=advanceProgress(value,.5,1/60);assert.ok(next>=value&&next<=.5);value=next}
  assert.ok(value>.499)
  assert.equal(advanceProgress(value,.2,.1),value)
  assert.equal(advanceProgress(value,NaN,.1),value)
  assert.equal(sampleWidthFactor(1,2.5,1,0),1)
  assert.ok(sampleWidthFactor(1,2.5,.94,.8)>sampleWidthFactor(1,2.5,.94,.2))
  assert.equal(sampleWidthFactor(1,2.5,.94,1),2.5)
  assert.ok(sampleWidthFactor(1,.7,.94,1)<=1.01)
})

test('ready results continue from the current progress-driven scan and expanded pose',()=>{
  for(const progress of [0,.12,.5,.9,1]) {
    const snapshot=generationMotion(100,progress)
    const first=completionMotion(snapshot,snapshot.time,0)
    for(const key of ['sampling','expansion','scale','photo','cloud','yaw','separation'])assert.equal(first[key],snapshot[key])
    assert.equal(completionMotion(snapshot,REVEAL_DURATION,REVEAL_DURATION-snapshot.time).shape,1)
  }
})

test('disassembled image regions never return when a partial scan receives real data',()=>{
  for(const progress of [0,.12,.25,.4,.5,.8,.9,1]) {
    const snapshot=generationMotion(100,progress)
    let previous=snapshot
    for(let elapsed=0;elapsed<=REVEAL_DURATION-snapshot.time;elapsed+=.02) {
      const state=completionMotion(snapshot,snapshot.time+elapsed,elapsed)
      assert.ok(state.sampling>=previous.sampling-1e-12)
      assert.ok(state.expansion>=previous.expansion-1e-12)
      for(const u of [.1,.4,.7,.9]) {
        const remaining=1-colorExtracted(u,.5,state.sampling)
        assert.ok(remaining<=1-colorExtracted(u,.5,previous.sampling)+1e-12)
      }
      previous=state
    }
  }
  assert.equal(spaceMotion(2.4).photo,0,'Depth must start without a reference photo')
})

test('the reading wave extracts the original colors in a clear left-to-right order', () => {
  for(const v of [0,.2,.5,.8,1]) {
    assert.equal(colorExtracted(0,v,0),0)
    assert.equal(colorExtracted(1,v,1),1)
    assert.ok(colorExtracted(.2,v,.5)>colorExtracted(.8,v,.5))
    let previous=0
    for(let progress=0;progress<=1;progress+=.02){const value=colorExtracted(.5,v,progress);assert.ok(value>=previous);previous=value}
  }
})

test('depth preserves each image coordinate and moves near samples forward from the reference plane', () => {
  for(const [x,y] of [[-1,-1],[0,0],[1,1]]) {
    const flat=sourceDepthPosition(x,y,.5,0)
    assert.deepEqual(flat,[x,y,0])
    const back=sourceDepthPosition(x,y,0,1),front=sourceDepthPosition(x,y,1,1)
    assert.equal(back[0],front[0]);assert.equal(back[1],front[1])
    assert.equal(front[2]-back[2],DEPTH_SPAN)
  }
})

test('image particles first disperse, then fly to their destination after the reference photo clears', () => {
  const delay=arrivalDelay(.5,.5,1)
  const spreading=splatTransition(SPLASH_START+delay+FLIGHT_DURATION*.2,delay)
  assert.equal(spreading.travel,0);assert.ok(spreading.spread>.1)
  const flying=splatTransition(SPLASH_START+delay+FLIGHT_DURATION*.7,delay)
  assert.ok(flying.travel>0);assert.ok(flying.spread<1)
  assert.equal(spaceMotion(5.3).photo,0)
  assert.equal(spaceMotion(5.3).sampling,1)
})

test('outward dispersion overlaps landing motion instead of pausing between phases',()=>{
  const delay=arrivalDelay(.7,.3,.6)
  const overlapping=splatTransition(SPLASH_START+delay+FLIGHT_DURATION*.3,delay)
  assert.ok(overlapping.travel>0,'Flight begins before the outward motion has finished')
  assert.ok(overlapping.spread>.8,'The spread still carries substantial momentum')
  const arrived=splatTransition(FIRST_ARRIVAL+delay,delay)
  assert.equal(arrived.travel,1);assert.equal(arrived.spread,0)
})

test('a scene region remains covered until its corresponding particles land', () => {
  for (const [u,v,near] of [[.5,.5,1],[.5,.5,0],[0,0,0],[1,1,1]]) {
    const delay=arrivalDelay(u,v,near)
    for(let time=0;time<=HANDOFF_END;time+=.025) {
      const state=splatTransition(time,delay)
      assert.ok(state.spread>=0&&state.spread<=1)
      if(state.travel<1)assert.equal(state.reveal,0)
      if(state.reveal>0) { assert.equal(state.travel,1);assert.equal(state.spread,0) }
    }
    assert.equal(splatTransition(SPLASH_START+delay,delay).spread,0)
    const landed=splatTransition(FIRST_ARRIVAL+delay+1e-8,delay)
    assert.equal(landed.travel,1);assert.equal(landed.spread,0)
  }
})

test('near central regions settle before the background without a global cut', () => {
  const front=arrivalDelay(.5,.5,1),back=arrivalDelay(0,0,0)
  assert.ok(front<back)
  const time=FIRST_ARRIVAL+(back-front)/2
  assert.ok(splatTransition(time,front).reveal>0)
  assert.equal(splatTransition(time,back).reveal,0)
  assert.equal(spaceMotion(time).fade,0)
  assert.equal(spaceMotion(LAST_ARRIVAL).fade,0)
})

test('all scene regions finish forming before the residual frame and labels clear', () => {
  for(const u of [0,.5,1])for(const v of [0,.5,1])for(const near of [0,.5,1]) {
    const delay=arrivalDelay(u,v,near)
    assert.equal(splatTransition(CLEANUP_START+1e-8,delay).reveal,1)
  }
  assert.equal(spaceMotion(CLEANUP_START).fade,0)
  assert.equal(spaceMotion(HANDOFF_END).fade,1)
  for(const elapsed of [0,4,14,120])assert.equal(splatTransition(generationMotion(elapsed).time,0).travel,0)
})

test('waiting starts with the full source frame and does not fabricate model geometry', () => {
  const first = generationMotion(0)
  assert.equal(first.scale, 1); assert.equal(first.yaw, 0); assert.equal(first.cloud, 0)
  for (const time of [.65, WAIT_POSITION, 14, 28, 1000]) {
    const state = generationMotion(time)
    assert.equal(state.separation, 0); assert.equal(state.shape, 0); assert.equal(state.depthCue, 0); assert.equal(state.fade, 0)
    assert.equal(state.stage,0)
  }
})

test('long waits continue information flow without restarting the photo', () => {
  for (const boundary of [WAIT_POSITION, GENERATION_PERIOD, GENERATION_PERIOD * 2]) {
    const before = generationMotion(boundary - .001), after = generationMotion(boundary + .001)
    assert.ok(Math.abs(before.yaw - after.yaw) < .001)
    assert.ok(Math.abs(before.scale - after.scale) < .001)
  }
  assert.equal(generationMotion(100).time, WAIT_POSITION)
})

test('real data enters continuously from any pending pose and aligns before revealing', () => {
  for (const elapsed of [.4, 2, 5, 14.2]) {
    const snapshot = generationMotion(elapsed), start = completionStart(elapsed)
    const first = completionMotion(snapshot,start,0)
    for (const key of ['sampling','separation','yaw','pitch','scale','encoding','depthCue','cloud','photo']) assert.ok(Math.abs(first[key]-snapshot[key])<1e-12)
    let previous = 0
    for (let t=0;t<=REVEAL_DURATION-start;t+=.05) {
      const state=completionMotion(snapshot,start+t,t)
      assert.ok(state.separation>=previous-1e-10)
      if(state.fade>0)assert.equal(state.shape,1)
      previous=state.separation
    }
  }
  assert.equal(spaceMotion(CROSSFADE_START).shape,1)
  assert.equal(spaceMotion(REVEAL_DURATION).fade,1)
})

test('portrait and landscape information fields remain finite with clamped sampling', () => {
  for (const [columns,rows] of [[4,12],[12,4]]) {
    const rgba=new Uint8Array(columns*rows*4).fill(255),original=new Uint8Array(rgba)
    const field=imageFlowField(rgba,columns,rows)
    assert.equal(field.measured,false)
    for(const u of [-1,0,.5,1,2])for(const v of [-1,0,.5,1,2]) {
      const value=depthAt(field.near,columns,rows,u,v)
      assert.ok(Number.isFinite(value)&&value>=0&&value<=1)
    }
    assert.equal(depthAt(field.near,columns,rows,1,1),field.near.at(-1))
    assert.deepEqual(rgba,original)
  }
})

test('final Gaussian depth drives the field and fills unobserved cells coherently', () => {
  const rgba=new Uint8Array(4*6*4).fill(128)
  const make=offset=>[{u:0,v:0,depth:2+offset},{u:.5,v:.5,depth:5+offset},{u:1,v:1,depth:20+offset}]
  const a=sceneFlowField(make(0),rgba,4,6),b=sceneFlowField(make(10),rgba,4,6)
  assert.equal(a.measured,true)
  assert.ok(a.depths.every(d=>Number.isFinite(d)&&d>0))
  assert.ok(a.depths[0]<a.depths.at(-1));assert.ok(a.near[0]>a.near.at(-1))
  assert.ok(b.depths[0]>a.depths[0]+9)
  const flat=sceneFlowField([{u:.5,v:.5,depth:3}],rgba,4,6)
  assert.ok(flat.near.every(Number.isFinite));assert.ok(flat.depths.every(d=>d===3))
  assert.throws(()=>sceneFlowField([],rgba,4,6),/深度/)
})

test('the image surface follows the calibrated source rays including unequal focal lengths', () => {
  const metadata={image_size:[200,100],intrinsic:[[180,0,90],[0,140,40],[0,0,1]]}
  for(const [u,v] of [[0,0],[.5,.5],[1,1]])for(const depth of [2,20]) {
    const [x,y,z]=sourceRay(u,v,depth,metadata)
    assert.equal(z,-depth)
    assert.ok(Math.abs((180*x/depth+90)/200-u)<1e-10)
    assert.ok(Math.abs((-140*y/depth+40)/100-v)<1e-10)
  }
})
