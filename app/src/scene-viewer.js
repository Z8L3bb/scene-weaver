import * as THREE from 'three'
import './image-space.css'
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import { applyViewPose, calibratedProjection, sourceCameraPose } from './camera.js'
import { constrainView, drawingPixelRatio, translateView, viewLimits } from './viewer-controls.js'
import { createSceneReveal, sampleRevealSplats } from './scene-reveal.js'
import { FINAL_YAW } from './generation-motion.js'
import { captureSceneFrame } from './scene-frame.js'
import { sampleScenePalette } from './scene-palette.js'
import { previewMotion } from './preview-motion.js'
import { devicePerformance, AdaptiveResolution } from './device-performance.js'
import { readSceneBytes, downloadLabel } from './scene-download.js'

/** Shared complete-PLY renderer for chat, viewer and legacy entry points. */
export async function createSceneViewer(container, { sceneUrl, metadata, onStatus = () => {}, signal, resolutionScale = 1, navigation = 'orbit', exploration = false, backwardRangeRatio = .5, onResolutionChange = () => {}, sourceImageUrl, animateReveal = false, onRevealState = () => {}, onPalette = () => {},quality='full',fallbackSceneUrl } = {}) {
  if (!container) throw new Error('缺少 3D 显示容器')
  const profile=devicePerformance(),adaptive=new AdaptiveResolution(resolutionScale)
  let renderedFrames=0
  const abort = new AbortController()
  const parentAbort = () => abort.abort()
  if (signal?.aborted) abort.abort()
  else signal?.addEventListener('abort', parentAbort, { once: true })
  const listeners = new AbortController()
  let pose = sourceCameraPose(metadata)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(50, 1, 0.01, Math.max(1000, pose.focus * 200))
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false })
  // SHARP exports sRGB colors for public 3DGS renderers. Spark consumes and
  // composites these values directly when the output target is sRGB.
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.setClearColor(document.documentElement.dataset.theme === 'education' ? 0xdce2d5 : 0x0b0f14, 1)
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none'
  renderer.domElement.dataset.sceneViewer = 'true'
  renderer.domElement.tabIndex = 0
  renderer.domElement.setAttribute('aria-label', `3D 场景：拖动观察，右键平移，滚轮${exploration ? '移动' : '缩放'}`)
  container.appendChild(renderer.domElement)
  let mesh = null, disposed = false, frame = 0, preview = false, dirty = true
  let previewAnchor=null,previewElapsed=0,previewPrevious=null
  let initialization = null, renderPending = null, edgeTexture = null
  if (document.documentElement.dataset.theme === 'education' && sourceImageUrl) {
    void sampleScenePalette(sourceImageUrl, abort.signal).then(palette => {
      if (!palette || disposed || abort.signal.aborted) return
      renderer.setClearColor(palette.canvas, 1)
      edgeTexture = new THREE.CanvasTexture(palette.edgeCanvas)
      edgeTexture.colorSpace = THREE.SRGBColorSpace
      scene.background = edgeTexture
      dirty = true
      onPalette(palette)
    }).catch(() => { /* A missing source image must never block scene loading. */ })
  }
  let revealMode = 'default'
  let revealElapsed = 0, revealPresentedTime = 0
  let reveal = null, revealLoading = null, revealStart = null, revealRevision = 0, revealStage = '', revealRequested = false
  let revealSamples = null
  const destinationFrame = { image: null, revision: 0, viewRevision: -1 }
  let frameLeases = 0, presentationHolds = 0
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  // Own the update promise so disposal can wait for GPU readback/worker sorting.
  const spark = new SparkRenderer({ renderer, autoUpdate: false, minSortIntervalMs: 0, sortRadial: false, enableLod: false, maxStdDev: 3, blurAmount: 0, preBlurAmount: 0, onDirty: () => { dirty = true } })
  scene.add(spark)
  let yaw = 0, pitch = 0, panX = 0, panY = 0, dolly = 0, zoom = 1, dragging = null
  let width = 1, height = 1
  let portalFrame = null
  let cameraRevision = 0
  const gl = renderer.getContext()
  const maxDimension = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS))
  const getViewState = () => ({ yaw, pitch, panX, panY, dolly, zoom })
  const limits = () => ({ ...viewLimits(navigation, exploration, pose.focus), ...(exploration ? { back: -pose.focus * THREE.MathUtils.clamp(backwardRangeRatio, .5, 5) } : {}) })
  function assignView(state) { ({ yaw, pitch, panX, panY, dolly, zoom } = constrainView(state, limits())) }
  function moveView(right, up, forward) { assignView(translateView(getViewState(), pose, camera, right, up, forward, limits())) }
  function resolutionState() {
    return { scale: resolutionScale, width: renderer.domElement.width, height: renderer.domElement.height, pixelRatio: renderer.getPixelRatio(), limited: renderer.getPixelRatio() + 0.001 < Math.min(window.devicePixelRatio || 1, 2) * resolutionScale }
  }

  function updateCamera() {
    applyViewPose(camera, pose, getViewState(), navigation)
    calibratedProjection(camera, metadata, width, height, zoom, portalFrame)
    cameraRevision++
    dirty = true
  }

  function resize() {
    if (disposed) return
    width = Math.max(1, container.clientWidth)
    height = Math.max(1, container.clientHeight)
    const pixelRatio = drawingPixelRatio(width, height, window.devicePixelRatio, resolutionScale, maxDimension,profile.scenePixels)
    // setPixelRatio also reallocates the current canvas. Update the smaller
    // factor first to avoid a temporary oversized allocation during a resize.
    if (pixelRatio > renderer.getPixelRatio()) {
      renderer.setSize(width, height, false)
      renderer.setPixelRatio(pixelRatio)
    } else {
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(width, height, false)
    }
    updateCamera()
    onResolutionChange(resolutionState())
  }
  const observer = new ResizeObserver(resize)
  observer.observe(container)
  resize()

  function reset() {
    cancelReveal()
    portalFrame=null
    preview = false; yaw = 0; pitch = 0; panX = 0; panY = 0; dolly = 0; zoom = 1
    updateCamera()
  }
  function cancelReveal(preserveView = false) {
    revealRevision++
    const wasActive = revealRequested
    revealRequested = false; revealStart = null; revealStage = ''
    reveal?.stop()
    if (wasActive) {
      if (!preserveView) { yaw = 0; pitch = 0; panX = 0; panY = 0; dolly = 0; zoom = 1; updateCamera() }
      dirty = true
      onRevealState(false); onStatus(`${quality === 'mobile' ? '流畅场景' : '完整场景'} · ${mesh.numSplats.toLocaleString()} 个高斯`)
    }
  }
  function sourceSamples() {
    if (!revealSamples) {
      const sourceCamera = camera.clone()
      applyViewPose(sourceCamera, pose, { yaw: 0, pitch: 0, panX: 0, panY: 0, dolly: 0 }, 'orbit')
      revealSamples = sampleRevealSplats(mesh, metadata, sourceCamera)
    }
    return revealSamples
  }
  async function prepareRevealDestination(viewState = null, {lightweight=false}={}) {
    if (disposed) throw new DOMException('已取消', 'AbortError')
    const samples = lightweight ? null : sourceSamples()
    preview = false
    if (viewState) assignView(viewState)
    else { yaw = FINAL_YAW; pitch = 0; panX = 0; panY = 0; dolly = 0; zoom = 1 }
    updateCamera()
    // Keep the live animation above the canvas until the destination's actual
    // Gaussian buffers have been sorted and drawn at this pose.
    frameLeases++
    if(lightweight)presentationHolds++
    let released = false
    const release = () => { if (!released) { released = true; frameLeases = Math.max(0, frameLeases - 1); if(lightweight){presentationHolds=Math.max(0,presentationHolds-1);dirty=true} } }
    try {
      if (renderPending) await renderPending
      await drawFrame()
      if (disposed) throw new DOMException('已取消', 'AbortError')
    } catch (error) { release(); throw error }
    const sourceCamera = camera.clone()
    applyViewPose(sourceCamera, pose, { yaw: 0, pitch: 0, panX: 0, panY: 0, dolly: 0 }, 'orbit')
    return { samples, mesh, camera, metadata, sourceCamera, frame: destinationFrame, release }
  }
  async function playReveal({startAt=0,paused=false,mode='default'}={}) {
    if (disposed || !sourceImageUrl || motion.matches || document.hidden) return false
    cancelReveal(); preview = false; revealMode=mode
    yaw = 0; pitch = 0; panX = 0; panY = 0; dolly = 0; zoom = 1; updateCamera()
    const revision = ++revealRevision
    revealRequested = true
    onRevealState(true)
    try {
      const samples = sourceSamples()
      yaw = mode === 'portal' ? 0 : FINAL_YAW; updateCamera()
      if (renderPending) await renderPending
      await drawFrame()
      if (disposed || revision !== revealRevision) return false
      if (!reveal) {
        onStatus('正在准备空间展开动画…')
        revealLoading ||= createSceneReveal({ mesh, metadata, samples, frame: destinationFrame, camera: camera.clone(), container, sourceUrl: sourceImageUrl, signal: abort.signal })
        reveal = await revealLoading
        revealLoading = null
      }
      if (disposed || revision !== revealRevision) { if (disposed) reveal.dispose(); return false }
      const initialTime=Number.isFinite(startAt) ? Math.max(0,startAt) : 0
      revealElapsed = initialTime; revealPresentedTime = initialTime
      reveal.update(initialTime, canvas.width, canvas.height, camera, renderer.getPixelRatio(),revealMode)
      revealStart = paused ? null : performance.now()-initialTime*1000
      canvas.dataset.revealCount = String(reveal.count)
      dirty = true
      return true
    } catch (error) {
      revealLoading = null
      if (!disposed && revision === revealRevision) {
        revealRequested = false
        onRevealState(false)
        onStatus(`完整场景 · 动画暂不可用：${error.message}`)
      }
      return false
    }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    edgeTexture?.dispose()
    abort.abort()
    signal?.removeEventListener('abort', parentAbort)
    listeners.abort()
    observer.disconnect()
    cancelAnimationFrame(frame)
    renderer.setAnimationLoop(null)
    renderer.domElement.remove()
    const release = () => {
      reveal?.dispose()
      if (destinationFrame.image) destinationFrame.image.width = destinationFrame.image.height = 1
      if (mesh) { scene.remove(mesh); mesh.dispose() }
      scene.remove(spark)
      spark.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    }
    const pending = [initialization, renderPending, revealLoading].filter(Boolean)
    if (pending.length) Promise.allSettled(pending).then(release)
    else release()
  }
  abort.signal.addEventListener('abort', () => { if (!disposed) dispose() }, { once: true })

  const canvas = renderer.domElement
  const eventOptions = { signal: listeners.signal }
  canvas.addEventListener('pointerdown', e => {
    cancelReveal()
    preview = false
    canvas.focus({ preventScroll: true })
    dragging = { x: e.clientX, y: e.clientY, button: e.button }
    canvas.setPointerCapture(e.pointerId)
  }, eventOptions)
  canvas.addEventListener('pointermove', e => {
    if (!dragging) return
    const dx = e.clientX - dragging.x, dy = e.clientY - dragging.y
    if (dragging.button === 2 || e.shiftKey) {
      if (exploration) moveView(-dx * pose.focus / width * 0.6, dy * pose.focus / height * 0.6, 0)
      else {
        panX = THREE.MathUtils.clamp(panX - dx * pose.focus / width * 0.3, -limits().pan, limits().pan)
        panY = THREE.MathUtils.clamp(panY + dy * pose.focus / height * 0.3, -limits().pan, limits().pan)
      }
    } else {
      const gain = navigation === 'look' ? 0.004 : exploration ? 0.002 : 0.0008
      assignView({ ...getViewState(), yaw: yaw - dx * gain, pitch: pitch - dy * gain })
    }
    dragging.x = e.clientX; dragging.y = e.clientY
    updateCamera()
  }, eventOptions)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, () => { dragging = null }, eventOptions)
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    cancelReveal()
    preview = false
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1)
    if (exploration && !e.shiftKey && !e.ctrlKey) moveView(0, 0, -THREE.MathUtils.clamp(delta, -240, 240) * pose.focus * 0.001)
    else zoom = THREE.MathUtils.clamp(zoom * Math.exp(-delta * 0.001), 0.8, 2.5)
    updateCamera()
  }, { ...eventOptions, passive: false })
  canvas.addEventListener('keydown', e => {
    if (!exploration || e.altKey || e.ctrlKey || e.metaKey) return
    const movement = { w: [0, 0, 1], s: [0, 0, -1], a: [-1, 0, 0], d: [1, 0, 0], q: [0, -1, 0], e: [0, 1, 0] }[e.key.toLowerCase()]
    if (!movement) return
    e.preventDefault(); cancelReveal(); preview = false
    moveView(...movement.map(value => value * pose.focus * (e.shiftKey ? 0.06 : 0.02)))
    updateCamera()
  }, eventOptions)
  canvas.addEventListener('contextmenu', e => e.preventDefault(), eventOptions)
  document.addEventListener('visibilitychange', () => { previewPrevious=null;if (document.hidden) cancelReveal(true) }, eventOptions)
  motion.addEventListener('change', () => {
    if (motion.matches) { preview=false;previewPrevious=null;cancelReveal(true) }
    onRevealState(revealRequested)
  }, eventOptions)

  async function drawFrame() {
    if (disposed || !mesh) return
    if (renderPending) return renderPending
    const started=performance.now(),revision = cameraRevision
    const presentationTime = revealElapsed
    dirty = false
    renderer.getDrawingBufferSize(spark.renderSize)
    renderPending = spark.update({ scene, camera })
    try {
      await renderPending
      if (!disposed) {
        renderer.render(scene, camera)
        if ((revealRequested || frameLeases > 0) && destinationFrame.viewRevision !== cameraRevision) captureSceneFrame(renderer, destinationFrame, cameraRevision)
        reveal?.render(renderer, camera)
        revealPresentedTime = presentationTime
      }
      dirty = cameraRevision !== revision
    } finally {
      renderPending = null
      if(!disposed&&profile.limited&&++renderedFrames>2&&!presentationHolds&&!revealRequested){
        const next=adaptive.sample(performance.now()-started)
        if(next!==null){resolutionScale=next;resize();canvas.dataset.adaptiveScale=next.toFixed(2)}
      }
    }
  }

  try {
    onStatus('正在加载完整场景…')
    let response = await fetch(sceneUrl, { signal: abort.signal })
    if(!response.ok&&fallbackSceneUrl&&![401,403].includes(response.status)){
      quality='full';onStatus('轻量场景暂不可用，正在读取完整精度…')
      response=await fetch(fallbackSceneUrl,{signal:abort.signal})
    }
    if (!response.ok) throw new Error(`场景文件读取失败（HTTP ${response.status}）`)
    const bytes = await readSceneBytes(response,{signal:abort.signal,onProgress:value=>onStatus(downloadLabel(value))})
    if (abort.signal.aborted) throw new DOMException('加载已取消', 'AbortError')
    onStatus('正在解码和排序高斯…')
    mesh = new SplatMesh({ fileBytes: bytes, fileName: 'scene.ply', extSplats: true, lod: false, enableLod: false, maxSh: 0 })
    // Observe initialization failure before an abort can release the mesh.
    initialization = mesh.initialized
    await initialization
    initialization = null
    if (disposed || abort.signal.aborted) throw new DOMException('加载已取消', 'AbortError')
    scene.add(mesh)
    await drawFrame()
    if (disposed) throw new DOMException('加载已取消', 'AbortError')
    canvas.dataset.assetQuality=quality
    onStatus(`${quality==='mobile'?'流畅场景':'完整场景'} · ${mesh.numSplats.toLocaleString()} 个高斯`)
    canvas.dataset.ready = 'true'
    function animate(time) {
      if (disposed) return
      if(document.hidden){previewPrevious=null;frame=requestAnimationFrame(animate);return}
      if (revealStart !== null && !renderPending) {
        const clockElapsed = (time - revealStart) / 1000
        // Do not skip restoration/splash phases when a slow GPU stalls a frame.
        revealElapsed = revealMode === 'portal' ? Math.min(clockElapsed,revealElapsed+.1) : clockElapsed
        const state = reveal.update(revealElapsed, canvas.width, canvas.height, camera, renderer.getPixelRatio(),revealMode)
        dirty = true
        canvas.dataset.revealStage = state.stage
        canvas.dataset.revealSeparation = state.separation.toFixed(4)
        canvas.dataset.revealShape = state.shape.toFixed(4)
        canvas.dataset.revealSampling = state.sampling.toFixed(4)
        canvas.dataset.revealPhoto = state.photo.toFixed(4)
        canvas.dataset.revealData = state.data
        canvas.dataset.revealTime = state.time.toFixed(2)
        canvas.dataset.revealHandoff = 'viewport-particles'
        if (revealStage !== state.stage) { revealStage = state.stage; onStatus(`2D → 3D · ${state.stage}`) }
        if (state.done) { cancelReveal(true); canvas.dataset.revealStage = '完成' }
      } else if (preview) {
        previewElapsed+=previewPrevious===null?0:Math.min(.1,(time-previewPrevious)/1000)
        previewPrevious=time
        assignView(previewMotion(previewAnchor,previewElapsed))
        updateCamera()
      }
      // Spark can finish a worker sort after the camera has stopped moving.
      if (dirty && !renderPending && !presentationHolds) drawFrame().catch(error => {
        if (!disposed) { onStatus(`场景渲染失败：${error.message}`); dispose() }
      })
      frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    if (animateReveal) void playReveal()
    return {
      renderer, scene, camera, spark, mesh, reset, dispose,
      get quality(){return quality},
      async capturePNG() {
        if(disposed)throw new Error('场景已关闭')
        await drawFrame()
        if(disposed)throw new Error('场景已关闭')
        // Render and copy in the same task: WebGL clears its buffer after presentation.
        renderer.render(scene,camera)
        const copy=document.createElement('canvas')
        copy.width=canvas.width;copy.height=canvas.height
        copy.getContext('2d').drawImage(canvas,0,0)
        return new Promise((resolve,reject)=>copy.toBlob(blob=>blob?resolve(blob):reject(new Error('无法导出画面')),'image/png'))
      },
      playReveal, cancelReveal, prepareRevealDestination,
      prepareVisualDestination: viewState => prepareRevealDestination(viewState,{lightweight:true}),
      get sourceImageUrl() { return sourceImageUrl },
      resumeReveal(time=0) { if(revealRequested && reveal)revealStart=performance.now()-Math.max(0,Number.isFinite(time)?time:0)*1000 },
      get revealing() { return revealRequested },
      get revealTime() { return revealPresentedTime },
      get canReveal() { return Boolean(sourceImageUrl) && !motion.matches },
      get count() { return mesh.numSplats },
      get preview() { return preview },
      setPreview(value) {
        const next=Boolean(value)&&!motion.matches
        if(next&&!preview){cancelReveal(true);previewAnchor=getViewState();previewElapsed=0;previewPrevious=null}
        preview=next
        if(!preview){previewPrevious=null;updateCamera()}
      },
      setResolution(value) {
        const scale = Number(value)
        if (!Number.isFinite(scale) || scale <= 0) throw new Error('无效的显示分辨率')
        resolutionScale = THREE.MathUtils.clamp(scale, 0.25, 2);adaptive.reset(resolutionScale);resize()
      },
      getResolutionState: resolutionState,
      get navigation() { return navigation },
      setNavigation(value) {
        if (!['orbit', 'look'].includes(value)) throw new Error('无效的观察方式')
        if (navigation === value) return
        navigation = value; reset()
      },
      setCamera(newMetadata) { metadata = newMetadata; pose = sourceCameraPose(metadata); revealSamples = null; reveal?.dispose(); reveal = null; reset() },
      getViewState,
      getProjectionFrame: () => ({width,height,fit:camera.projectionMatrix.elements[0]*width/(2*metadata.intrinsic[0][0])}),
      getSourceFrame: () => ({ width: metadata.image_size[0], height: metadata.image_size[1], focus: pose.focus }),
      setPortalFrame(frame) {
        portalFrame=frame
        if(frame){
          preview=false; yaw=0; pitch=0; panX=0; panY=0; zoom=1
          dolly=pose.focus*(frame.advance ?? .035*frame.travel)
        }
        updateCamera()
      },
      setViewState(state) {
        const constrained = constrainView(state, limits())
        cancelReveal(); preview = false
        assignView(constrained)
        updateCamera()
      },
      async settled() { if (renderPending) await renderPending; await drawFrame() },
    }
  } catch (error) {
    dispose()
    throw error
  }
}
