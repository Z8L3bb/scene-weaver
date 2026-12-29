import { createIntroStrokeMotion } from './intro-stroke-motion.js'

// Reuse the original solid-stroke scatter springs, without the old whole-row tilt.
export function createLiteraryTextMotion(surface,signal){
  if(signal?.aborted)return
  const life=new AbortController(),options={signal:life.signal}
  const reduced=matchMedia('(prefers-reduced-motion: reduce)'),fine=matchMedia('(hover:hover) and (pointer:fine)')
  const originals=[],motions=[]
  for(const element of surface.querySelectorAll('.intro-copy h1,.intro-copy p')){
    const title=element.tagName==='H1'
    originals.push({element,nodes:[...element.childNodes].map(node=>node.cloneNode(true))})
    const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT),texts=[]
    while(walker.nextNode())texts.push(walker.currentNode)
    for(const text of texts){
      const fragment=document.createDocumentFragment()
      for(const part of text.data.split(/([\p{Script=Han}]+)/u)){
        if(!part)continue
        if(!/\p{Script=Han}/u.test(part)){fragment.append(document.createTextNode(part));continue}
        const span=document.createElement('span');span.className='literary-stroke-run';span.textContent=part;fragment.append(span)
      }
      text.replaceWith(fragment)
    }
    for(const span of element.querySelectorAll('.literary-stroke-run')){
      const motion=createIntroStrokeMotion(span,title?{title:true}:{radius:20,drag:10,spread:5,shear:4,maxOffset:10,maxAngle:14})
      if(motion)motions.push(motion)
    }
  }
  surface.dataset.strokeMotion='ready'
  let frame=0,previous=0,lastInput=-Infinity,dirty=true,disposed=false,lastPoint=null
  const pointer={x:0,y:0,vx:0,vy:0,turn:0,inside:false}
  const enabled=()=>!disposed&&!surface.hidden&&!document.hidden&&!reduced.matches&&fine.matches
  function reset(){
    cancelAnimationFrame(frame);frame=0;previous=0;lastInput=-Infinity;lastPoint=null
    pointer.inside=false;pointer.vx=pointer.vy=pointer.turn=0
    motions.forEach(motion=>motion.clear());surface.dataset.strokeMotion='idle'
  }
  function draw(now){
    frame=0;if(!enabled()){reset();return}
    const dt=previous?Math.min(.05,(now-previous)/1000):1/60;previous=now
    if(dirty){motions.forEach(motion=>motion.measure());dirty=false}
    const interaction=Math.exp(-Math.max(0,now-lastInput-50)/150)
    let moving=false
    for(const motion of motions)moving=motion.update(pointer,interaction,dt,innerWidth,innerHeight)||moving
    pointer.vx*=Math.exp(-dt*5);pointer.vy*=Math.exp(-dt*5);pointer.turn*=Math.exp(-dt*5)
    surface.dataset.strokeMotion=moving?'active':'idle'
    if(moving||interaction>.008)frame=requestAnimationFrame(draw);else previous=0
  }
  surface.addEventListener('pointermove',event=>{
    if(!enabled()||event.pointerType==='touch'||event.buttons)return
    const now=performance.now(),dt=lastPoint?Math.max(.016,(now-lastPoint.time)/1000):1/60
    const vx=lastPoint?Math.max(-1.5,Math.min(1.5,(event.clientX-lastPoint.x)/dt/900)):0
    const vy=lastPoint?Math.max(-1.5,Math.min(1.5,-(event.clientY-lastPoint.y)/dt/900)):0
    pointer.turn=Math.max(-1,Math.min(1,pointer.vx*vy-pointer.vy*vx));pointer.vx=vx;pointer.vy=vy
    pointer.x=event.clientX/innerWidth*2-1;pointer.y=1-event.clientY/innerHeight*2;pointer.inside=true
    lastPoint={x:event.clientX,y:event.clientY,time:now};lastInput=now
    if(!frame)frame=requestAnimationFrame(draw)
  },options)
  surface.addEventListener('pointerleave',()=>{pointer.inside=false;lastInput=-Infinity;lastPoint=null},options)
  for(const media of [reduced,fine])media.addEventListener('change',()=>{reset();dirty=true},options)
  document.addEventListener('visibilitychange',reset,options);window.addEventListener('blur',reset,options)
  const observer=new ResizeObserver(()=>{reset();dirty=true})
  for(const {element} of originals)observer.observe(element)
  document.fonts?.ready.then(()=>{if(!disposed)dirty=true})
  function dispose(){
    if(disposed)return
    reset();disposed=true;life.abort();observer.disconnect();motions.forEach(motion=>motion.dispose())
    for(const {element,nodes} of originals)element.replaceChildren(...nodes)
    delete surface.dataset.strokeMotion;signal?.removeEventListener('abort',dispose)
  }
  signal?.addEventListener('abort',dispose,{once:true})
  return {dispose,clear:reset}
}
