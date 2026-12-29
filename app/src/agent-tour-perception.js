import { applyViewPose, sourceCameraPose } from './camera.js'
import { sampleRevealSplats } from './agent-tour-samples.js'
import { actionTarget, captureTourFrame } from './agent-tour-motion.js'

export function summarizeTourDepth(samples, focus, columns = 8, rows = 6) {
  const buckets = Array.from({ length: columns * rows }, () => [])
  const depths = []
  for (const sample of samples) {
    if (!(sample.depth > 0) || !Number.isFinite(sample.depth) || sample.u < 0 || sample.u >= 1 || sample.v < 0 || sample.v >= 1) continue
    const depth = sample.depth / focus
    buckets[Math.floor(sample.v * rows) * columns + Math.floor(sample.u * columns)].push(depth)
    depths.push(depth)
  }
  const quantile = (items, q) => items.length ? items[Math.floor((items.length - 1) * q)] : null
  depths.sort((a, b) => a - b)
  return {
    columns, rows, sample_count: depths.length,
    depth_ratio_grid: buckets.map(items => quantile(items.sort((a, b) => a - b), .5)),
    near_ratio: quantile(depths, .1), median_ratio: quantile(depths, .5), far_ratio: quantile(depths, .9),
    meaning: '源图坐标网格中已重建高斯中心的近侧采样深度/focus；是估计深度，不是可通行地图或几何置信度。空格表示没有有效采样。',
  }
}

export { frameCoverage } from './agent-tour-coverage.js'

export function resolveTourFocus(depth, focusPoint) {
  if (!depth || !focusPoint) return null
  const column = Math.min(depth.columns - 1, Math.floor(focusPoint.u * depth.columns))
  const row = Math.min(depth.rows - 1, Math.floor(focusPoint.v * depth.rows))
  return depth.depth_ratio_grid[row * depth.columns + column] ?? null
}

export function readTourDepth(viewer, scene) {
  const pose=sourceCameraPose(scene.camera),sourceCamera=viewer.camera.clone()
  applyViewPose(sourceCamera,pose,{yaw:0,pitch:0,panX:0,panY:0,dolly:0,zoom:1},'look')
  return summarizeTourDepth(sampleRevealSplats(viewer.mesh,scene.camera,sourceCamera,6000),pose.focus)
}

export async function inspectTourScene(viewer, scene, signal, { probe = true } = {}) {
  const pose = sourceCameraPose(scene.camera), start = viewer.getViewState()
  const depth=readTourDepth(viewer,scene)
  if (!probe) return { depth, probes: [], entry_candidates: [] }
  const probes = [], entry_candidates = []
  let expected = start
  const check = () => {
    if (signal.aborted) throw new DOMException('导览已停止', 'AbortError')
    const actual = viewer.getViewState()
    if (Object.keys(expected).some(key => Math.abs(actual[key] - expected[key]) > 1e-8)) throw new Error('准备期间视角已由其他操作改变。')
  }
  try {
    for (const [name, yaw, forward] of [['left', 8, 0], ['right', -8, 0], ['forward', 0, .06]]) {
      check()
      const action = { action: 'move', primitive: forward ? 'walk' : 'pause', body: { heading_deg: 0, forward_ratio: forward, right_ratio: 0 }, gaze: { yaw_deg: yaw, pitch_deg: 0 }, duration_ms: 6000 }
      const camera = viewer.camera.clone(); applyViewPose(camera, pose, start, 'look')
      const target = actionTarget(start, action, pose, camera)
      viewer.setViewState(target.state); expected = viewer.getViewState()
      const shot = await captureTourFrame(viewer, 384, signal)
      check(); probes.push({ name, ...shot })
    }
    for (const [name, ratio] of [['near', -.08], ['far', -.18]]) {
      check()
      const state = { ...start, dolly: start.dolly + ratio * pose.focus }
      viewer.setViewState(state); expected = viewer.getViewState()
      const shot = await captureTourFrame(viewer, 320, signal)
      check(); entry_candidates.push({ name, ...shot })
    }
  } finally {
    // Manual takeover/disposal must never be overwritten by a late restore.
    if (!signal.aborted && Object.keys(expected).every(key => Math.abs(viewer.getViewState()[key] - expected[key]) <= 1e-8)) viewer.setViewState(start)
  }
  return { depth, probes, entry_candidates }
}
