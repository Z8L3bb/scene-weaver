import * as THREE from 'three'
import { applyViewPose, calibratedProjection, sourceCameraPose } from './camera.js'
import { resolveTourFocus } from './agent-tour-perception.js'

const clamp=(value,min,max)=>Math.max(min,Math.min(max,value))

export function validateOpeningProfile(profile) {
  if(!profile?.start||!profile?.arrival||typeof profile.reason!=='string')throw new Error('入场方案无效')
  for(const [part,key,min,max] of [['start','side_ratio',-.28,.28],['start','back_ratio',.65,1.4],['start','height_ratio',-.04,.04],['start','zoom_ratio',.9,1.1],['arrival','right_ratio',-.05,.05],['arrival','forward_ratio',0,.06]]){
    const value=profile[part][key]
    if(!Number.isFinite(value)||value<min||value>max)throw new Error('入场站位超出范围')
  }
  for(const point of [profile.start.look_at,profile.arrival.look_at])if(!point||typeof point.label!=='string'||!point.label.trim()||![point.u,point.v].every(value=>Number.isFinite(value)&&value>=0&&value<=1))throw new Error('入场关注点无效')
  return profile
}

export function openingLook(state,point,metadata,depth,focus,limit=Math.PI/6) {
  const [w,h]=metadata.image_size,K=metadata.intrinsic
  const distance=(resolveTourFocus(depth,point)||depth?.median_ratio||1.8)*focus
  const x=(point.u*w-K[0][2])/K[0][0]*distance
  const y=(point.v*h-K[1][2])/K[1][1]*distance
  const dz=Math.max(.1*focus,distance-state.dolly)
  return {...state,yaw:clamp(-Math.atan2(x-state.panX,dz),-limit,limit),pitch:clamp(Math.atan2(-y-state.panY,Math.hypot(x-state.panX,dz)),-Math.PI/18,Math.PI/18)}
}

export function openingPose(base,profile,metadata,depth,focus,strength=1) {
  validateOpeningProfile(profile)
  const mixPoint=point=>({...point,u:.5+(point.u-.5)*strength,v:.5+(point.v-.5)*strength})
  const startLook=mixPoint(profile.start.look_at),arrivalLook=mixPoint(profile.arrival.look_at)
  const zoom=clamp(base.zoom*(1+(profile.start.zoom_ratio-1)*strength),.8,2.2)
  const anchorBase={...base,zoom,panX:profile.arrival.right_ratio*focus*strength,panY:0,dolly:Math.min(profile.arrival.forward_ratio,(depth?.near_ratio||0)*.04)*focus*strength}
  const anchor=openingLook(anchorBase,arrivalLook,metadata,depth,focus,Math.PI/15)
  const distance=(depth?.median_ratio||1.8)*focus
  const back=clamp((zoom/.82-1)*distance*(1+(profile.start.back_ratio-1)*strength),.6*focus,4.8*focus)
  const far=openingLook({...anchor,panX:profile.start.side_ratio*focus*strength,panY:profile.start.height_ratio*focus*strength,dolly:anchor.dolly-back},startLook,metadata,depth,focus)
  return {anchor,far,entryPath:{focus,depth,metadata,startLook,arrivalLook},validation:{strength},profile}
}

// Test actual reconstructed Gaussian centers in the proposed camera frustum.
// This is a visibility check, not a traversability map or collision claim.
export function openingVisibility(viewer,scene,state) {
  const source=viewer.mesh?.extSplats||viewer.mesh?.packedSplats
  if(!source?.getSplat||!viewer.camera)return null
  const camera=viewer.camera.clone(),canvas=viewer.renderer.domElement
  applyViewPose(camera,sourceCameraPose(scene.camera),state,'look')
  calibratedProjection(camera,scene.camera,canvas.clientWidth||canvas.width,canvas.clientHeight||canvas.height,state.zoom)
  viewer.mesh.updateMatrixWorld();camera.updateMatrixWorld()
  const point=new THREE.Vector3(),cells=new Set();let total=0,visible=0
  const stride=Math.max(1,Math.floor(viewer.mesh.numSplats/6000))
  for(let i=0;i<viewer.mesh.numSplats;i+=stride){
    const splat=source.getSplat(i);if(splat.opacity<.12)continue
    point.copy(splat.center).applyMatrix4(viewer.mesh.matrixWorld).project(camera);total++
    if(point.z>=-1&&point.z<=1&&Math.abs(point.x)<=1&&Math.abs(point.y)<=1){visible++;cells.add(Math.min(19,Math.floor((point.x+1)*10))+20*Math.min(11,Math.floor((point.y+1)*6)))}
  }
  return {visible_fraction:visible/Math.max(1,total),occupied_fraction:cells.size/240,sample_count:total}
}

export function selectOpeningPose(viewer,scene,base,profile,depth,focus) {
  let pose
  for(const strength of [1,.75,.5,.25,0]){
    pose=openingPose(base,profile,scene.camera,depth,focus,strength)
    const far=openingVisibility(viewer,scene,pose.far),arrival=openingVisibility(viewer,scene,pose.anchor)
    pose.validation={strength,far,arrival}
    if(!far||(far.visible_fraction>=.25&&far.occupied_fraction>=.025&&arrival.visible_fraction>=.08&&arrival.occupied_fraction>=.1))return pose
  }
  return pose
}
