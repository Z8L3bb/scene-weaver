import { unfoldPortalScene } from './portal-scene-entry.js'
import { fetchJson, postJson } from './api-client.js'
import { createPointPreviews } from './point-previews.js'
import { localRead, localWrite, localRemove, storageKey } from './local-state.js'
import { advanceCarousel, carouselPose, nearestTurn, wrapIndex } from './carousel-motion.js'
import { portalFrame, PORTAL_AXES } from './preview-portal.js'
import { devicePerformance } from './device-performance.js'

const $ = id => document.getElementById(id)
const renderer = createPointPreviews($('spaces-cloud-canvas'), $('spaces-track'))
const lifecycle = new AbortController()
const profile=devicePerformance()
let projects = [], shown = [], active = 0, generation = 0, loading = 0
const queue = [], requests = new Set(), previewPending = new Set()
let needed = new Set(), position = 0, target = 0, velocity = 0, frame = 0, previousFrame = 0
let automatic = 0, manuallyPaused = false, hovering = false, drag = null, suppressClick = 0, lastWheel = 0
const CYCLE = 6500
const UNDO_DURATION = 8000
const motion = matchMedia('(prefers-reduced-motion: reduce)')
let assistantModule = null
let removing = false, restoring = false, entering = false, entryAbort = null, workspaceActive = false, undoTimer = 0
const undoKey=storageKey(location.origin,'preview-deletions')
let deleted=localRead(undoKey,[])
if(!Array.isArray(deleted))deleted=[]
deleted=deleted.filter(item=>typeof item?.trash_id==='string' && typeof item?.job_id==='string' && typeof item?.name==='string' && Number.isFinite(item.expires_at) && item.expires_at>Date.now()).slice(-20)
localWrite(undoKey,deleted)
const creationLinks = [...document.querySelectorAll('.spaces-create')]
const cancelEntry=document.createElement('button');cancelEntry.id='portal-cancel';cancelEntry.textContent='返回预览';cancelEntry.hidden=true
const skipEntry=document.createElement('button');skipEntry.id='portal-skip';skipEntry.textContent='跳过入场动画';skipEntry.hidden=true;document.body.append(skipEntry)
let skipTransition=null
skipEntry.onclick=()=>skipTransition?.abort()
$('spaces-exhibition').querySelector('.spaces-navigation').appendChild(cancelEntry)
cancelEntry.onclick=()=>entryAbort?.abort(new DOMException('返回预览','AbortError'))
$('spaces-position').classList.remove('sr-only')
$('spaces-position').before($('spaces-delete'))
$('spaces-title').textContent='文字里的远方，在这里。'
document.querySelector('.spaces-introduction p').textContent='选择一个场景，走进文字描绘的世界。'
$('spaces-track').setAttribute('aria-label','场景拱门展廊，可拖动或使用方向键选择')
$('spaces-track').setAttribute('aria-roledescription','场景展廊')
async function openCreation(options) {
  if(removing || restoring || entering || workspaceActive)return
  creationLinks.forEach(link => link.setAttribute('aria-busy', 'true'))
  try {
    assistantModule ||= import('./chat.js').catch(error => { assistantModule = null; throw error })
    const assistant = await assistantModule
    await assistant.ready
    await assistant.openPreviewCreation(options)
  } catch {
    notice('成景助手暂时未能展开，请再次点击下方创作入口重试。')
  } finally {
    creationLinks.forEach(link => link.removeAttribute('aria-busy'))
  }
}
creationLinks.forEach(link => link.addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  openCreation()
}))

