import * as THREE from 'three'
import { translateView } from './viewer-controls.js'
import { frameCoverage } from './agent-tour-coverage.js'

const fields = ['yaw', 'pitch', 'panX', 'panY', 'dolly', 'zoom']
export const tourLimits = focus => ({ yaw: THREE.MathUtils.degToRad(12), pitch: THREE.MathUtils.degToRad(8), pan: focus * .08, back: -focus * .05, forward: focus * .12 })
export const walkingLimits = focus => ({ yaw: THREE.MathUtils.degToRad(18), pitch: THREE.MathUtils.degToRad(6), pan: focus * .10, back: -focus * .20, forward: focus * .24 })

function trackingBounds(focus, start, walking = false) {
  const limits = walking ? walkingLimits(focus) : tourLimits(focus)
  const bounds = { yaw: [-limits.yaw, limits.yaw], pitch: [-limits.pitch, limits.pitch], panX: [-limits.pan, limits.pan], panY: [-limits.pan, limits.pan], dolly: [limits.back, limits.forward] }
  // A manually chosen view can already be outside the tour envelope. Preserve
  // it on resume; permit small model moves inward without a reset or more drift.
  return Object.fromEntries(Object.entries(bounds).map(([key, [low, high]]) => [key, [Math.min(low, start[key]), Math.max(high, start[key])]]))
}

export function validateTourAction(value) {
  if (!value || !['move', 'hold'].includes(value.action)) throw new Error('导览动作格式无效')
  if (value.body || value.gaze) {
    if (!value.body || !value.gaze || !['walk', 'pause'].includes(value.primitive)) throw new Error('第一人称动作无效')
    for (const [part, field, limit] of [['body', 'heading_deg', 8], ['body', 'forward_ratio', .08], ['body', 'right_ratio', .025], ['gaze', 'yaw_deg', 12], ['gaze', 'pitch_deg', 4]]) {
      if (!Number.isFinite(value[part][field]) || Math.abs(value[part][field]) > limit) throw new Error('第一人称动作超出范围')
    }
    if (!Number.isFinite(value.duration_ms) || value.duration_ms < 5000 || value.duration_ms > 10000) throw new Error('第一人称动作时间无效')
    if (value.primitive === 'pause' && (value.body.forward_ratio !== 0 || value.body.right_ratio !== 0)) throw new Error('停步时身体不能移动')
    if (value.action !== 'move') throw new Error('第一人称动作类型无效')
    return value
  }
  for (const [field, limit] of [['delta_yaw_deg', 4], ['delta_pitch_deg', 3], ['right_ratio', .02], ['up_ratio', .02], ['forward_ratio', .025]]) {
    if (!Number.isFinite(value[field]) || Math.abs(value[field]) > limit) throw new Error('导览动作超出范围')
  }
  if (!Number.isFinite(value.duration_ms) || value.duration_ms < 2000 || value.duration_ms > 4500) throw new Error('导览动作时间无效')
  if (value.action === 'hold' && ['delta_yaw_deg', 'delta_pitch_deg', 'right_ratio', 'up_ratio', 'forward_ratio'].some(key => value[key] !== 0)) throw new Error('保持视角时不能移动')
  return value
}

export function actionTarget(start, action, pose, camera) {
  validateTourAction(action)
  if (action.body) {
    const heading = THREE.MathUtils.degToRad(action.body.heading_deg)
    const bounds = trackingBounds(pose.focus, start, true)
    const requested = {
      ...start,
      panX: start.panX + pose.focus * (Math.cos(heading) * action.body.right_ratio - Math.sin(heading) * action.body.forward_ratio),
      dolly: start.dolly + pose.focus * (Math.cos(heading) * action.body.forward_ratio + Math.sin(heading) * action.body.right_ratio),
      // Body heading controls horizontal travel; gaze is a separate offset.
      yaw: THREE.MathUtils.degToRad(action.body.heading_deg + action.gaze.yaw_deg),
      pitch: THREE.MathUtils.degToRad(action.gaze.pitch_deg),
    }
    const state = Object.fromEntries(fields.map(key => [key, bounds[key] ? THREE.MathUtils.clamp(requested[key], ...bounds[key]) : requested[key]]))
    return { state, clipped: fields.some(key => Math.abs(state[key] - requested[key]) > 1e-8) }
  }
  const loose = { yaw: Infinity, pitch: Infinity, pan: Infinity, back: -Infinity, forward: Infinity }
  const requested = translateView(start, pose, camera, action.right_ratio * pose.focus, action.up_ratio * pose.focus, action.forward_ratio * pose.focus, loose)
  requested.yaw += THREE.MathUtils.degToRad(action.delta_yaw_deg)
  requested.pitch += THREE.MathUtils.degToRad(action.delta_pitch_deg)
  const bounds = trackingBounds(pose.focus, start)
  const state = {
    ...requested,
    yaw: THREE.MathUtils.clamp(requested.yaw, ...bounds.yaw),
    pitch: THREE.MathUtils.clamp(requested.pitch, ...bounds.pitch),
    panX: THREE.MathUtils.clamp(requested.panX, ...bounds.panX),
    panY: THREE.MathUtils.clamp(requested.panY, ...bounds.panY),
    dolly: THREE.MathUtils.clamp(requested.dolly, ...bounds.dolly),
    zoom: start.zoom,
  }
  return { state, clipped: fields.some(key => Math.abs(state[key] - requested[key]) > 1e-8) }
}

