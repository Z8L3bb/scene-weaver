import {SPLASH_START,FIRST_ARRIVAL,CLEANUP_START,HANDOFF_END} from './gaussian-handoff.js'
export const RESTORE_END=2.2
export const SPLASH_BEGIN=2.5
export const SCREEN_FILLED=4.5
export const PORTAL_ENTRY_DURATION=SPLASH_BEGIN+HANDOFF_END-SPLASH_START
export const SOURCE_FRAME_SCALE=.9
const clamp=x=>Math.max(0,Math.min(1,x))
export const portalEase=x=>{const t=clamp(x);return t*t*(3-2*t)}
export function portalSceneMotion(elapsed){
  const time=SPLASH_START+Math.max(0,elapsed-SPLASH_BEGIN)
  return {time,stage:elapsed<SPLASH_BEGIN?0:time<FIRST_ARRIVAL?2:3,
    separation:0,shape:portalEase((time-SPLASH_START)/(HANDOFF_END-SPLASH_START)),
    sampling:1,expansion:portalEase((elapsed-SPLASH_BEGIN)/(SCREEN_FILLED-SPLASH_BEGIN)),
    yaw:0,pitch:0,scale:SOURCE_FRAME_SCALE,frameScale:SOURCE_FRAME_SCALE,
    encoding:0,depthCue:0,cloud:1,photo:0,
    fade:portalEase((time-CLEANUP_START)/(HANDOFF_END-CLEANUP_START))}
}
export function sourceRect(viewport,aspect){
  const height=Math.min(viewport.height,viewport.width/aspect)*SOURCE_FRAME_SCALE,width=height*aspect
  return {left:viewport.left+(viewport.width-width)/2,top:viewport.top+(viewport.height-height)/2,width,height}
}
export function portalOpeningShape(elapsed,initial,rectangle,viewport){
  const restored={center:rectangle.left+rectangle.width/2,halfWidth:rectangle.width/2,top:rectangle.top,spring:rectangle.top,bottom:rectangle.top+rectangle.height}
  const full={center:viewport.width/2,halfWidth:viewport.width/2+4,top:-4,spring:-4,bottom:viewport.height+4}
  const phase=elapsed<SPLASH_BEGIN?portalEase(elapsed/RESTORE_END):portalEase((elapsed-SPLASH_BEGIN)/(SCREEN_FILLED-SPLASH_BEGIN))
  const from=elapsed<SPLASH_BEGIN?initial:restored,to=elapsed<SPLASH_BEGIN?restored:full
  return Object.fromEntries(Object.keys(restored).map(key=>[key,from[key]+(to[key]-from[key])*phase]))
}
export function openingClip(shape,width,height){
  const {center,halfWidth,top,spring,bottom}=shape
  const points=[`${center-halfWidth}px ${bottom}px`]
  for(let i=0;i<=48;i++){
    const angle=Math.PI-i*Math.PI/48
    points.push(`${center+Math.cos(angle)*halfWidth}px ${spring-Math.sin(angle)*(spring-top)}px`)
  }
  points.push(`${center+halfWidth}px ${bottom}px`,points[0])
  return `polygon(evenodd,0px 0px,${width}px 0px,${width}px ${height}px,0px ${height}px,0px 0px,${points.join(',')},0px 0px)`
}