function notice(text) { $('spaces-notice').textContent = text; $('spaces-notice').hidden = !text }
function pauseReason() {
  return document.hidden ? 'hidden' : workspaceActive ? 'workspace' : entering ? 'entering' : $('assistant').open ? 'dialog' : removing || restoring ? 'deleting' : motion.matches ? 'motion' : manuallyPaused ? 'manual' : drag || hovering || $('spaces-search') === document.activeElement || $('spaces-exhibition').contains(document.activeElement) && document.activeElement.matches(':focus-visible') ? 'interaction' : ''
}
function scheduleAuto() {
  clearTimeout(automatic); automatic = 0
  const reason=pauseReason(), moving=Math.abs(position-target)>.0003 || Math.abs(velocity)>.003
  const media=$('spaces-track').children[active]?.querySelector('.space-media')
  const ready=!renderer || renderer.has(media) || media?.dataset.loadError
  const running=shown.length>1 && !reason && !moving && ready
  $('spaces-preview').dataset.autoplay=running ? 'running' : 'paused'
  $('spaces-preview').dataset.pauseReason=reason || (moving ? 'moving' : '')
  $('spaces-play').disabled=shown.length<2 || motion.matches || removing || restoring || entering
  $('spaces-play').setAttribute('aria-pressed',String(manuallyPaused))
  $('spaces-play').setAttribute('aria-label',manuallyPaused ? '继续轮播' : '暂停轮播')
  $('spaces-play').textContent=manuallyPaused ? '▷' : 'Ⅱ'
  if(running)automatic=setTimeout(()=>selectTurn(target+1,true,true),CYCLE)
}
function updateActions() {
  const moving=$('spaces-track').dataset.moving==='true',project=shown[active]
  $('spaces-delete').hidden=project?.permissions?.write===false
  $('spaces-delete').disabled=!project || project?.permissions?.write===false || moving || removing || restoring || entering
  $('spaces-delete').setAttribute('aria-label',project ? `删除“${project.name}”，可撤销` : '删除中央作品，可撤销')
  $('spaces-prev').disabled=$('spaces-next').disabled=shown.length<2 || removing || restoring || entering
  $('spaces-search').disabled=removing || restoring || entering
  creationLinks.forEach(link=>link.setAttribute('aria-disabled',String(removing || restoring || entering)))
}
function prefetch() {
  if(lifecycle.signal.aborted || !renderer || !shown.length || entering || workspaceActive)return
  const cards=[...$('spaces-track').children]
  const indices=[active,wrapIndex(active+1,shown.length),wrapIndex(active-1,shown.length),...(profile.previewRadius>1?[wrapIndex(active+2,shown.length),wrapIndex(active-2,shown.length)]:[]),wrapIndex(Math.round(position),shown.length)]
  needed=new Set([...new Set(indices)].map(index=>cards[index]?.querySelector('.space-media')).filter(Boolean))
  renderer.retain(needed)
  for(const media of needed) {
    const detail=media.parentElement.dataset.selected==='true' && !media.dataset.detailUnavailable ? profile.previewDetail : 1
    if(renderer.detail(media)>=detail || previewPending.has(media) || media.dataset.loadError || renderer.animating(media) || (removing || restoring) && renderer.has(media))continue
    const project=shown.find(item=>item.job_id===media.dataset.jobId)
    previewPending.add(media);queue.push({project,media,detail,revision:generation})
  }
  pump()
}
function paintOrbit() {
  if(workspaceActive)return
  const track=$('spaces-track'),rect=track.getBoundingClientRect(),travel=Math.min(1,Math.abs(velocity)*.55+(drag ? .35 : 0))
  const dimensions=[...track.children].map(card=>({card,width:card.clientWidth,height:card.clientHeight}))
  for(const [index,{card,width,height}] of dimensions.entries()) {
    const pose=carouselPose(index,position,shown.length,rect.width,rect.height)
    card.style.setProperty('--orbit-x',`${pose.screenX}px`);card.style.setProperty('--orbit-y',`${pose.screenY}px`)
    card.style.setProperty('--orbit-scale',pose.scale);card.style.setProperty('--orbit-yaw',`${pose.yaw}rad`)
    card.style.opacity=String(pose.emphasis);card.style.zIndex=String(Math.round(1000-pose.z))
    card.dataset.depth=String(Math.round(pose.z));card.dataset.distance=String(pose.distance)
    card.dataset.visible=String(pose.visible);card.style.pointerEvents=pose.visible ? '' : 'none'
    const radius=portalFrame(width,height).radius
    card.style.setProperty('--portal-width',`${radius*2*PORTAL_AXES[0]}px`)
    card.style.setProperty('--portal-height',`${radius*2*PORTAL_AXES[1]}px`)
    const margin=Math.max(0,width/2-radius*PORTAL_AXES[0]-34)
    card.style.clipPath=`inset(-70px ${margin}px -90px ${margin}px)`
    renderer?.pose(card.querySelector('.space-media'),pose,travel)
  }
  track.dataset.moving=String(Math.abs(position-target)>.0003 || Math.abs(velocity)>.003 || Boolean(drag?.moved))
  updateActions()
}
function animate(now) {
  frame=0
  if(document.hidden || $('assistant').open || workspaceActive)return
  const elapsed=previousFrame ? (now-previousFrame)/1000 : 1/60;previousFrame=now
  if(!drag)({position,velocity}=advanceCarousel(position,velocity,target,elapsed))
  paintOrbit()
  if(!drag && $('spaces-track').dataset.moving==='true')frame=requestAnimationFrame(animate)
  else { previousFrame=0;scheduleAuto() }
}
function selectTurn(next,smooth=true,autoplay=false,initializing=false) {
  if(!shown.length || removing || entering || restoring && !initializing)return
  target=next;active=wrapIndex(Math.round(target),shown.length)
  const cards=[...$('spaces-track').children]
  cards.forEach((card,index)=>{
    card.dataset.selected=String(index===active);card.tabIndex=index===active ? 0 : -1
    card.setAttribute('aria-label',`${shown[index].name}，${index===active ? '穿过传送门，进入场景' : '点击移至中央'}`)
  })
  $('spaces-position').setAttribute('aria-live',autoplay ? 'off' : 'polite')
  $('spaces-position').textContent=`${String(active+1).padStart(2,'0')} / ${String(shown.length).padStart(2,'0')}`
  $('spaces-prev').disabled=$('spaces-next').disabled=shown.length<2
  if(!smooth || motion.matches){position=target;velocity=0}
  prefetch();paintOrbit();scheduleAuto()
  if(!frame && !motion.matches && position!==target)frame=requestAnimationFrame(animate)
}
function select(index,smooth=true,initializing=false) {selectTurn(nearestTurn(index,target,shown.length),smooth,false,initializing)}

