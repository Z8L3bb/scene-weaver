import {portalFrame} from './preview-portal.js'
import {SPLASH_BEGIN, SCREEN_FILLED, PORTAL_ENTRY_DURATION, portalEase, portalSceneMotion} from './portal-entry-motion.js'
import {devicePerformance} from './device-performance.js'

async function compactEntry({gallery,root,media,viewer,signal,skipSignal,duration}){
  const stage=viewer.renderer.domElement.closest('#app')||viewer.renderer.domElement.parentElement
  const rect=media.getBoundingClientRect(),bounds=stage.getBoundingClientRect()
  const initial=`inset(${Math.max(0,rect.top-bounds.top)}px ${Math.max(0,bounds.right-rect.right)}px ${Math.max(0,bounds.bottom-rect.bottom)}px ${Math.max(0,rect.left-bounds.left)}px round 45% 45% 6px 6px)`
  const original={opacity:stage.style.opacity,ui:stage.style.getPropertyValue('--portal-entry-ui'),gallery:gallery.style.opacity}
  const animations=[]
  const cancel=()=>animations.forEach(animation=>animation.cancel())
  const skip=()=>animations.forEach(animation=>animation.finish())
  let complete=false
  try{
    signal?.throwIfAborted();stage.style.opacity='1';stage.style.setProperty('--portal-entry-ui','0');root.classList.add('portal-revealing')
    animations.push(stage.animate([{clipPath:initial,opacity:.4},{clipPath:'inset(0px 0px 0px 0px round 0px)',opacity:1}],{duration,easing:'cubic-bezier(.22,1,.36,1)',fill:'forwards'}),gallery.animate([{opacity:1},{opacity:0}],{duration,easing:'ease-out',fill:'forwards'}))
    signal?.addEventListener('abort',cancel,{once:true});skipSignal?.addEventListener('abort',skip,{once:true});if(skipSignal?.aborted)skip()
    await Promise.all(animations.map(animation=>animation.finished));signal?.throwIfAborted();complete=true;gallery.style.opacity='0'
  }finally{
    signal?.removeEventListener('abort',cancel);skipSignal?.removeEventListener('abort',skip);cancel()
    stage.style.opacity=original.opacity
    if(original.ui)stage.style.setProperty('--portal-entry-ui',original.ui);else stage.style.removeProperty('--portal-entry-ui')
    if(!complete){gallery.style.opacity=original.gallery;root.classList.remove('portal-revealing')}
  }
}

