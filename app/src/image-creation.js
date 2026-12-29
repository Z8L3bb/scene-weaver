import { createPixelRenderer } from './text-image-pixels.js'
import { captureAssistant, drawAssistantDeparture } from './assistant-particles.js'
import { dialogueKeywords, preparationState, advanceFormation } from './image-preparation.js'
import './image-creation.css'

const $ = id => document.getElementById(id)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const clamp = value => Math.max(0, Math.min(1, value))
function loadImage(url, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('已取消', 'AbortError')); return }
    const img = new Image()
    const abort = () => { img.onload = img.onerror = null; img.src = ''; reject(new DOMException('已取消', 'AbortError')) }
    signal.addEventListener('abort', abort, { once: true })
    img.onload = () => { signal.removeEventListener('abort', abort); resolve(img) }
    img.onerror = () => { signal.removeEventListener('abort', abort); reject(new Error('过程画面暂时无法读取')) }
    img.src = url
  })
}

export function createImageCreation({ base, jobId, generation, draftText = '', resume = false, closeAssistant, onClose, onFinal, onComplete, onFailure }) {
  const dialog = $('image-creation'), visual = $('image-creation-visual'), flight = $('image-handoff-canvas')
  const snapshot = resume ? null : captureAssistant($('assistant'))
  const abort = new AbortController(), signal = abort.signal
  let disposed = false, task = null, metadata = null, epoch = '', renderer = null, noise = null
  let frame = 0, pollTimer = null, last = performance.now(), elapsed = resume ? 2600 : 0
  let morphStarted = null, noiseStarted = null, stepStarted = null, finalStarted = null
  let formation = .08, fullyFormedAt = null, wordSignature = '', rendererSignature = '', previousFormation = null, wordsChangedAt = 0, connectionLost = false
  const startedAt = performance.now(), draftWords = dialogueKeywords(draftText)
  let noisePending = false, finalPending = false, finalImage = null, currentImage = null, previousImage = null
  let displayed = 0, queue = [], loaded = new Map(), fetching = false, phase = 'dialog'
  const ratio = generation?.aspect === 'wide' ? 1280 / 720 : generation?.aspect === 'landscape' ? 1152 / 864 : 1
  visual.width = 960; visual.height = Math.round(960 / ratio)
  $('image-creation-stage').style.setProperty('--image-aspect', String(ratio))
  $('image-creation-message').textContent = '正在凝聚你的想象'
  $('image-creation-detail').textContent = '整理本次画面要素'
  $('image-creation-error').hidden = true; $('image-creation-count').hidden = true
  dialog.dataset.phase = 'gathering'; visual.dataset.ready = 'true'; delete visual.dataset.step
  delete visual.dataset.formation; delete visual.dataset.preparationStage
  // Matching backdrops swap within one frame, preserving the blurred background.
  dialog.showModal(); closeAssistant(); dialog.focus({ preventScroll: true })
  $('image-creation-hide').onclick = () => { const previous = task; dispose(); onClose?.(previous) }
  $('image-creation-return').onclick = () => { dispose(); onFailure?.() }
  dialog.oncancel = event => { event.preventDefault(); $('image-creation-hide').click() }
  function resize() { flight.width = innerWidth; flight.height = innerHeight }
  resize(); window.addEventListener('resize', resize)
  function setPhase(value, message, detail) {
    const changed=phase!==value
    phase = value; dialog.dataset.phase = value; visual.dataset.phase = value
    if($('image-creation-message').textContent!==message)$('image-creation-message').textContent = message
    if (detail !== undefined && $('image-creation-detail').textContent!==detail) $('image-creation-detail').textContent = detail
    if(!changed&&$('image-creation-stage').getAttribute('aria-valuetext')===message)return
    $('image-creation-stage').setAttribute('role', ['gathering', 'keywords'].includes(value) ? 'progressbar' : 'group')
    $('image-creation-stage').setAttribute('aria-label', ['gathering', 'keywords'].includes(value) ? '文字成形 · 生成准备进度' : '图像生成过程')
    $('image-creation-stage').setAttribute('aria-valuetext', message)
  }
  function asset(name) { return `${base}/jobs/${encodeURIComponent(jobId)}/versions/${encodeURIComponent(task.version_id)}/assets/${name}?run=${encodeURIComponent(epoch)}` }
  function initializeWords() {
    const confirmed = (metadata?.keywords || []).map(word => word.text_zh).filter(word => typeof word === 'string' && word.trim()).slice(0, 8)
    const words = confirmed.length ? confirmed : draftWords
    const signature = JSON.stringify(words), nextRenderer = `${signature}:${Boolean(noise)}`
    if (renderer && rendererSignature === nextRenderer) return
    if (renderer && wordSignature !== signature) { previousFormation = renderer; wordsChangedAt = elapsed }
    const placeholder = document.createElement('canvas'); placeholder.width = 64; placeholder.height = Math.round(64 / ratio)
    const pc = placeholder.getContext('2d'); pc.fillStyle = '#888'; pc.fillRect(0, 0, placeholder.width, placeholder.height)
    renderer = createPixelRenderer(visual, noise || placeholder, [], null, words, 42, { transparent: true, hideCaption: true, layout: 'preparation' })
    wordSignature = signature; rendererSignature = nextRenderer
    visual.dataset.keywordSource = confirmed.length ? 'prompt' : 'dialogue'
    visual.dataset.keywordCount = String(words.length)
    visual.dataset.keywords = JSON.stringify(words)
  }
  initializeWords()
  async function poll() {
    if (disposed || !task?.version_id || fetching || task.status === 'failed') return
    fetching = true
    try {
      const response = await fetch(`${base}/jobs/${encodeURIComponent(jobId)}/versions/${encodeURIComponent(task.version_id)}/image-progress`, { signal, cache: 'no-store' })
      if (!response.ok) throw new Error('过程连接暂时中断')
      const data = await response.json()
      if (disposed) return
      if (epoch && epoch !== 'preparing' && epoch !== data.run_id) {
        noise = currentImage = previousImage = null; loaded.clear(); queue = []; displayed = 0
        morphStarted = noiseStarted = stepStarted = finalStarted = null; finalImage = null
        formation = .64; fullyFormedAt = null
      }
      epoch = data.run_id; metadata = data; connectionLost = false; initializeWords()
      if (data.noise && !noise && !noisePending) {
        noisePending = true; const run = epoch
        loadImage(asset(data.noise), signal).then(image => {
          if (disposed || run !== epoch) return
          noise = image; initializeWords()
        }).catch(() => {}).finally(() => { noisePending = false })
      }
      const run = epoch
      await Promise.all((data.frames || []).filter(item => !loaded.has(item.step)).slice(0, 6).map(async item => {
        loaded.set(item.step, 'loading')
        try {
          const image = await loadImage(asset(item.file), signal)
          if (disposed || run !== epoch) return
          loaded.set(item.step, { ...item, image })
        } catch { if (run === epoch) loaded.delete(item.step) }
      }))
      if (run === epoch) queue = [...loaded.values()].filter(value => typeof value === 'object' && value.step > displayed).sort((a, b) => a.step - b.step)
    } catch (error) {
      if (!disposed && error.name !== 'AbortError') connectionLost = true
    } finally {
      fetching = false
      if (!disposed) pollTimer = setTimeout(poll, 180)
    }
  }
  async function loadFinal() {
    if (!task?.version_id || task.status !== 'succeeded' || finalImage || finalPending || disposed) return
    finalPending = true
    try { const image = await loadImage(asset('image.png'), signal); if (!disposed) finalImage = image }
    catch { if (!disposed) $('image-creation-detail').textContent = '图片已生成，正在读取结果' }
    finally { finalPending = false }
  }
  function drawImage(image, opacity = 1) {
    if (!image) return
    const ctx = visual.getContext('2d'); ctx.globalAlpha = opacity; ctx.imageSmoothingEnabled = true
    ctx.drawImage(image, 0, 0, visual.width, visual.height); ctx.globalAlpha = 1
  }
  function showFinal() {
    if (finalStarted === null) { finalStarted = elapsed; onFinal?.(task) }
    setPhase('final', '想象，已经可见', '图片已生成')
    drawImage(currentImage || noise); drawImage(finalImage, reduced.matches ? 1 : clamp((elapsed - finalStarted) / 550))
    $('image-creation-count').hidden = true
    if (elapsed - finalStarted > (reduced.matches ? 250 : 1500)) { const result = task; dispose(); onComplete?.(result); return true }
    return false
  }
  function animate(now) {
    if (disposed) return
    if(document.hidden){last=now;frame=requestAnimationFrame(animate);return}
    const delta = document.hidden ? 0 : Math.min(100, now - last)
    elapsed += delta
    last = now
    const ctx = flight.getContext('2d'); ctx.clearRect(0, 0, flight.width, flight.height)
    if (phase === 'failed') { frame = requestAnimationFrame(animate); return }
    if (morphStarted === null) {
      const preparation = preparationState(task, metadata, Boolean(noise))
      formation = reduced.matches ? preparation.level : advanceFormation(formation, preparation.level, delta)
      const seconds = Math.max(task?.elapsed_sec || 0, (performance.now() - startedAt) / 1000)
      const detail = connectionLost ? '连接恢复后继续显示本次画面' : `${preparation.detail}${seconds >= 2 ? ` · ${Math.floor(seconds)} 秒` : ''}`
      setPhase(metadata?.keywords?.length ? 'keywords' : 'gathering', preparation.title, detail)
      visual.dataset.preparationStage = preparation.key
      visual.dataset.formation = formation.toFixed(3)
      if (reduced.matches) renderer({ phase: 'words', progress: 1 })
      else {
        visual.getContext('2d').clearRect(0, 0, visual.width, visual.height)
        drawAssistantDeparture(ctx, snapshot, elapsed, { gathering: true })
        const bounds = visual.getBoundingClientRect(), entrance = resume ? 1 : clamp(elapsed / 1250)
        const transition = clamp((elapsed - wordsChangedAt) / 350)
        if (previousFormation && transition < 1) previousFormation.formation(ctx, bounds, { level: formation, time: elapsed, entrance, snapshot, opacity: 1 - transition })
        else previousFormation = null
        renderer.formation(ctx, bounds, { level: formation, time: elapsed, entrance, snapshot, opacity: previousFormation ? transition : 1 })
      }
      if (noise && (reduced.matches || formation > .995)) {
        if (fullyFormedAt === null) fullyFormedAt = elapsed
        if (reduced.matches || (elapsed - fullyFormedAt > 260 && (resume || elapsed > 1500))) morphStarted = elapsed
      }
    } else if (!reduced.matches && elapsed - morphStarted < 2700) {
      setPhase('morph', '文字化成像素，揉合成一片噪声', '文字转场 · 视觉演绎')
      renderer({ phase: 'morph', progress: (elapsed - morphStarted) / 2700 })
    } else {
      if (noiseStarted === null) noiseStarted = elapsed
      if (!currentImage && (!queue.length || elapsed - noiseStarted < (reduced.matches ? 0 : 500))) {
        setPhase('noise', '从无序，开始构建画面', '本次生成的初始噪声可视化'); renderer({ phase: 'noise', progress: 1 })
      } else {
        const expected = (metadata.frames || []).find(item => item.step > displayed)
        if (queue.length && queue[0].step === expected?.step && (stepStarted === null || elapsed - stepStarted > (reduced.matches ? 250 : 180))) {
          const next = queue.shift(); previousImage = currentImage || noise; currentImage = next.image; displayed = next.step; stepStarted = elapsed
          queue = queue.filter(item => item.step > displayed)
        }
        if (currentImage) {
          setPhase('diffusion', '轮廓、光线、细节，逐渐清晰', `${metadata.model_label || '图像模型'} · 本次任务的真实步骤预览`)
          drawImage(previousImage); drawImage(currentImage, reduced.matches ? 1 : clamp((elapsed - stepStarted) / 100))
          $('image-creation-count').hidden = false; $('image-creation-count').textContent = `${String(displayed).padStart(2, '0')} / ${metadata.total} STEP`; visual.dataset.step = String(displayed)
        }
      }
      if (task?.status === 'succeeded') loadFinal()
      const allLoaded = (metadata?.frames || []).every(item => typeof loaded.get(item.step) === 'object' && item.step <= displayed)
      if (finalImage && metadata.status === 'complete' && allLoaded && !queue.length && (stepStarted === null || elapsed - stepStarted > 250)) { if (showFinal()) return }
    }
    if (task?.status === 'succeeded' && !noise) {
      loadFinal()
      if (finalImage && showFinal()) return
    }
    frame = requestAnimationFrame(animate)
  }
  frame = requestAnimationFrame(animate)
  function fail(message) {
    if (disposed) return
    setPhase('failed', '画面暂时未能生成', '对话与想法已经保留')
    $('image-creation-error').hidden = false; $('image-creation-error-text').textContent = message || '可以返回对话调整想法，或从失败步骤重试。'
    $('image-creation-count').hidden = true; clearTimeout(pollTimer)
  }
  function setTask(value) {
    if (disposed) return
    const needsPoll = !task?.version_id && value.version_id
    task = value
    if (value.status === 'failed') { fail(value.error?.message); return }
    if (needsPoll) poll()
  }
  function dispose() {
    if (disposed) return
    disposed = true; abort.abort(); cancelAnimationFrame(frame); clearTimeout(pollTimer); window.removeEventListener('resize', resize)
    $('image-creation-hide').onclick = null; $('image-creation-return').onclick = null; dialog.oncancel = null
    dialog.close(); flight.getContext('2d').clearRect(0, 0, flight.width, flight.height); visual.getContext('2d').clearRect(0, 0, visual.width, visual.height)
  }
  return { setTask, fail, dispose, get active() { return !disposed }, get taskId() { return task?.task_id } }
}