function resetEntrance() {
  const controller=entryAbort;entryAbort=null
  controller?.abort(new DOMException('返回预览','AbortError'))
  entering=false;renderer?.resetEntrance();renderer?.pause(false)
  $('spaces-preview').style.removeProperty('opacity')
  delete $('spaces-preview').dataset.entering
  delete $('spaces-preview').dataset.preparing
  cancelEntry.hidden=true
  skipEntry.hidden=true;skipTransition=null
  for(const card of $('spaces-track').children){
    delete card.dataset.entering;card.removeAttribute('aria-busy')
    const media=card.querySelector('.space-media');delete media.dataset.entryKind;delete media.dataset.entryApproach
  }
  for(const hint of document.querySelectorAll('.portal-caption>span'))hint.textContent='点击，进入场景'
  updateActions();scheduleAuto();prefetch()
}
async function enterPortal(card,{pushHistory=true}={}) {
  if(entering)return
  const project=projects.find(item=>item.job_id===card.dataset.jobId)
  if(!project?.scene_ready){location.assign(card.href);return}
  entering=true;card.setAttribute('aria-busy','true')
  const metrics={started:performance.now(),compact:profile.limited,phase:'loading'}
  window.scenePerformance={entry:metrics}
  queue.length=0;requests.forEach(controller=>controller.abort())
  $('spaces-preview').dataset.preparing='true';cancelEntry.hidden=false
  card.querySelector('.portal-caption>span').textContent='正在打开空间…'
  scheduleAuto();updateActions();notice('')
  cancelAnimationFrame(frame);frame=0
  const controller=new AbortController(),signal=controller.signal;entryAbort=controller
  signal.addEventListener('abort',()=>{
    if(entryAbort!==controller)return
    resetEntrance()
    if(signal.reason?.name!=='AbortError')notice('场景读取暂时没有进展，请检查网络后再次点击拱门。')
  },{once:true})
  let timer
  const touchDeadline=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(new Error('空间读取超时')),profile.limited?90000:45000)}
  touchDeadline()
  const limit=setTimeout(()=>controller.abort(new Error('空间读取超时')),240000)
  const media=card.querySelector('.space-media');renderer?.center(media);renderer?.pause(true)
  let prepared=null
  try {
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    metrics.feedbackMs=performance.now()-metrics.started
    assistantModule ||= import('./chat.js').catch(error=>{assistantModule=null;throw error})
    const assistant=await assistantModule;signal.throwIfAborted()
    prepared=await assistant.preparePreviewWorkspace(project,signal,{replayEntry:true,onStatus:text=>{
      if(signal.aborted)return
      card.querySelector('.portal-caption>span').textContent=text
      metrics.status=text;touchDeadline()
    }})
    signal.throwIfAborted()
    // The loading deadline must not cancel a slower, already prepared animation.
    clearTimeout(timer);clearTimeout(limit);metrics.preparedMs=performance.now()-metrics.started;metrics.phase='transition'
    delete $('spaces-preview').dataset.preparing
    skipTransition=new AbortController();skipEntry.hidden=motion.matches
    await unfoldPortalScene({gallery:$('spaces-preview'),root:document.documentElement,media,viewer:prepared.viewer,renderer,signal,skipSignal:skipTransition.signal,reducedMotion:motion.matches})
    signal.throwIfAborted()
    prepared.commit(pushHistory)
    skipEntry.hidden=true;cancelEntry.hidden=true;skipTransition=null;metrics.totalMs=performance.now()-metrics.started;metrics.phase='ready'
    workspaceActive=true;entryAbort=null;entering=false
    $('spaces-preview').hidden=true;$('spaces-preview').style.removeProperty('opacity');renderer?.pause(true)
    scheduleAuto()
  } catch(error) {
    prepared?.cancel()
    if(entryAbort!==controller)return
    resetEntrance()
    metrics.phase='failed';metrics.error=error.message
    if(error.name!=='AbortError')notice(`空间暂时未能打开：${error.message}。可再次点击拱门重试。`)
  } finally {clearTimeout(timer);clearTimeout(limit)}
}