// Retain the gallery as a defocused backdrop while the doorway opens into the scene.
export const PORTAL_UNFOLD_DURATION=(SCREEN_FILLED-SPLASH_BEGIN)*1000
export async function unfoldPortalScene({gallery,root,media,viewer,renderer,signal,skipSignal,reducedMotion=false}) {
  signal?.throwIfAborted()
  if(reducedMotion)return
  const profile=devicePerformance()
  if(profile.limited)return compactEntry({gallery,root,media,viewer,signal,skipSignal,duration:profile.portalDuration})
  const surface=viewer.renderer.domElement.parentElement
  const stage=surface.closest('#app') || surface
  const rect=media.getBoundingClientRect()
  const destination=surface.getBoundingClientRect()
  const width=destination.width,height=destination.height
  const geometry={x:rect.x+rect.width/2-destination.left,y:rect.y+rect.height/2-destination.top,radius:portalFrame(media.clientWidth,media.clientHeight).radius*rect.width/media.clientWidth,width,height}
  let frame=0,completed=false,rejectPending,composition=null,effectRenderer=null,target=null
  const original={opacity:stage.style.opacity,filter:gallery.style.filter,transform:gallery.style.transform,galleryOpacity:gallery.style.opacity,transition:gallery.style.transition,ui:stage.style.getPropertyValue('--portal-entry-ui')}
  const cancel=()=>{cancelAnimationFrame(frame);rejectPending?.(signal.reason||new DOMException('已取消','AbortError'))}
  try {
    const [THREE,{createImageSpace}]=await Promise.all([import('three'),import('./image-space.js')])
    signal?.throwIfAborted()
    target=await viewer.prepareVisualDestination(viewer.getViewState())
    signal?.throwIfAborted()
    composition=await createImageSpace({sourceUrl:viewer.sourceImageUrl,signal,frame:target.frame,particleBudget:12000,portalOrigin:[geometry.x/width*2-1,1-geometry.y/height*2,geometry.radius/width*2,geometry.radius/height*2]})
    signal?.throwIfAborted()
    effectRenderer=new THREE.WebGLRenderer({alpha:true,antialias:false,powerPreference:'low-power'})
    effectRenderer.outputColorSpace=THREE.SRGBColorSpace
    effectRenderer.setClearColor(0,0)
    effectRenderer.setPixelRatio(Math.min(devicePixelRatio||1,1.25,Math.sqrt(1000000/(width*height))))
    effectRenderer.setSize(width,height,false)
    const overlay=effectRenderer.domElement
    overlay.style.cssText=`position:fixed;left:${destination.left}px;top:${destination.top}px;width:${width}px;height:${height}px;pointer-events:none;z-index:10000;opacity:0`
    overlay.dataset.portalPresentation='lightweight'
    overlay.dataset.particles=String(composition.count)
    document.body.appendChild(overlay)
    const paint=time=>{
      composition.update(portalSceneMotion(time+SPLASH_BEGIN),overlay.width,overlay.height,target.camera,{pixelRatio:effectRenderer.getPixelRatio()})
      effectRenderer.clear();composition.render(effectRenderer,{particlesOnly:true})
    }
    paint(0)
    stage.style.opacity='1'
    gallery.style.transition='none'
    stage.style.setProperty('--portal-entry-ui','0')
    root.classList.add('portal-revealing','portal-unfolding')
    await new Promise((resolve,reject)=>{
      rejectPending=reject;signal?.addEventListener('abort',cancel,{once:true})
      let previous=performance.now(),elapsed=0
      const draw=now=>{
        if(signal?.aborted){cancel();return}
        if(skipSignal?.aborted){resolve();return}
        try {
          if(!document.hidden)elapsed+=Math.min(.05,Math.max(0,(now-previous)/1000))
          previous=now
          // Slow the same particle trajectory; overlap the pages instead of cutting.
          const story=elapsed/1.35
          paint(story)
          const defocus=portalEase(elapsed/1.8)
          const handoff=portalEase((story-2.1)/2.4)
          gallery.style.filter=`blur(${defocus*12}px)`
          gallery.style.opacity=String(1-handoff)
          overlay.style.opacity=String(portalEase(elapsed/.7))
          stage.style.setProperty('--portal-entry-ui',String(portalEase((story-3.7)/1.4)))
          if(elapsed<(PORTAL_ENTRY_DURATION-SPLASH_BEGIN)*1.35)frame=requestAnimationFrame(draw);else resolve()
        }catch(error){reject(error)}
      }
      draw(previous)
    })
    signal?.throwIfAborted()
    gallery.style.opacity='0';completed=true
  }finally{
    signal?.removeEventListener('abort',cancel);cancelAnimationFrame(frame)
    composition?.dispose();effectRenderer?.domElement.remove();effectRenderer?.dispose();effectRenderer?.forceContextLoss();target?.release()
    stage.style.opacity=original.opacity
    if(original.ui)stage.style.setProperty('--portal-entry-ui',original.ui)
    else stage.style.removeProperty('--portal-entry-ui')
    gallery.style.filter=original.filter;gallery.style.transform=original.transform;gallery.style.transition=original.transition
    gallery.style.removeProperty('clip-path');root.classList.remove('portal-unfolding')
    if(!completed){root.classList.remove('portal-revealing');gallery.style.opacity=original.galleryOpacity}
  }
}
