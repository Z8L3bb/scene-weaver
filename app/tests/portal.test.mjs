import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { calibratedProjection, sourceCameraPose } from '../src/camera.js'
import { portalFrame, portalParticles, portalPoint, portalDistance, portalCompletion, portalViewportFit } from '../src/preview-portal.js'

test('orbiting fragments use discarded scene-border colors and exclude the center', () => {
  const records=new Float32Array([
    .40,0,1,.20,.10,.05,.8,
    0,.42,1,.4,.6,.9,.9,
    0,0,1,.1,.4,.2,1,
    .48,.48,1,.6,.8,.3,.95,
  ])
  const preview={records,lens:[1,1,.5,.5],aspect:1}
  const fragments=portalParticles(preview)
  const borderColors=new Set([0,7,21].map(offset=>[...records.subarray(offset+3,offset+6)].join(',')))
  assert.ok(fragments.length>0 && fragments.every(Number.isFinite))
  for(let offset=0;offset<fragments.length;offset+=7){
    assert.ok(borderColors.has([...fragments.subarray(offset+3,offset+6)].join(',')))
    assert.ok(fragments[offset+6]>0 && fragments[offset+6]<=1)
  }
  assert.deepEqual(portalParticles(preview),fragments)
  assert.ok(portalParticles(preview,1).length<=3*7)
  assert.equal(portalParticles({...preview,records:records.subarray(14,21)}).length,0)
})

test('rim budget and thickness stay the same for sparse and dense border samples', () => {
  const point=[.4,0,1,.3,.5,.7,.2]
  const lens=[1,1,.5,.5]
  const sparse=portalParticles({records:new Float32Array(point),lens,aspect:1})
  const dense=portalParticles({records:new Float32Array(Array.from({length:120},()=>[...point.slice(0,6),.99]).flat()),lens,aspect:1})
  assert.equal(sparse.length,3600*7)
  assert.deepEqual(sparse,dense)
  // Uniform perimeter coverage and fixed lane widths, independent of the crop.
  for(let i=0;i<3600;i++){
    assert.ok(Math.abs(sparse[i*7]-i/3600*Math.PI*2)<1e-6)
    assert.ok(sparse[i*7+1]>=0 && sparse[i*7+1]<=1)
  }
  assert.equal(portalParticles({records:new Float32Array(point),lens,aspect:1},25).length,25*7)
})

test('side completion returns continuously to genuine depth at the central doorway', () => {
  assert.equal(portalCompletion(0),0)
  assert.equal(portalCompletion(1),1)
  for(let d=0;d<=1;d+=.01){
    assert.equal(portalCompletion(d),portalCompletion(-d))
    assert.ok(portalCompletion(d)>=portalCompletion(d-.01))
    assert.ok(portalCompletion(d)-portalCompletion(d-.01)<.021)
  }
  // Flattening scales every camera coordinate equally, preserving source rays.
  for(const depth of [.2,.7,1,2,4])for(const distance of [0,.4,1]){
    const scale=1+(1/depth-1)*portalCompletion(distance)
    assert.ok(Math.abs(.3*scale/(depth*scale)-.3/depth)<1e-12)
    if(distance===1)assert.ok(Math.abs(depth*scale-1)<1e-12)
  }
})

test('the arched rim closes continuously around a rounded crown, straight jambs and flat threshold', () => {
  let previous=portalPoint(0)
  for(let index=1;index<=1000;index++){
    const point=portalPoint(index/1000)
    assert.ok(Math.abs(portalDistance(...point))<1e-10)
    assert.ok(Math.hypot(point[0]-previous[0],point[1]-previous[1])<.008)
    previous=point
  }
  assert.ok(portalDistance(0,.95)<0)
  assert.ok(portalDistance(.8,1)>0)
  assert.ok(portalDistance(0,-1.15)>0)
  assert.equal(portalDistance(.82,-.5),0)
})

test('full Gaussians and preview rays project to the same opening, including off-center intrinsics', () => {
  for(const [sourceWidth,sourceHeight] of [[1024,1024],[1280,720],[720,1280]]){
    const metadata={intrinsic:[[800,0,sourceWidth*.46],[0,900,sourceHeight*.53],[0,0,1]],extrinsic:[[1,0,0,0],[0,1,0,0],[0,0,1,0]],image_size:[sourceWidth,sourceHeight],disparity:[.01,.1]}
    const pose=sourceCameraPose(metadata),camera=new THREE.PerspectiveCamera(50,1,.01,1000)
    camera.position.copy(pose.position);camera.quaternion.copy(pose.quaternion);camera.updateMatrixWorld()
    const opening=portalFrame(760,552,sourceWidth/sourceHeight)
    const start={fit:Math.max(opening.radius*2*.82/sourceWidth,opening.radius*2*1.10/sourceHeight),x:720,y:490}
    calibratedProjection(camera,metadata,1440,1000,1,{fit:start.fit,offsetX:start.x-720,offsetY:start.y-500})
    for(const [x,y,z] of [[.1,.2,1],[-.4,.1,2],[.15,-.2,.7]]){
      const pixel=new THREE.Vector3(x,y,z).project(camera)
      const u=x/z*800+sourceWidth*.46,v=y/z*900+sourceHeight*.53
      const previewX=720+(u/sourceWidth-.5)*760*opening.fit[0]
      const previewY=490+(v/sourceHeight-.5)*552*opening.fit[1]
      assert.ok(Math.abs((pixel.x+1)*720-previewX)<1e-8)
      assert.ok(Math.abs((1-pixel.y)*500-previewY)<1e-8)
    }
  }
})

test('the prepared inside view fills the viewport with a small coverage margin', () => {
  for(const [width,height] of [[1440,1000],[390,844],[1920,1080]])for(const [sourceWidth,sourceHeight] of [[1024,1024],[1280,720],[720,1280]]){
    const fit=portalViewportFit(width,height,sourceWidth,sourceHeight)
    assert.ok(sourceWidth*fit>width && sourceHeight*fit>height)
    assert.ok(fit/Math.max(width/sourceWidth,height/sourceHeight)<=1.05)
  }
})