function pump() {
  while (loading < profile.previewConcurrency && queue.length) {
    const { project, media, detail, revision } = queue.shift()
    if (revision !== generation || !media.isConnected || !needed.has(media)) { previewPending.delete(media); continue }
    const controller = new AbortController(); requests.add(controller); loading++
    const version = project.current_scene_version ? `?version=${encodeURIComponent(project.current_scene_version)}&detail=${detail}` : `?detail=${detail}`
    fetch(`/jobs/${encodeURIComponent(project.job_id)}/scene_preview${version}`, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('预览暂时不可用')
      const bytes = await response.arrayBuffer()
      if (revision !== generation || !media.isConnected || controller.signal.aborted || !needed.has(media)) return
      if(renderer?.animating(media) || (removing || restoring) && renderer?.has(media))return
      if (!renderer?.add(media, bytes)) { media.dataset.preview = 'image'; media.dataset.loadError = 'true' }
      else if(renderer.detail(media)<detail)media.dataset.detailUnavailable='true'
    }).catch(error => { if (error.name !== 'AbortError' && media.isConnected) { if(!renderer?.has(media))media.dataset.preview = 'image';media.dataset.loadError = 'true' } }).finally(() => { requests.delete(controller); previewPending.delete(media); loading--; prefetch(); scheduleAuto() })
  }
}

