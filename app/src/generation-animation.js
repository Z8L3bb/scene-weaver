import * as THREE from 'three'
import { createImageSpace, SPACE_DESCRIPTIONS, SPACE_STAGES, WAIT_STAGES } from './image-space.js'
import { GENERATION_PERIOD, WAIT_POSITION, REVEAL_DURATION, completionMotion, generationMotion, softEase } from './generation-motion.js'
import { advanceProgress } from './reconstruction-progress.js'

export async function createGenerationAnimation(container, { sourceUrl, signal, kind = 'scene', progress = {fraction:0,label:'等待执行'}, onFrame = () => {} } = {}) {
  const composition = await createImageSpace({ sourceUrl, signal })
  let renderer, observer, frame = 0, disposed = false, releaseDestination = null
  try {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
    renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' })
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.setClearColor(0x090d13, 0)
    const canvas = renderer.domElement
    canvas.dataset.generationAnimation = 'true'
    canvas.style.cssText = 'display:block;width:100%;height:100%'
    canvas.setAttribute('aria-label', kind === 'image' ? '二维图片生成等待示意' : '图像信息沿深度流动，逐渐形成高斯场景')
    canvas.dataset.kind = kind
    container.append(canvas)
    if(kind==='scene')composition.attachAnnotations(container)
    let previous = null, elapsed = 0, finishing = null, lastState = null
    let lastAnnouncement=-Infinity,lastAnnouncementStage=''
    let progressTarget=progress, displayedProgress=Math.max(0,Math.min(1,progress.fraction||0))
    let followingProgress=displayedProgress
    function resize() {
      if (disposed) return
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
      renderer.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight), false)
    }
    observer = new ResizeObserver(resize); observer.observe(container); resize()
    function animate(now) {
      if (disposed) return
      if (!document.hidden) {
        const delta=previous===null?0:Math.min(.1,(now-previous)/1000)
        elapsed+=delta
        if(!finishing){
          // Ease into a new checkpoint as well as out of it, so the reading
          // wave gains speed smoothly instead of jolting at each poll.
          followingProgress=advanceProgress(followingProgress,progressTarget.fraction,delta)
          displayedProgress=advanceProgress(displayedProgress,followingProgress,delta)
        }
        let state = generationMotion(elapsed,kind==='scene'?displayedProgress:null)
        if (finishing) {
          const t = elapsed - finishing.started
          state = completionMotion(finishing.snapshot, finishing.position + t, t)
        }
        if (kind === 'image') state = { ...state, stage: 0, separation: 0, shape: 0, depthCue: 0, fade: 0, photo: 1 }
        lastState=state
        const dataMix = finishing ? softEase((elapsed - finishing.started) / 1.4) : 0
        composition.update(state, canvas.width, canvas.height, finishing?.destination.camera, { dataMix, flowTime: elapsed, pixelRatio: renderer.getPixelRatio() })
        renderer.clear(); composition.render(renderer)
        const holding = !finishing && (kind==='scene'?displayedProgress>=.999:elapsed>=WAIT_POSITION)
        canvas.dataset.phase = (finishing ? SPACE_STAGES : WAIT_STAGES)[state.stage]
        canvas.dataset.data = finishing ? 'scene' : 'illustration'
        canvas.dataset.handoff = finishing ? 'viewport-particles' : 'pending'
        canvas.dataset.elapsed = elapsed.toFixed(2)
        canvas.dataset.storyTime = state.time.toFixed(2)
        canvas.dataset.cycle = String(Math.floor(elapsed / GENERATION_PERIOD))
        canvas.dataset.yaw = state.yaw.toFixed(4)
        canvas.dataset.separation = state.separation.toFixed(4)
        canvas.dataset.shape = state.shape.toFixed(4)
        canvas.dataset.sampling = state.sampling.toFixed(4)
        canvas.dataset.photo = state.photo.toFixed(4)
        canvas.dataset.progress = displayedProgress.toFixed(4)
        canvas.dataset.progressTarget = progressTarget.fraction.toFixed(4)
        canvas.dataset.expansion = state.expansion.toFixed(4)
        canvas.dataset.sampleWidth = composition.sampleWidth.toFixed(4)
        canvas.dataset.holding = String(holding)
        canvas.dataset.ready = 'true'
        const announcementStage=`${state.stage}:${Boolean(finishing)}:${holding}:${progressTarget.label}`
        // Render continuously, but avoid rebuilding text/ARIA/step labels at 60Hz.
        const announce=now-lastAnnouncement>=100||announcementStage!==lastAnnouncementStage||state.time>=REVEAL_DURATION
        if(announce){
          lastAnnouncement=now;lastAnnouncementStage=announcementStage
        }
        onFrame({ announce, fade: state.fade, kind, stage: state.stage, progress:displayedProgress, progressLabel:progressTarget.label, description: kind === 'image' ? '色彩正在汇聚，生成二维图片' : finishing ? SPACE_DESCRIPTIONS[state.stage] : holding ? '采样已完成，正在读取场景' : `${progressTarget.label} · 像素随后台进度向两侧展开`, holding, finishing: Boolean(finishing) })
        if (finishing && state.time >= REVEAL_DURATION) {
          const callback = finishing.onComplete
          finishing = null
          callback?.()
          if (disposed) return
        }
      }
      previous = document.hidden ? null : now
      frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    return {
      dispose,
      setProgress(progress){
        if(disposed||finishing||!Number.isFinite(progress?.fraction))return
        progressTarget={...progress,fraction:Math.max(progressTarget.fraction,Math.min(1,Math.max(0,progress.fraction)))}
      },
      finish(destination, onComplete) {
        if (disposed || finishing) return
        releaseDestination = destination.release
        composition.setDestination(destination.samples, destination.mesh, destination.metadata, destination.sourceCamera, destination.frame)
        canvas.dataset.particles = String(composition.count)
        const snapshot = lastState || generationMotion(elapsed,displayedProgress), position = snapshot.time
        finishing = { started: elapsed, position, snapshot, destination, onComplete }
      },
    }
    function dispose() {
      if (disposed) return
      disposed = true; cancelAnimationFrame(frame); observer?.disconnect(); composition.dispose()
      releaseDestination?.(); releaseDestination = null
      renderer.dispose(); renderer.forceContextLoss(); canvas.remove()
    }
  } catch (error) {
    cancelAnimationFrame(frame); observer?.disconnect(); composition.dispose()
    renderer?.domElement.remove(); renderer?.dispose(); renderer?.forceContextLoss()
    throw error
  }
}
