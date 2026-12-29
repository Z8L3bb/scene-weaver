import { COVER_INTERVAL, COVER_FADE, coverProjects, nextCover } from './home-cover-data.js'
import baseArt from './assets/literary-hero-neutral-pages.png'
import garden from './assets/home-covers/garden.png'
import lotus from './assets/home-covers/lotus.png'
import grassland from './assets/home-covers/grassland.png'
import peach from './assets/home-covers/peach.png'
import village from './assets/home-covers/village.png'
import autumn from './assets/home-covers/autumn.png'
import snow from './assets/home-covers/snow.png'
import bamboo from './assets/home-covers/bamboo.png'
import './home-cover.css'
import motionProfiles from './home-cover-motion-profiles.json'

// Approved compositions are tied to their source images; newer versions automatically
// use their own source photograph. No project content is overwritten or generated here.
const artwork = new Map([
  ['/jobs/chat-20378a8d512b/versions/v-cd8473eb5aa84e79/assets/image.png', grassland],
  ['/jobs/chat-761361ade6dc/versions/v-881523baf4264548/assets/image.png', peach],
  ['/jobs/chat-e2bae1f9708e/versions/v-c8472d7658864ff2/assets/image.png', village],
  ['/jobs/chat-aee10126b55f/versions/v-d278f18811cc4e08/assets/image.png', autumn],
  ['/jobs/chat-a0900cb9c1ed/versions/v-0dbca793291a452f/assets/image.png', snow],
  ['/jobs/chat-c3dcf51c1388/versions/v-18bf2926a2994701/assets/image.png', bamboo],
  ['/jobs/chat-1d4c1abd6373/versions/v-d72bbe0a69c54c29/assets/image.png', garden],
  ['/jobs/chat-c9ac95b33b61/versions/v-3bc9a1f9c8174e1b/assets/image.png', lotus],
])
const ns = 'http://www.w3.org/2000/svg'
export function createHomeCover(intro, parentSignal) {
  const previewName=new URLSearchParams(location.search).get('cover-preview')?.replace('bamboo-depth','bamboo')
  // Keep the original animated favorites carousel as the homepage.
  // Book-turn experiments are retired; their old URLs fall through to that carousel.
  const previewSource=Object.keys(motionProfiles).find(url=>motionProfiles[url].name===previewName)
  const motions=new Map()
  function stopMotion(target){motions.get(target)?.dispose();motions.delete(target)}
  function stopMotions(){for(const effect of motions.values())effect.dispose();motions.clear()}
  const life = new AbortController(), signal = life.signal
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const stage = document.createElement('div'); stage.className = 'home-cover'; stage.setAttribute('aria-hidden','true')
  // These masks follow the existing book's page contour. No new book geometry.
  stage.innerHTML = `<svg viewBox="0 0 1536 1024" preserveAspectRatio="xMidYMid slice"><defs>
    <linearGradient id="cover-left" x1="0" x2="1"><stop stop-color="black"/><stop offset=".23" stop-color="white"/><stop offset="1" stop-color="white"/></linearGradient>
    <filter id="cover-edge" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="12"/></filter>
    <mask id="cover-scene" maskUnits="userSpaceOnUse" x="0" y="0" width="1536" height="1024"><path d="M440 -80H1620V823C1450 798 1380 729 1290 733C1185 739 1098 787 1050 842C1015 772 890 737 744 724C648 708 589 708 540 731L440 754Z" fill="url(#cover-left)" filter="url(#cover-edge)"/></mask>
    <linearGradient id="cover-veil" gradientUnits="userSpaceOnUse" x1="440" x2="850"><stop stop-color="#f7f4eb"/><stop offset=".25" stop-color="#f7f4eb"/><stop offset=".6" stop-color="#f7f4eb" stop-opacity=".65"/><stop offset="1" stop-color="#f7f4eb" stop-opacity="0"/></linearGradient>
    <linearGradient id="cover-top" x1="0" y1="0" x2="0" y2="1"><stop stop-color="white" stop-opacity=".18"/><stop offset=".34" stop-color="white" stop-opacity="0"/></linearGradient>
    <linearGradient id="cover-art-edge"><stop stop-color="black"/><stop offset=".14" stop-color="white"/></linearGradient>
    <mask id="cover-art" maskUnits="userSpaceOnUse" x="0" y="0" width="1536" height="1024"><rect x="610" y="0" width="926" height="900" fill="url(#cover-art-edge)"/></mask>
  </defs><g mask="url(#cover-scene)" class="cover-layers"></g></svg>`
  intro.querySelector('.literary-hero').after(stage)
  const layers = stage.querySelector('.cover-layers')
  const svg = stage.querySelector('svg')
  function resize(){const {width,height}=stage.getBoundingClientRect();if(!width||!height)return;const scale=Math.max(width/1536,height/1024),w=width/scale,h=height/scale;svg.setAttribute('viewBox',`${(1536-w)*(innerWidth<=650?.65:.5)} ${(1024-h)*.5} ${w} ${h}`)}
  const observer=new ResizeObserver(resize);observer.observe(stage);resize()
  let entries = [], current = null, active = null, incoming = null, animation = null, switching = false, timer = 0, refreshTimer = 0, disposed = false, suspended = false
  const cache = new Map(), failures = new Set()
  function node(tag, attrs) { const el = document.createElementNS(ns, tag); for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v)); return el }
  async function load(project) {
    if(cache.has(project.key))return cache.get(project.key)
    const promise = (async () => {
      const src = artwork.get(project.url) || project.url
      const response = await fetch(src,{signal}); if(!response.ok)throw new Error('Cover unavailable')
      const objectURL = URL.createObjectURL(await response.blob())
      const image = new Image(); image.src = objectURL
      try { await image.decode(); if(disposed)throw new Error('Cover disposed'); return {url:objectURL,art:artwork.has(project.url),clean:artwork.has(project.url)&&src!==garden&&src!==lotus} }
      catch(error) { URL.revokeObjectURL(objectURL); throw error }
    })()
    cache.set(project.key,promise)
    promise.catch(()=>{cache.delete(project.key);failures.add(project.key)})
    return promise
  }
  function makeLayer(asset) {
    const group=node('g',{'data-cover-kind':asset.art?'composite':'source'})
    // Normal projects use a full-resolution photograph softly meeting the original
    // paper contour; approved art adds the more carefully composed scene on top.
    if(asset.art){
      group.append(node('image',{href:baseArt,x:0,y:0,width:1536,height:1024,preserveAspectRatio:'none'}))
      group.append(node('image',{href:asset.url,x:0,y:0,width:1536,height:1024,preserveAspectRatio:'none',...(!asset.clean?{mask:'url(#cover-art)'}:{})}))
    } else {
      group.append(node('rect',{x:440,y:-20,width:1120,height:900,fill:'#f7f4eb'}))
      group.append(node('image',{href:asset.url,x:450,y:-35,width:1115,height:905,preserveAspectRatio:'xMidYMid slice'}))
      group.append(node('rect',{x:440,y:0,width:1120,height:900,fill:'url(#cover-top)'}))
      group.append(node('rect',{x:440,y:-20,width:1120,height:920,fill:'url(#cover-veil)'}))
    }
    return group
  }
  function trim() {
    const keep=new Set([current?.key])
    const next=nextCover(entries,current?.key,failures);if(next)keep.add(next.key)
    for(const [key,promise] of cache)if(!keep.has(key)){cache.delete(key);promise.then(asset=>URL.revokeObjectURL(asset.url)).catch(()=>{})}
    if(next&&!disposed)load(next).catch(()=>{})
  }
  function schedule(delay=COVER_INTERVAL-COVER_FADE) {
    clearTimeout(timer);timer=0
    if(!disposed&&!suspended&&!document.hidden&&!reduced.matches&&entries.length>1&&!switching)timer=setTimeout(()=>{timer=0;advance()},delay)
  }
  async function show(project) {
    if(disposed||switching||current?.key===project?.key)return
    switching=true;clearTimeout(timer)
    try {
      const asset=await load(project)
      if(disposed)return
      if(!entries.some(p=>p.key===project.key)){switching=false;schedule(0);return}
      incoming=makeLayer(asset);incoming.style.opacity='0';layers.append(incoming)
      // Both scenes remain alive during the dissolve; the entering scene starts now.
      if(asset.art&&motionProfiles[project.url]){
        const target=incoming
        import('./home-cover-motion.js').then(async ({mountCoverMotion})=>{
          if(disposed||!target.isConnected)return
          const effect=await mountCoverMotion(target,asset.url,signal,motionProfiles[project.url],asset.clean)
          if(disposed||!target.isConnected)effect?.dispose();else if(effect)motions.set(target,effect)
        }).catch(()=>{})
      }
      intro.dataset.coverState='dissolving'
      animation=incoming.animate([{opacity:0},{opacity:1}],{duration:reduced.matches?0:COVER_FADE,easing:'cubic-bezier(.4,0,.6,1)',fill:'forwards'})
      if(document.hidden||suspended)animation.pause()
      await animation.finished
      if(disposed)return
      stopMotion(active)
      active?.remove();active=incoming;incoming=null;active.style.opacity='1';animation.cancel();animation=null
      current=project;intro.dataset.coverProject=project.id;intro.dataset.coverState='ready';switching=false
      trim();schedule()

    }catch { if(disposed)return;stopMotion(incoming);incoming?.remove();incoming=null;animation=null;switching=false;schedule(COVER_INTERVAL) }
  }
  function advance(){const next=nextCover(entries,current?.key,failures);if(next)show(next)}
  function reset(){stopMotions();animation?.cancel();animation=null;incoming?.remove();incoming=null;active?.remove();active=null;current=null;switching=false;clearTimeout(timer);intro.dataset.coverState='fallback';delete intro.dataset.coverProject}
  async function refresh() {
    if(disposed)return
    try {
      const response=await fetch('/jobs?showcase=true',{signal,cache:'no-store'});if(!response.ok)throw new Error('Collection unavailable')
      const payload=await response.json();if(disposed)return
      entries=coverProjects(payload.jobs,location.origin)
      if(previewSource)entries=entries.filter(project=>project.url===previewSource)
      failures.clear();intro.dataset.coverCount=String(entries.length)
      if(!entries.length)reset()
      else if(!switching&&(!current||!entries.some(p=>p.key===current.key)))advance()
      else if(!switching&&!timer)schedule()
    }catch { /* Keep the last good cover through temporary API failure. */ }
    if(!disposed)refreshTimer=setTimeout(refresh,12000)
  }
  function visibility(){clearTimeout(timer);if(document.hidden||suspended)animation?.pause();else {animation?.play();schedule(COVER_INTERVAL)}}
  const options={signal}
  document.addEventListener('visibilitychange',visibility,options)
  reduced.addEventListener('change',()=>{if(reduced.matches){clearTimeout(timer);animation?.finish()}else schedule(COVER_INTERVAL)},options)
  window.addEventListener('pagehide',()=>{suspended=true;visibility()},options)
  window.addEventListener('pageshow',()=>{suspended=false;visibility()},options)
  function dispose(){if(disposed)return;disposed=true;stopMotions();clearTimeout(timer);clearTimeout(refreshTimer);animation?.cancel();life.abort();observer.disconnect();stage.remove();for(const promise of cache.values())promise.then(asset=>URL.revokeObjectURL(asset.url)).catch(()=>{});cache.clear();intro.dataset.coverState='disposed'}
  if(parentSignal.aborted){dispose();return}
  parentSignal.addEventListener('abort',dispose,{once:true})
  refresh()
  return {dispose}
}
