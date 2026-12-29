import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {openingPose,openingVisibility,selectOpeningPose,validateOpeningProfile} from '../src/agent-opening-pose.js'
import {walkInState,WALK_IN_END_MS} from '../src/agent-tour-visit.js'
import {createWorkbenchTour} from '../src/workbench-tour.js'
import {sourceCameraPose} from '../src/camera.js'

const camera={extrinsic:[[1,0,0,0],[0,1,0,0],[0,0,1,0]],disparity:[.1,.5],image_size:[512,512],intrinsic:[[500,0,256],[0,500,256],[0,0,1]]}
const scene={id:'room:scene',camera},base={yaw:0,pitch:0,panX:0,panY:0,dolly:0,zoom:1.7}
const depth={columns:8,rows:6,depth_ratio_grid:Array(48).fill(1.5),near_ratio:1,median_ratio:1.5,far_ratio:2}
const profile={reason:'右侧远观再靠近窗边',start:{side_ratio:.2,back_ratio:1.1,height_ratio:.02,zoom_ratio:1,look_at:{label:'房间主体',u:.5,v:.45}},arrival:{right_ratio:.03,forward_ratio:.02,look_at:{label:'窗边',u:.6,v:.45}}}
const record={status:'ready',scene_id:scene.id,scene_binding:{scene_id:scene.id},provider_id:'native-opening',scene_key:'bound-scene',profile}

test('image-directed entrance uses the chosen side, arrival, gaze and fixed lens all the way into the scene',()=>{
  const right=openingPose(base,profile,camera,depth,2),left=openingPose(base,{...profile,start:{...profile.start,side_ratio:-.2}},camera,depth,2)
  assert.ok(right.far.panX>0&&left.far.panX<0)
  assert.notEqual(right.far.yaw,left.far.yaw)
  assert.equal(right.anchor.panX,.06);assert.equal(right.anchor.dolly,.04)
  assert.notEqual(right.anchor.yaw,0)
  assert.deepEqual(walkInState(500,right.far,right.anchor,right.entryPath),right.far)
  assert.deepEqual(walkInState(WALK_IN_END_MS,right.far,right.anchor,right.entryPath),right.anchor)
  for(const time of [1500,4000,8000,10500]){
    const state=walkInState(time,right.far,right.anchor,right.entryPath)
    assert.ok(Object.values(state).every(Number.isFinite));assert.equal(state.zoom,right.anchor.zoom)
    assert.ok(state.dolly>=right.far.dolly&&state.dolly<=right.anchor.dolly)
  }
})

test('a center entrance remains finite when the model selects no lateral movement',()=>{
  const pose=openingPose(base,{...profile,start:{...profile.start,side_ratio:0,height_ratio:0},arrival:{...profile.arrival,right_ratio:0,forward_ratio:0}},camera,depth,2)
  for(let time=0;time<=11000;time+=100){
    const state=walkInState(time,pose.far,pose.anchor,pose.entryPath)
    assert.ok(Object.values(state).every(Number.isFinite));assert.equal(state.panX,0)
  }
  assert.throws(()=>validateOpeningProfile({...profile,start:{...profile.start,back_ratio:8}}))
})

test('entrance visibility projects actual Gaussian centers at the proposed pose',()=>{
  const source=sourceCameraPose(camera),points=[]
  for(let y=-.8;y<=.8;y+=.08)for(let x=-.8;x<=.8;x+=.08)points.push(source.position.clone().addScaledVector(source.forward,3).add(new THREE.Vector3(x,y,0)))
  const viewer={camera:new THREE.PerspectiveCamera(50,1,.01,100),renderer:{domElement:{width:1280,height:800}},mesh:{numSplats:points.length,matrixWorld:new THREE.Matrix4(),updateMatrixWorld(){},extSplats:{getSplat:i=>({center:points[i],opacity:.8})}}}
  const pose=selectOpeningPose(viewer,scene,base,profile,depth,2)
  const visibility=openingVisibility(viewer,scene,pose.far)
  assert.ok(visibility.sample_count>300)
  assert.ok(visibility.visible_fraction>.5)
  assert.ok(visibility.occupied_fraction>.025)
  assert.equal(pose.profile,profile)
})

function fixture(capture){
  let state={...base}
  const viewer={renderer:{domElement:{}},setViewState:value=>{state={...value}},getViewState:()=>({...state})}
  const preparation={abort:new AbortController(),sessionId:'fresh-exploration',promise:Promise.resolve(null)}
  let started
  const controller=createWorkbenchTour(viewer,scene,{base:'',jobId:'room',versionId:'scene',opening:record,preparation,capture,
    poseFor:()=>({...openingPose(base,profile,camera,depth,2),baseAnchor:base,depth,entryMode:'distant'}),
    createVisit:(viewer,scene,options)=>{started=options;return{active:true,start(){},stop(){},dispose(){}}},
  })
  return {viewer,controller,get started(){return started}}
}

test('real raster validation softens an empty view and uses that exact pose when playback starts',async()=>{
  let count=0
  const f=fixture(async()=>({coverage:++count===1?{background_fraction:.99,center_background_fraction:.99}:{background_fraction:.5,center_background_fraction:.1}}))
  const validated=await f.controller.verifyOpening()
  assert.equal(validated.validation.attempts,2)
  assert.equal(validated.validation.strength,.5)
  f.controller.start()
  assert.deepEqual(f.started.entryFar,validated.far)
  assert.deepEqual(f.started.entryAnchor,validated.anchor)
  assert.equal(f.started.opening.provider_id,'native-opening')
  assert.equal(profile.start.side_ratio,.2,'validation must never rewrite the cached model decision')
  f.controller.dispose()
})

test('manual takeover cancels a pending initial-frame check without restoring or moving the camera later',async()=>{
  let resolve
  const f=fixture(()=>new Promise(done=>{resolve=done}))
  const pending=f.controller.verifyOpening()
  await new Promise(setImmediate)
  f.viewer.setViewState({...base,yaw:.15});f.controller.stop('manual')
  const manual=f.viewer.getViewState()
  resolve({coverage:{background_fraction:0,center_background_fraction:0}})
  await assert.rejects(pending,{name:'AbortError'})
  assert.deepEqual(f.viewer.getViewState(),manual)
  assert.equal(f.started,undefined)
  f.controller.dispose()
})
