import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advancePreviewView, previewCameraOffset, previewDoorTilt } from '../src/preview-view.js'
import { decodePreview } from '../src/point-previews.js'
import { previewMotion } from '../src/preview-motion.js'

test('micro preview starts at the current camera and stays within a small bounded orbit', () => {
  const anchor={yaw:.8,pitch:-.3,position:[1,2,3],fov:60}
  assert.deepEqual(previewMotion(anchor,0),anchor)
  const initial=previewMotion(anchor,1/60)
  assert.ok(Math.abs(initial.yaw-anchor.yaw)<.00001)
  for(let time=0;time<300;time+=.1){
    const pose=previewMotion(anchor,time)
    assert.ok(Math.abs(pose.yaw-anchor.yaw)<=.025+1e-12)
    assert.ok(Math.abs(pose.pitch-anchor.pitch)<=.01+1e-12)
    assert.deepEqual(pose.position,anchor.position)
    assert.equal(pose.fov,anchor.fov)
  }
  assert.equal(anchor.yaw,.8)
})

test('preview camera movement approaches the pointer smoothly at different frame rates', () => {
  let a={x:0,y:0},b={...a}
  const target={x:1,y:-.8}
  for(let n=0;n<60;n++)a=advancePreviewView(a,target,1/60)
  for(let n=0;n<30;n++)b=advancePreviewView(b,target,1/30)
  assert.ok(Math.abs(a.x-b.x)<1e-8 && Math.abs(a.y-b.y)<1e-8)
  const reversed=advancePreviewView(a,{x:-1,y:1},1/60)
  assert.ok(reversed.x<a.x && reversed.x>-.5)
  for(let n=0;n<80;n++)a=advancePreviewView(a,{x:0,y:0},1/60)
  assert.ok(Math.abs(a.x)<.00001)
})

test('door tilt responds on both axes, limits close geometry and becomes still for reduced motion', () => {
  const full=previewDoorTilt({x:1,y:1},.8,1)
  const close=previewDoorTilt({x:1,y:1},.15,1)
  assert.ok(full.yaw>close.yaw && full.pitch>close.pitch)
  assert.deepEqual(previewDoorTilt({x:1,y:1},.8,1,true),{yaw:0,pitch:0,lift:0})
  assert.deepEqual(previewDoorTilt({x:1,y:1},.8,0),{yaw:0,pitch:0,lift:0})
  const opposite=previewDoorTilt({x:-1,y:-1},.8,1)
  assert.equal(opposite.yaw,-full.yaw);assert.equal(opposite.pitch,-full.pitch)
  for(const near of [.01,.2,5]){
    const tilt=previewDoorTilt({x:20,y:-20},near,1)
    assert.ok(Math.abs(tilt.yaw)<=.055+1e-12 && Math.abs(tilt.pitch)<=.03025+1e-12 && tilt.lift<=.018)
  }
})

test('close geometry limits camera travel and reduced motion stays at the source view', () => {
  const normal=previewCameraOffset({x:1,y:1},0,.8,1)
  const close=previewCameraOffset({x:1,y:1},0,.15,1)
  assert.ok(close[0]<normal[0] && close[1]<normal[1])
  assert.deepEqual(previewCameraOffset({x:1,y:-1},20,.8,1,true),[0,0])
  assert.deepEqual(previewCameraOffset({x:1,y:-1},20,.8,0),[0,0])
  for(const time of [0,2,1000])for(const near of [.01,.2,5]) {
    const [x,y]=previewCameraOffset({x:20,y:-20},time,near,1)
    assert.ok(Math.abs(x)<=.03 && Math.abs(y)<=.018)
  }
})

function packet(metadata, count=metadata.count) {
  const json=new TextEncoder().encode(JSON.stringify(metadata)),offset=8+Math.ceil(json.length/4)*4
  const bytes=new ArrayBuffer(offset+count*28),view=new DataView(bytes)
  view.setUint32(0,0x31565053,true);view.setUint32(4,json.length,true)
  new Uint8Array(bytes,8,json.length).set(json)
  return bytes
}

test('dense previews decode with bounded metadata while older SPV1 previews remain usable', () => {
  const low={count:3,stride:7,lens:[1,1,.5,.5],aspect:1}
  assert.equal(decodePreview(packet(low)).detail,1)
  const high={...low,count:110592,detail:2,grid:[384,288],depth:[.6,2]}
  assert.equal(decodePreview(packet(high)).records.length,110592*7)
  assert.throws(()=>decodePreview(packet({...high,count:110593})),/不完整/)
  assert.throws(()=>decodePreview(packet({...high,grid:[1000,1000]})),/精度/)
  assert.throws(()=>decodePreview(packet({...high,depth:[1,.5]})),/深度/)
  assert.throws(()=>decodePreview(packet(high,3)),/不完整/)
})