function render(preferredId=null,restoredBytes=null) {
  const previousId=preferredId || shown[active]?.job_id
  generation++; queue.length = 0; previewPending.clear(); clearTimeout(automatic); cancelAnimationFrame(frame); frame=0;position=target=velocity=0;drag=null
  requests.forEach(controller => controller.abort()); renderer?.clear()
  const query = $('spaces-search').value.trim().toLowerCase()
  shown = projects.filter(project => `${project.name} ${project.prompt || ''}`.toLowerCase().includes(query))
  $('spaces-track').replaceChildren()
  $('spaces-exhibition').hidden = !shown.length
  $('spaces-empty').hidden = Boolean(shown.length) || Boolean(query)
  $('spaces-count').textContent = projects.length ? `${projects.length} 个创作空间` : '从一个想法开始'
  notice(!shown.length && query ? '没有找到这个空间，试试其他关键词。' : '')
  for (const project of shown) {
    const card = document.createElement('a'); card.className = 'space-card'; card.dataset.jobId = project.job_id;card.draggable=false
    card.onclick=event=>{
      if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return
      event.preventDefault()
      if(removing || restoring || entering)return
      if(card.dataset.selected!=='true'||$('spaces-track').dataset.moving==='true')select(shown.indexOf(project))
      else void enterPortal(card)
    }
    card.href = `/chat?job=${encodeURIComponent(project.job_id)}${project.scene_ready ? '&view=scene' : ''}`
    const media = document.createElement('div'); media.className = 'space-media'; media.dataset.jobId = project.job_id; media.dataset.preview = 'image'
    if (project.thumbnail_url) {
      const image = document.createElement('img'); image.src = project.thumbnail_url; image.alt = ''; image.loading = 'lazy'; image.draggable=false; media.appendChild(image)
    } else {
      const placeholder = document.createElement('span'); placeholder.className = 'space-placeholder'; placeholder.textContent = '◇'; media.appendChild(placeholder)
    }
    const rim=document.createElement('span');rim.className='portal-rim';rim.setAttribute('aria-hidden','true')
    for(let layer=0;layer<3;layer++){
      const fragment=document.createElement('i')
      if(project.thumbnail_url){const image=document.createElement('img');image.src=project.thumbnail_url;image.alt='';image.loading='lazy';fragment.appendChild(image)}
      rim.appendChild(fragment)
    }
    media.appendChild(rim)
    const sheen=document.createElement('span');sheen.className='portal-sheen';sheen.setAttribute('aria-hidden','true');media.appendChild(sheen)
    const title = document.createElement('span'); title.className = 'portal-caption'
    const name=document.createElement('strong');name.textContent=project.name
    const hint=document.createElement('span');hint.textContent='点击，进入场景'
    title.append(name,hint)
    card.append(media, title); $('spaces-track').appendChild(card)
  }
  let gathered=Promise.resolve(false)
  if(restoredBytes && renderer) {
    const media=[...$('spaces-track').children].find(card=>card.dataset.jobId===preferredId)?.querySelector('.space-media')
    if(media) {
      try {
        if(renderer.add(media,restoredBytes))gathered=renderer.gather(media)
      } catch { media.dataset.loadError='true' }
    }
  }
  select(Math.max(0,shown.findIndex(project=>project.job_id===previousId)),false,true)
  updateActions();scheduleAuto()
  return gathered
}
$('spaces-prev').onclick = () => selectTurn(target - 1)
$('spaces-next').onclick = () => selectTurn(target + 1)
$('spaces-search').oninput = render
$('spaces-track').onkeydown = event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !shown.length || removing || restoring || entering) return
  event.preventDefault()
  selectTurn(event.key === 'Home' ? nearestTurn(0,target,shown.length) : event.key === 'End' ? nearestTurn(shown.length-1,target,shown.length) : target+(event.key === 'ArrowLeft' ? -1 : 1))
  $('spaces-track').children[active].focus({ preventScroll: true })
}
window.addEventListener('resize', () => {paintOrbit();renderer?.update()}, { signal: lifecycle.signal })
window.addEventListener('pagehide', event => {
  if (event.persisted) return
  lifecycle.abort();clearTimeout(automatic);clearTimeout(undoTimer);cancelAnimationFrame(frame);dialogObserver.disconnect();requests.forEach(controller => controller.abort());renderer?.dispose()
}, { signal: lifecycle.signal })
window.addEventListener('pageshow',event=>{if(event.persisted)resetEntrance()}, { signal: lifecycle.signal })
window.addEventListener('popstate',async()=>{
  const jobId=new URLSearchParams(location.search).get('job')
  if(workspaceActive && !jobId){
    const assistant=await assistantModule
    assistant.leavePreviewWorkspace();workspaceActive=false
    $('spaces-preview').hidden=false;renderer?.pause(false)
    resetEntrance();paintOrbit();void load()
  } else if(!workspaceActive && jobId){
    const card=[...$('spaces-track').children].find(item=>item.dataset.jobId===jobId)
    if(card){select(shown.findIndex(item=>item.job_id===jobId),false);void enterPortal(card,{pushHistory:false})}
    else location.reload()
  }
}, {signal:lifecycle.signal})
document.querySelector('#app .brand').addEventListener('click',event=>{
  if(!workspaceActive || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return
  event.preventDefault();history.back()
}, {signal:lifecycle.signal})
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && entering){event.preventDefault();cancelEntry.onclick()}
}, {signal:lifecycle.signal})
const track=$('spaces-track'),options={signal:lifecycle.signal}
$('spaces-play').onclick=()=>{manuallyPaused=!manuallyPaused;scheduleAuto()}
$('spaces-exhibition').addEventListener('pointerenter',event=>{if(event.pointerType!=='touch'){hovering=true;scheduleAuto()}},options)
$('spaces-exhibition').addEventListener('pointerleave',()=>{hovering=false;scheduleAuto()},options)
track.addEventListener('pointerdown',event=>{
  if(event.button!==0||shown.length<2 || removing || restoring || entering)return
  drag={id:event.pointerId,x:event.clientX,y:event.clientY,position,origin:Math.round(target),moved:false};scheduleAuto()
},options)
track.addEventListener('pointermove',event=>{
  if(!drag || drag.id!==event.pointerId)return
  const dx=event.clientX-drag.x,dy=event.clientY-drag.y
  if(!drag.moved && event.pointerType==='touch' && Math.abs(dy)>Math.abs(dx)*1.3){drag=null;scheduleAuto();return}
  if(Math.abs(dx)>8 && !drag.moved){drag.moved=true;track.setPointerCapture(event.pointerId);cancelAnimationFrame(frame);frame=0}
  if(!drag.moved)return
  event.preventDefault();position=drag.position-dx/Math.max(260,track.clientWidth*.42);velocity=0;paintOrbit()
},{...options,passive:false})
function releaseDrag(event,cancelled=false) {
  if(!drag || drag.id!==event.pointerId)return
  const previous=drag,dx=event.clientX-previous.x;drag=null
  if(previous.moved){suppressClick=performance.now()+450;if(track.hasPointerCapture(event.pointerId))track.releasePointerCapture(event.pointerId);selectTurn(cancelled ? previous.origin : Math.abs(dx)>45 ? previous.origin+(dx<0 ? 1 : -1) : Math.round(position))}
  else scheduleAuto()
}
track.addEventListener('pointerup',event=>releaseDrag(event),options)
track.addEventListener('pointercancel',event=>releaseDrag(event,true),options)
track.addEventListener('click',event=>{if(performance.now()<suppressClick){event.preventDefault();event.stopPropagation()}},{...options,capture:true})
track.addEventListener('wheel',event=>{
  if(shown.length<2 || removing || restoring || entering || Math.abs(event.deltaX)+Math.abs(event.deltaY)<12)return
  event.preventDefault()
  if(performance.now()-lastWheel<550)return
  lastWheel=performance.now();selectTurn(target+(Math.abs(event.deltaX)>Math.abs(event.deltaY) ? event.deltaX>0 ? 1 : -1 : event.deltaY>0 ? 1 : -1))
},{...options,passive:false})
function resumeMotion() {
  renderer?.pause(document.hidden || $('assistant').open || workspaceActive)
  scheduleAuto()
  if(motion.matches){position=target;velocity=0;paintOrbit()}
  else if(!document.hidden && !$('assistant').open && position!==target && !frame){previousFrame=0;frame=requestAnimationFrame(animate)}
}
document.addEventListener('visibilitychange',resumeMotion,options)
document.addEventListener('focusin',scheduleAuto,options)
document.addEventListener('focusout',()=>queueMicrotask(scheduleAuto),options)
motion.addEventListener('change',resumeMotion,options)
const dialogObserver=new MutationObserver(()=>{if($('assistant').open)hovering=false;resumeMotion()})
dialogObserver.observe($('assistant'),{attributes:true,attributeFilter:['open']})
function saveUndo() { localWrite(undoKey,deleted.slice(-20)) }
function renderUndo() {
  clearTimeout(undoTimer);undoTimer=0
  if(!removing && !restoring)deleted=deleted.filter(item=>item.expires_at>Date.now())
  saveUndo()
  $('spaces-undo').replaceChildren();$('spaces-undo').hidden=!deleted.length
  for(const item of [...deleted].reverse()) {
    const row=document.createElement('div');row.className='spaces-undo-item';row.dataset.trashId=item.trash_id
    const message=document.createElement('span');message.textContent=`“${item.name}”已移入回收站`;message.setAttribute('role','status')
    const undo=document.createElement('button');undo.textContent=restoring ? '正在恢复…' : '撤销';undo.disabled=removing || restoring;undo.setAttribute('aria-label',`恢复“${item.name}”`)
    undo.onclick=()=>restoreWork(item)
    row.append(message,undo);$('spaces-undo').appendChild(row)
  }
  if(deleted.length && !removing && !restoring)undoTimer=setTimeout(renderUndo,Math.max(20,Math.min(...deleted.map(item=>item.expires_at))-Date.now()))
}
async function restoredPreview(project) {
  if(!renderer || motion.matches || document.hidden || !project.current_scene_version)return null
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000)
  requests.add(controller)
  try {
    const response=await fetch(`/jobs/${encodeURIComponent(project.job_id)}/scene_preview?version=${encodeURIComponent(project.current_scene_version)}&detail=2`,{signal:controller.signal})
    if(!response.ok)return null
    return await response.arrayBuffer()
  } catch { return null }
  finally {clearTimeout(timer);requests.delete(controller)}
}
async function restoreWork(item) {
  if(removing || restoring || entering)return
  restoring=true;scheduleAuto();updateActions();renderUndo();notice('')
  try {
    const project=await fetchJson(location.origin,`/trash/${encodeURIComponent(item.trash_id)}/restore`,postJson({}))
    const bytes=await restoredPreview(project)
    if(lifecycle.signal.aborted)return
    if(!projects.some(record=>record.job_id===project.job_id))projects.unshift(project)
    $('spaces-search').value=''
    $('spaces-exhibition').dataset.restoring='gathering'
    await render(project.job_id,bytes)
    deleted=deleted.filter(record=>record.trash_id!==item.trash_id);saveUndo()
  } catch(error) {
    item.expires_at=Date.now()+UNDO_DURATION
    notice(error.status===404 ? '这件作品的恢复记录已更新，请刷新页面查看。' : '暂时未能恢复作品，请再试一次。')
  } finally { restoring=false;delete $('spaces-exhibition').dataset.restoring;prefetch();updateActions();scheduleAuto();renderUndo() }
}
async function moveToTrash(project) {
  try { return await fetchJson(location.origin,`/jobs/${encodeURIComponent(project.job_id)}/delete`,postJson({})) }
  catch(error) {
    if(error.status===409 || error.status===400 || error.status===403)throw error
    // A dropped response can follow a successful rename. Reconcile before
    // claiming the work was retained, or sending another delete request.
    try {
      const {projects:trash}=await fetchJson(location.origin,'/trash')
      const saved=trash.find(item=>item.job_id===project.job_id)
      if(saved)return {trash_id:saved.trash_id}
    } catch { }
    throw error
  }
}
$('spaces-delete').onclick=async()=>{
  const project=shown[active]
  if(!project || removing || restoring || entering || $('spaces-track').dataset.moving==='true')return
  const media=$('spaces-track').children[active].querySelector('.space-media')
  const nextId=shown[(active+1)%shown.length]?.job_id
  removing=true;$('spaces-exhibition').dataset.deleting='request';notice('');scheduleAuto();updateActions();renderUndo()
  try {
    const response=await moveToTrash(project)
    if(localRead(storageKey(location.origin,'active-project'))===project.job_id)localRemove(storageKey(location.origin,'active-project'))
    if(localRead(storageKey(location.origin,'preview-draft'))===project.job_id){localRemove(storageKey(location.origin,'preview-draft'));localRemove(storageKey(location.origin,'preview-dialog-open'))}
    const undo={trash_id:response.trash_id,job_id:project.job_id,name:project.name,expires_at:Date.now()+UNDO_DURATION+1200}
    deleted.push(undo);saveUndo()
    assistantModule?.then(assistant=>assistant.onPreviewProjectDeleted(project.job_id)).catch(()=>{})
    $('spaces-exhibition').dataset.deleting='burst'
    try {
      const played=await renderer?.explode(media)
      if(!played && !motion.matches && !document.hidden)await media.animate([{opacity:1},{opacity:0}],{duration:220,fill:'forwards'}).finished
    } catch { /* Deletion has committed; animation failure must not undo it. */ }
    if(lifecycle.signal.aborted)return
    undo.expires_at=Date.now()+UNDO_DURATION;saveUndo()
    projects=projects.filter(item=>item.job_id!==project.job_id)
    removing=false;render(nextId);renderUndo()
    if(!shown.length)$('spaces-empty').querySelector('a').focus({preventScroll:true})
  } catch(error) {
    notice(error.status===409 ? '作品正在处理，稍后再删除。' : '暂时未能确认删除结果，请刷新核对；已删除的作品可从回收站恢复。')
  } finally {
    removing=false;delete $('spaces-exhibition').dataset.deleting;updateActions();scheduleAuto();renderUndo()
  }
}
async function restoreUndoNotice() {
  if(!deleted.length)return
  const tracked=new Set(deleted.map(item=>item.trash_id))
  try {
    const {projects:trash}=await fetchJson(location.origin,'/trash')
    const existing=new Set(trash.map(item=>item.trash_id))
    deleted=deleted.filter(item=>!tracked.has(item.trash_id) || existing.has(item.trash_id));saveUndo();renderUndo()
  } catch { renderUndo() }
}
async function load() {
  try { projects = (await fetchJson(location.origin, '/jobs?showcase=true')).jobs; render() }
  catch { notice('暂时无法读取空间，点击下方重试。'); $('spaces-empty').hidden = false; const retry = document.createElement('button'); retry.textContent = '重新读取'; retry.onclick = () => { retry.remove(); load() }; $('spaces-notice').appendChild(retry) }
}
window.addEventListener('scene-library-changed',()=>{if(!entering)load()},options)
load()
restoreUndoNotice()
document.title = 'Scene Weaver · 空间预览'
if (new URLSearchParams(location.search).get('create') === '1') {
  openCreation()
} else if (new URLSearchParams(location.search).has('draft') || localRead(storageKey(location.origin, 'preview-draft'))) {
  openCreation({ resumeOnly: true, show: localRead(storageKey(location.origin, 'preview-dialog-open'), true) })
}
