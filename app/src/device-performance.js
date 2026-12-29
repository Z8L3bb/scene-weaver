// Use capabilities as well as input type; a narrow desktop window is not a phone.
export function performanceProfile({coarse=false,width=1280,memory=8,saveData=false}={}) {
  const compact=coarse && width<=1100
  const limited=compact || memory<=4 || saveData
  return {compact,limited,previewRadius:limited?1:2,previewDetail:limited?1:2,
    previewRatio:limited?1:1.5,previewConcurrency:limited?1:2,
    sceneScale:limited?.75:2,scenePixels:limited?1_200_000:12_000_000,
    portalDuration:limited?900:null,coverMotion:!saveData}
}
export function devicePerformance(){return performanceProfile({
  coarse:globalThis.matchMedia?.('(pointer: coarse)').matches||false,
  width:globalThis.innerWidth||1280,memory:globalThis.navigator?.deviceMemory||8,
  saveData:globalThis.navigator?.connection?.saveData||false})}

// Render-duration samples exclude the first frame and idle time. Hysteresis
// prevents quality oscillation; user-selected quality remains the upper bound.
export class AdaptiveResolution {
  constructor(maximum=1,minimum=.5){this.reset(maximum,minimum)}
  reset(maximum,minimum=.5){this.maximum=maximum;this.minimum=Math.min(minimum,maximum);this.scale=maximum;this.samples=[];this.fast=0}
  sample(ms){
    if(!Number.isFinite(ms)||ms<=0)return null
    this.samples.push(ms)
    if(this.samples.length<18)return null
    const average=this.samples.reduce((a,b)=>a+b,0)/this.samples.length;this.samples=[]
    let next=this.scale
    if(average>38){next=Math.max(this.minimum,this.scale*.8);this.fast=0}
    else if(average<19){if(++this.fast>=5){next=Math.min(this.maximum,this.scale/.8);this.fast=0}}
    else this.fast=0
    if(Math.abs(next-this.scale)<.01)return null
    this.scale=next;return next
  }
}
