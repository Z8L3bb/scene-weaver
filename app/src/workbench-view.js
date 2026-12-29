import { createSceneViewer } from './scene-viewer.js'
import { fetchJson, sceneInfoPath } from './api-client.js'
import { displayedImage, findVersion, versionLabel, waitingPresentation, isActive } from './workbench-state.js'
import { localRead, localWrite, storageKey } from './local-state.js'
import { createGenerationAnimation } from './generation-animation.js'
import { SPACE_STAGES, WAIT_STAGES } from './image-space.js'
import { reconstructionProgress } from './reconstruction-progress.js'
import { createWorkbenchTour, prepareWorkbenchVisit, visitSceneId } from './workbench-tour.js'
import { devicePerformance } from './device-performance.js'

// Own exactly one viewer. Tabs keep it alive; project/version changes release it.
export function createWorkbenchView() {
  const $ = id => document.getElementById(id)
  const buttonLabel = (id, text) => { ($(id).querySelector('[data-button-label]') || $(id)).textContent = text }
  let context = null, entry = null, imageKey = '', imageError = '', generation = 0
  let statusListener=null
  const fullScenes=new Set()
  const fullButton=document.createElement('button');fullButton.type='button';fullButton.id='btn-full-scene';fullButton.textContent='加载完整精度';fullButton.hidden=true
  $('scene-controls').append(fullButton)
  fullButton.onclick=()=>{
    if(!context||!entry?.viewer)return
    fullScenes.add(entry.key);const saved=context;clear();render(saved.project,saved.selection,saved.base,saved.jobId,saved.task,saved.followLatest)
  }
  const reveals = new Set()
  let waiting = null, dismissedTask = null
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  function stopWaiting() {
    const previous = waiting
    waiting = null
    if (previous) { previous.preparation?.abort.abort(); previous.abort.abort(); previous.animation?.dispose() }
    $('generation-surface').hidden = true
    $('generation-surface').classList.remove('finishing')
    $('generation-surface').style.removeProperty('--generation-ui-opacity')
    $('result-surface').classList.remove('generating')
  }
  async function finishWaiting() {
    if (!waiting?.animation || waiting.finishing || context?.task?.status !== 'succeeded' || context.selection.mode !== 'scene' || context.selection.sceneVersion !== context.task.version_id) return
    const current = waiting
    current.finishing = true
    const viewer = entry?.viewer
    if (!viewer) { current.finishing = false; return }
    try {
      const pose = entry.autoVisit && !entry.visitConsumed ? await entry.tour.verifyOpening() : null
      const destination = await viewer.prepareRevealDestination(pose?.far)
      if (waiting !== current || current.abort.signal.aborted || entry?.viewer !== viewer) { destination.release?.(); return }
      $('generation-surface').classList.add('finishing')
      current.animation.finish(destination, () => {
        if (waiting === current) { stopWaiting(); maybeStartVisit(entry) }
      })
    } catch (error) {
      if (waiting === current) { stopWaiting(); maybeStartVisit(entry) }
    }
  }
  function updateWaiting() {
    const { project, selection, base, jobId, task, followLatest } = context
    const presentation = waitingPresentation(project, task)
    if (presentation?.kind === 'image' && task.operation === 'image') { stopWaiting(); return }
    const source = presentation?.source
    const keepForHandoff = waiting && task?.status === 'succeeded' && waiting.sourceId === source?.version_id && waiting.taskId === task.task_id
    const image = displayedImage(project, selection)
    const eligible = isActive(task) && (presentation?.kind === 'image' || (selection.mode !== 'scene' && source?.version_id === image?.version_id))
    if (!presentation || !followLatest || motion.matches || dismissedTask === task.task_id || (!eligible && !keepForHandoff)) { stopWaiting(); return }
    const progress=reconstructionProgress(task)
    const key = `${base}:${jobId}:${task.task_id}:${presentation.kind}:${source?.version_id || 'pending-image'}`
    if (waiting?.key === key) { waiting.progress=progress;waiting.animation?.setProgress(progress);prepareWaitingVisit(waiting,task);return }
    stopWaiting()
    const current = { key, taskId: task.task_id, sourceId: source?.version_id, progress, abort: new AbortController(), animation: null, finishing: false }
    waiting = current
    prepareWaitingVisit(current,task)
    // Keep the existing photo visible until the animation's source is loaded.
    createGenerationAnimation($('generation-canvas'), {
      sourceUrl: source ? base + source.image_url : undefined, kind: presentation.kind, progress, signal: current.abort.signal,
      onFrame: ({ announce, fade, kind, stage, progress, progressLabel, description, holding, finishing }) => {
        if (waiting !== current) return
        $('generation-surface').style.setProperty('--generation-ui-opacity', String(1 - fade))
        $('generation-progress').style.setProperty('--scan-progress',String(progress))
        if (!announce) return
        $('generation-description').textContent = description
        $('generation-surface').dataset.holding = String(holding)
        $('generation-surface').dataset.stage = String(stage)
        $('generation-surface').dataset.kind = kind
        $('generation-title').textContent = kind === 'image' ? '正在构想画面' : '从画面，走进空间'
        $('generation-provenance').textContent = finishing ? '场景数据 · 连续成形' : kind === 'image' ? '二维图片生成中' : '生成中 · 流程示意'
        $('generation-progress').hidden=kind==='image'||finishing
        $('generation-progress').setAttribute('aria-valuenow',String(Math.round(progress*100)))
        $('generation-progress').setAttribute('aria-valuetext',`${progressLabel}，阶段进度 ${Math.round(progress*100)}%`)
        $('generation-progress-label').textContent=progressLabel
        $('generation-steps').querySelectorAll('span').forEach((step, index) => {
          step.textContent = `0${index + 1} ${(finishing ? SPACE_STAGES : WAIT_STAGES)[index]}`
          step.classList.toggle('active', index === stage)
          if (index === stage) step.setAttribute('aria-current', 'step')
          else step.removeAttribute('aria-current')
        })
      },
    }).then(animation => {
      if (waiting !== current || current.abort.signal.aborted) { animation.dispose(); return }
      current.animation = animation
      animation.setProgress(current.progress)
      $('generation-surface').hidden = false
      $('result-surface').classList.add('generating')
      if (entry?.viewer) finishWaiting()
    }).catch(error => {
      if (waiting !== current || error.name === 'AbortError') return
      dismissedTask = current.taskId
      stopWaiting()
    })
  }
  function prepareWaitingVisit(current,task) {
    if(task?.operation==='expand')return
    if(current.preparation || current.preparationTransferred || !task?.version_id || !current.sourceId || motion.matches)return
    current.versionId=task.version_id
    current.preparation=prepareWorkbenchVisit(context.base,context.jobId,task.version_id)
  }
  function visitUpdate(current,value) {
    if(entry!==current)return
    buttonLabel('btn-preview',value.active?'停止浏览':'重新浏览')
    $('btn-preview').setAttribute('aria-pressed',String(value.active))
    $('result-surface').dataset.tourActive=String(value.active)
    if(value.active && Number.isFinite(value.atmosphere))$('result-surface').style.setProperty('--visit-atmosphere',value.atmosphere.toFixed(4))
    else if(!value.active)$('result-surface').style.removeProperty('--visit-atmosphere')
    if(value.phase)$('result-surface').dataset.tourPhase=value.phase
    if(context.selection.mode==='scene' && !waiting){
      const labels={distant:'远观空间',entering:'缓步走入',orienting:'适应空间',exploring:'观察周围',settled:'准备自由浏览'}
      $('canvas-caption').textContent=value.active?(value.local?'本地导览 · 自动观察':labels[value.phase]||'智能浏览'):current.status
    }
  }
  function cancelVisit(reason='manual') {
    if(!entry)return
    entry.startRevision=(entry.startRevision||0)+1;entry.starting=false
    if(entry.viewer)entry.viewer.renderer.domElement.style.visibility=''
    entry.visitConsumed=true;entry.preparation?.abort.abort();entry.tour?.stop(reason)
  }
  function maybeStartVisit(current) {
    if(entry!==current || !current?.autoVisit || current.visitConsumed || waiting || !current.tour || current.viewer?.revealing || document.hidden || motion.matches || context.selection.mode!=='scene')return
    startVisit(current)
  }
  async function startVisit(current,options={}) {
    if(entry!==current || !current?.tour || document.hidden || context.selection.mode!=='scene')return
    current.visitConsumed=true
    const revision=current.startRevision=(current.startRevision||0)+1
    current.starting=true
    buttonLabel('btn-preview','取消准备');$('btn-preview').setAttribute('aria-pressed','true')
    $('navigation').value='look'
    const canvas=current.viewer.renderer.domElement
    try {
      await current.tour.loadOpening()
      if(entry!==current||current.startRevision!==revision||current.abort.signal.aborted||context.selection.mode!=='scene')return
      const preliminary=current.tour.prepare(options),before=current.viewer.getViewState()
      if(current.tour.opening&&Object.keys(preliminary.far).some(key=>Math.abs(before[key]-preliminary.far[key])>1e-8))canvas.style.visibility='hidden'
      const pose=await current.tour.verifyOpening(options),state=current.viewer.getViewState()
      if(entry!==current||current.startRevision!==revision||current.abort.signal.aborted||context.selection.mode!=='scene')return
      const alreadyDrawn=Object.keys(pose.far).every(key=>Math.abs(state[key]-pose.far[key])<1e-8)
      if(!alreadyDrawn)canvas.style.visibility='hidden'
      current.tour.start()
      if(!alreadyDrawn)void current.viewer.settled().catch(()=>{}).finally(()=>{if(entry===current)canvas.style.visibility=''})
      else canvas.style.visibility=''
    } catch(error) {
      if(entry!==current||current.startRevision!==revision||error.name==='AbortError')return
      canvas.style.visibility='';current.tour.stop('unavailable')
      $('canvas-caption').textContent='场景已就绪，可手动浏览'
      $('result-surface').dataset.tourError=error.message
    }finally{if(entry===current&&current.startRevision===revision)current.starting=false}
  }
  function resetPalette() {
    for (const name of ['--scene-canvas','--scene-surface','--scene-edge-background']) $('app').style.removeProperty(name)
  }
  function clear() {
    $('tools-feedback').hidden=true;$('tools-feedback').textContent=''
    resetPalette()
    stopWaiting(); dismissedTask = null
    $('result-surface').classList.remove('revealing')
    generation++
    entry?.tour?.dispose(); entry?.preparation?.abort.abort(); entry?.abort.abort(); entry?.viewer?.dispose(); entry = null
    window.sceneWeaverChatViewer = null
    window.sceneWeaverChatTour = null
    $('scene-surface').replaceChildren(); $('scene-surface').hidden = true
    $('result-image').hidden = true; $('result-image').removeAttribute('src')
    $('result-image').onload = null; $('result-image').onerror = null; imageKey = ''; imageError = ''
    $('canvas-loading').hidden = true; $('canvas-error').hidden = true; $('btn-save-frame').hidden = $('scene-controls').hidden = true
    $('canvas-caption').hidden = true; $('canvas-empty').hidden = false
    document.documentElement.removeAttribute('data-viewer-error')
  }
  function revealState(active) {
    $('result-surface').classList.toggle('revealing', active)
    buttonLabel('btn-reveal', active ? '跳过动画' : '回放生成过程')
    $('btn-reveal').setAttribute('aria-pressed', String(active))
    if (entry?.viewer) $('btn-reveal').disabled = !entry.viewer.canReveal
  }
  function loading(text) { $('canvas-loading-text').textContent = text; $('canvas-loading').hidden = false }
  function fail(message) {
    $('canvas-loading').hidden = true
    $('canvas-error-text').textContent = message; $('canvas-error').hidden = false
  }
  function render(project, selection, base, jobId, task = null, followLatest = true) {
    const changedProject = context && (context.jobId !== jobId || context.base !== base)
    if (changedProject) clear()
    context = { project, selection, base, jobId, task, followLatest }
    updateWaiting()
    const scene = findVersion(project, selection.sceneVersion)
    const key = `${base}:${jobId}:${selection.sceneVersion}`
    if (entry && entry.key !== key) { resetPalette(); entry.tour?.dispose();entry.preparation?.abort.abort();entry.abort.abort(); entry.viewer?.dispose(); entry = null; window.sceneWeaverChatViewer = null;window.sceneWeaverChatTour=null }
    $('result-surface').dataset.mode = selection.mode
    $('canvas-error').hidden = true
    $('canvas-caption').hidden = false
    $('scene-surface').classList.toggle('inactive', selection.mode !== 'scene')
    $('btn-save-frame').hidden = $('scene-controls').hidden = selection.mode !== 'scene' || !entry?.viewer
    $('result-image').hidden = selection.mode === 'scene'
    if (selection.mode !== 'scene') {
      cancelVisit('tab-changed');entry?.viewer?.cancelReveal(); entry?.viewer?.setPreview(false); buttonLabel('btn-preview', '智能浏览'); $('btn-preview').setAttribute('aria-pressed', 'false')
      const image = displayedImage(project, selection)
      $('canvas-empty').hidden = Boolean(image?.image_url)
      if (!image?.image_url) { $('result-image').hidden = true; $('canvas-loading').hidden = true; $('canvas-caption').hidden = true; return }
      $('canvas-caption').textContent = selection.mode === 'source' ? `重建所用源图 · ${versionLabel(project, image.version_id)}` : versionLabel(project, image.version_id)
      const url = base + image.image_url
      if (imageKey !== url) {
        imageKey = url; imageError = ''; loading('正在读取图片…')
        $('result-image').onload = () => { if (context?.selection.mode !== 'scene' && imageKey === url) $('canvas-loading').hidden = true }
        $('result-image').onerror = () => { if (imageKey === url) { imageError = '图片暂时无法读取，请重新加载结果。'; if (context?.selection.mode !== 'scene') fail(imageError) } }
        $('result-image').src = url
      } else if (imageError) fail(imageError)
      else $('canvas-loading').hidden = $('result-image').complete && $('result-image').naturalWidth > 0
      return
    }
    $('canvas-empty').hidden = true
    $('scene-surface').hidden = false
    if (entry?.error) { stopWaiting(); fail(`场景加载失败：${entry.error}`); return }
    if (entry?.viewer) { finishWaiting();maybeStartVisit(entry); $('canvas-loading').hidden = true; if(!entry.tour?.active)$('canvas-caption').textContent = entry.status; return }
    if (entry?.promise) { loading(entry.status); return }
    const current = { key, abort: new AbortController(), viewer: null, status: '正在读取场景…',autoVisit:reveals.delete(key) && !motion.matches && dismissedTask!==context.task?.task_id,visitConsumed:false,tour:null }
    entry = current
    if(current.autoVisit){
      if(waiting?.versionId===scene.version_id && waiting.preparation){current.preparation=waiting.preparation;waiting.preparation=null;waiting.preparationTransferred=true}
      else current.preparation=prepareWorkbenchVisit(base,jobId,scene.version_id)
      const pending=current.preparation
      current.abort.signal.addEventListener('abort',()=>pending.abort.abort(),{once:true})
    }
    const preferenceKey = storageKey(base, `view:${jobId}:${selection.sceneVersion}`)
    const preference = localRead(preferenceKey, {})
    $('resolution').value = String([2, 1.5, 1, .75, .5].includes(preference.resolution) ? preference.resolution : devicePerformance().sceneScale)
    $('navigation').value = ['orbit', 'look'].includes(preference.navigation) ? preference.navigation : 'orbit'
    const revision = generation
    loading(current.status)
    current.promise = (async () => {
      try {
        const info = await fetchJson(base, sceneInfoPath(jobId, scene.version_id), { signal: current.abort.signal })
        if (current.abort.signal.aborted) return
        const lightweight=devicePerformance().limited&&info.mobile_scene_url&&!fullScenes.has(key)
        current.lightweight=Boolean(lightweight)
        fullButton.hidden=!lightweight
        current.viewer = await createSceneViewer($('scene-surface'), {
          sceneUrl: base + (lightweight?info.mobile_scene_url:info.scene_url),fallbackSceneUrl:lightweight?base+info.scene_url:undefined, metadata: info.camera, signal: current.abort.signal,quality:lightweight?'mobile':'full',
          resolutionScale: Number($('resolution').value),
          navigation: $('navigation').value, exploration: true, backwardRangeRatio: 5,
          onResolutionChange: value => {
            if (entry === current) $('render-size').textContent = `${value.width}×${value.height}${value.limited ? '（已限制）' : ''}`
          },
          // Use the frozen image in this scene version, also for legacy results.
          sourceImageUrl: base + (info.image_url || info.scene_url.replace(/scene\.ply$/, 'image.png')),
          animateReveal: false,
          onPalette: palette => {
            if (entry !== current || current.abort.signal.aborted) return
            $('app').style.setProperty('--scene-edge-background', `url("${palette.edgeUrl}")`)
            $('app').style.setProperty('--scene-canvas', palette.canvas)
            $('app').style.setProperty('--scene-surface', palette.surface)
          },
          onRevealState: active => { if (entry === current) revealState(active) },
          onStatus: text => { current.status = text; if (entry === current && context.selection.mode === 'scene') { statusListener?.(text);$('canvas-caption').textContent = text; $('canvas-loading-text').textContent = text } },
        })
        if (entry !== current || revision !== generation) { current.viewer.dispose(); return }
        fullButton.hidden=current.viewer.quality!=='mobile'
        if (context.selection.mode !== 'scene') current.viewer.cancelReveal()
        current.tour=createWorkbenchTour(current.viewer,{id:visitSceneId(jobId,scene.version_id),camera:info.camera},{
          base,jobId,versionId:scene.version_id,signal:current.abort.signal,preparation:current.preparation,opening:info.opening,
          reducedMotion:()=>motion.matches,onUpdate:value=>visitUpdate(current,value),
        })
        current.preparation=null
        const canvas=current.viewer.renderer.domElement
        for(const event of ['pointerdown','wheel'])canvas.addEventListener(event,()=>cancelVisit('manual'),{capture:true,signal:current.abort.signal})
        canvas.addEventListener('keydown',event=>{if(/^[wasdqe]$/i.test(event.key)&&!event.altKey&&!event.ctrlKey&&!event.metaKey)cancelVisit('manual')},{capture:true,signal:current.abort.signal})
        window.sceneWeaverChatTour=current.tour
        window.sceneWeaverChatViewer = current.viewer
        await current.tour.loadOpening()
        if(entry!==current||current.abort.signal.aborted)return
        $('btn-reveal').disabled = !current.viewer.canReveal
        revealState(current.viewer.revealing)
        $('independent-viewer').href = `${base}/viewer?job=${encodeURIComponent(jobId)}&version=${encodeURIComponent(scene.version_id)}`
        $('btn-save-frame').hidden = $('scene-controls').hidden = context.selection.mode !== 'scene'
        if (context.selection.mode === 'scene') { $('canvas-loading').hidden = true; $('canvas-caption').textContent = current.status }
        document.documentElement.dataset.viewerReady = 'true'
        finishWaiting();maybeStartVisit(current)
      } catch (error) {
        if (error.name === 'AbortError' || entry !== current) return
        current.error = error.message
        stopWaiting()
        if (context.selection.mode === 'scene') fail(`场景加载失败：${error.message}`)
      }
    })()
  }
  $('btn-save-frame').onclick = async () => {
    const current=entry, button=$('btn-save-frame'), feedback=$('tools-feedback')
    if(!current?.viewer)return
    button.disabled=true;feedback.hidden=false;feedback.textContent='正在保存当前画面…'
    try {
      cancelVisit('capture');current.viewer.cancelReveal()
      const blob=await current.viewer.capturePNG()
      if(entry!==current)return
      const url=URL.createObjectURL(blob),link=document.createElement('a')
      link.href=url;link.download=`${(context.project.name||'场景').replace(/[\\/:*?"<>|]/g,'_')}-当前画面.png`
      link.click();setTimeout(()=>URL.revokeObjectURL(url),30000)
      feedback.textContent='画面已导出为 PNG。'
    } catch(error) { if(entry===current)feedback.textContent='保存失败，请等待场景加载完成后重试。' }
    finally {button.disabled=false}
  }
  $('btn-reset').onclick = () => { cancelVisit('reset');entry?.viewer?.reset(); buttonLabel('btn-preview', '智能浏览'); $('btn-preview').setAttribute('aria-pressed', 'false') }
  $('btn-preview').onclick = () => {
    if(!entry?.viewer)return
    if(entry.tour?.active||entry.starting)cancelVisit('paused')
    else { stopWaiting();entry.viewer.cancelReveal();startVisit(entry) }
  }
  $('btn-reveal').onclick = () => {
    if (!entry?.viewer) return
    cancelVisit('replay-generation')
    if (entry.viewer.revealing) entry.viewer.cancelReveal()
    else { buttonLabel('btn-preview', '智能浏览'); $('btn-preview').setAttribute('aria-pressed', 'false'); void entry.viewer.playReveal() }
  }
  $('resolution').onchange = e => {
    entry?.viewer?.setResolution(Number(e.target.value))
    saveViewPreference()
  }
  function saveViewPreference() {
    if (context) localWrite(storageKey(context.base, `view:${context.jobId}:${context.selection.sceneVersion}`), { resolution: Number($('resolution').value), navigation: $('navigation').value })
  }
  $('navigation').onchange = e => {
    cancelVisit('navigation-changed');entry?.viewer?.setNavigation(e.target.value)
    buttonLabel('btn-preview', '智能浏览'); $('btn-preview').setAttribute('aria-pressed', 'false')
    saveViewPreference()
  }
  $('btn-reload-result').onclick = () => {
    if (!context) return
    const saved = context
    clear(); render(saved.project, saved.selection, saved.base, saved.jobId, saved.task, saved.followLatest)
  }
  $('btn-fullscreen').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch { $('task-strip').hidden = false; $('task-text').textContent = '此浏览器未开启全屏，当前画布已铺满工作区。' }
  }
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement ? '退出全屏' : '全屏查看'
    $('btn-fullscreen').setAttribute('aria-label', label)
    $('btn-fullscreen').title = label
    $('btn-fullscreen').setAttribute('aria-pressed', String(Boolean(document.fullscreenElement)))
  })
  window.addEventListener('pagehide', clear, { once: true })
  $('btn-skip-generation').onclick = () => { cancelVisit('skip-animation');dismissedTask = context?.task?.task_id; stopWaiting() }
  motion.addEventListener('change', () => { if(motion.matches)cancelVisit('reduced-motion');if (context) updateWaiting() })
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&entry?.tour?.active)cancelVisit('escape')})
  document.addEventListener('visibilitychange',()=>{if(document.hidden){if(entry?.tour?.active)cancelVisit('background')}else maybeStartVisit(entry)})
  return {
    render, clear,
    observeStatus(listener){statusListener=listener;return()=>{if(statusListener===listener)statusListener=null}},
    adoptExecution(previousId, taskId) { if (dismissedTask === previousId) dismissedTask = taskId; if (waiting?.taskId === previousId) { waiting.taskId=taskId;waiting.key=waiting.key.replace(`:${previousId}:`, `:${taskId}:`) } },
    revealNext(base, jobId, versionId) { reveals.add(`${base}:${jobId}:${versionId}`) },
    get viewer() { return entry?.viewer },
    async preparePortalVisit() {
      const current=entry
      if(!current?.viewer || !current.tour || motion.matches)return null
      current.visitConsumed=true
      try {
        await current.tour.loadOpening()
        if(entry!==current||current.abort.signal.aborted)return null
        const pose=await current.tour.verifyOpening({entryMode:'distant'})
        if(entry!==current||current.abort.signal.aborted)return null
        current.viewer.setViewState(pose.far)
        $('navigation').value='look'
        return {start(){if(entry===current && !document.hidden && !motion.matches)startVisit(current,{entryMode:'distant'})}}
      } catch {
        current.tour.stop('unavailable');return null
      }
    },
    async whenReady() {
      const current=entry
      if(!current)throw new Error('场景尚未准备')
      await current.promise
      if(entry!==current || current.abort.signal.aborted)throw new DOMException('已取消','AbortError')
      if(current.error || !current.viewer)throw new Error(current.error || '场景暂时无法打开')
      await current.viewer.settled()
      return current.viewer
    },
  }
}