export function interpolatedView(start, end, progress) {
  const t = THREE.MathUtils.clamp(progress, 0, 1)
  const smooth = t * t * (3 - 2 * t)
  return Object.fromEntries(fields.map(key => [key, THREE.MathUtils.lerp(start[key], end[key], smooth)]))
}

function abortError() { return new DOMException('导览已停止', 'AbortError') }

// Exact critically damped integration keeps position and velocity continuous
// when a new Agent target arrives, even at the renderer's variable frame rate.
export function trackingStep(position, velocity, target, omega, seconds) {
  const offset = position - target
  const slope = velocity + omega * offset
  const decay = Math.exp(-omega * seconds)
  return { position: target + (offset + slope * seconds) * decay, velocity: (velocity - omega * slope * seconds) * decay }
}

export function createTourMotion(viewer, pose, signal, { schedule = requestAnimationFrame, cancel = cancelAnimationFrame } = {}) {
  let expected = viewer.getViewState(), target = { ...expected }, velocity = Object.fromEntries(fields.map(key => [key, 0]))
  let handle, lastTime = null, omega = .375, invalid = false, stopped = false, command = null
  const initial = { ...expected }
  let bounds = trackingBounds(pose.focus, initial), walking = false, headOmega = omega, pauseRates = null
  const matches = () => { const actual = viewer.getViewState(); return fields.every(key => Math.abs(actual[key] - expected[key]) <= 1e-8) }
  function stop() {
    stopped = true; cancel(handle)
    signal.removeEventListener('abort', stop)
  }
  function frame(time) {
    if (stopped || signal.aborted) return
    // Do not overwrite an external camera change, even without a DOM event.
    if (!matches()) { invalid = true; stop(); return }
    const seconds = lastTime === null ? 0 : Math.min(.1, Math.max(0, (time - lastTime) / 1000))
    lastTime = time
    const state = { ...expected }
    for (const key of fields) {
      const rate = pauseRates?.[key]
      const decay = rate ? Math.exp(-rate * seconds) : null
      const next = rate ? { position: expected[key] + velocity[key] * (1 - decay) / rate, velocity: velocity[key] * decay } : trackingStep(expected[key], velocity[key], target[key], walking && (key === 'yaw' || key === 'pitch') ? headOmega : omega, seconds)
      state[key] = bounds[key] ? THREE.MathUtils.clamp(next.position, ...bounds[key]) : next.position
      velocity[key] = state[key] === next.position ? next.velocity : 0
    }
    viewer.setViewState(state)
    expected = viewer.getViewState()
    handle = schedule(frame)
  }
  signal.addEventListener('abort', stop, { once: true })
  return {
    assertOwned() {
      if (signal.aborted) throw abortError()
      if (invalid || !matches()) throw new Error('视角已由其他操作改变，导览已暂停。')
    },
    prime(position) {
      this.assertOwned()
      if (command) throw new Error('进入起点只能在首次运动前设置')
      const allowed = trackingBounds(pose.focus, initial, true)
      if (fields.some(key => !Number.isFinite(position[key]) || (allowed[key] && (position[key] < allowed[key][0] || position[key] > allowed[key][1]))) || position.zoom !== expected.zoom || position.panY !== expected.panY) throw new Error('进入起点超出可用范围')
      viewer.setViewState(position)
      expected = viewer.getViewState(); target = { ...expected }
    },
    retarget(action, horizonMs) {
      this.assertOwned()
      const start = viewer.getViewState(), next = actionTarget(start, action, pose, viewer.camera)
      return this.followTarget(action, next.state, horizonMs, next.clipped)
    },
    followTarget(action, position, horizonMs, clipped = false) {
      this.assertOwned(); validateTourAction(action)
      const start = viewer.getViewState()
      if (fields.some(key => !Number.isFinite(position[key])) || position.zoom !== start.zoom) throw new Error('空间路线目标无效')
      walking = Boolean(action.body)
      bounds = trackingBounds(pose.focus, initial, walking)
      const previousTarget = target
      target = Object.fromEntries(fields.map(key => [key, bounds[key] ? THREE.MathUtils.clamp(position[key], ...bounds[key]) : position[key]]))
      pauseRates = null
      if (walking && action.primitive === 'pause') {
        pauseRates = {}
        for (const key of ['panX', 'panY', 'dolly']) {
          const remaining = previousTarget[key] - start[key]
          // Decelerate within the already-authorized segment, without the
          // spring pulling the body backwards after coming to a stop.
          if (remaining * velocity[key] <= 0) velocity[key] = 0
          const rate = Math.max(1.6, Math.abs(velocity[key]) / Math.max(1e-9, Math.abs(remaining)))
          pauseRates[key] = rate; target[key] = start[key] + velocity[key] / rate
        }
      }
      if (action.action === 'hold') target = { ...start }
      // The model duration expresses tempo; stretch it to cover observation
      // latency. We approach only the model's bounded target, never extrapolate.
      const duration = walking ? action.duration_ms : Math.max(8000, horizonMs) * action.duration_ms / 3000
      omega = walking ? 4000 / duration : THREE.MathUtils.clamp(3000 / duration, .14, .55)
      headOmega = 1.8
      if (action.action === 'hold') velocity = Object.fromEntries(fields.map(key => [key, 0]))
      command = { action, target: { ...target }, horizon_ms: Math.round(duration), clipped, ...(walking ? { body_heading_deg: action.body.heading_deg } : {}) }
      if (handle === undefined) handle = schedule(frame)
      return { start, end: { ...start }, target: { ...target }, clipped, horizon_ms: command.horizon_ms }
    },
    snapshot() { return command ? { ...command, target: { ...target } } : null },
    async finish() {
      // Finite diagnostic runs finish at their last target; ambient tours keep
      // tracking while the next real screenshot is being judged.
      while (!signal.aborted && fields.some(key => Math.abs(expected[key] - target[key]) > 1e-5 || Math.abs(velocity[key]) > 1e-5)) {
        this.assertOwned(); await waitForTour(50, signal)
      }
      this.assertOwned(); viewer.setViewState(target); expected = viewer.getViewState(); stop()
    },
    stop,
  }
}

