// Keep the dialogue composer above the on-screen keyboard without changing zoom.
export function installMobileViewport(){
  const viewport=globalThis.visualViewport;if(!viewport)return()=>{}
  let frame=0
  const update=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{
    const focused=document.activeElement?.matches('input,textarea,[contenteditable=true]')
    const keyboard=focused&&innerHeight-viewport.height>120
    document.documentElement.style.setProperty('--keyboard-height',`${keyboard?Math.max(0,innerHeight-viewport.height-viewport.offsetTop):0}px`)
    document.documentElement.style.setProperty('--usable-height',`${viewport.height}px`)
  })}
  viewport.addEventListener('resize',update);viewport.addEventListener('scroll',update);document.addEventListener('focusin',update);document.addEventListener('focusout',update);update()
  const dispose=()=>{cancelAnimationFrame(frame);viewport.removeEventListener('resize',update);viewport.removeEventListener('scroll',update);document.removeEventListener('focusin',update);document.removeEventListener('focusout',update)}
  window.addEventListener('pagehide',dispose,{once:true});return dispose
}