export function waitForTour(ms, signal) {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(abortError()) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', aborted); resolve() }, ms)
    signal.addEventListener('abort', aborted, { once: true })
  })
}

export function moveCamera(viewer, action, pose, signal) {
  if (signal.aborted) return Promise.reject(abortError())
  const start = viewer.getViewState()
  const target = actionTarget(start, action, pose, viewer.camera)
  return new Promise((resolve, reject) => {
    let handle, began = null
    const aborted = () => { cancelAnimationFrame(handle); reject(abortError()) }
    signal.addEventListener('abort', aborted, { once: true })
    function frame(time) {
      if (signal.aborted) return aborted()
      began ??= time
      const progress = Math.min(1, (time - began) / action.duration_ms)
      viewer.setViewState(interpolatedView(start, target.state, progress))
      if (progress < 1) handle = requestAnimationFrame(frame)
      else {
        signal.removeEventListener('abort', aborted)
        resolve({ start, end: viewer.getViewState(), clipped: target.clipped })
      }
    }
    handle = requestAnimationFrame(frame)
  })
}

// WebGL's default buffer is cleared after presentation. Render and copy in
// the same task so the image sent to 成景助手 contains the actual scene.
export async function captureTourFrame(viewer, maxSize = 640, signal) {
  await viewer.settled()
  if (signal?.aborted) throw abortError()
  viewer.renderer.render(viewer.scene, viewer.camera)
  const source = viewer.renderer.domElement
  const ratio = Math.min(1, maxSize / Math.max(source.width, source.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(64, Math.round(source.width * ratio))
  canvas.height = Math.max(64, Math.round(source.height * ratio))
  const ctx = canvas.getContext('2d')
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return { frame: canvas.toDataURL('image/jpeg', .82), width: canvas.width, height: canvas.height, state: viewer.getViewState(), coverage: frameCoverage(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height) }
}
