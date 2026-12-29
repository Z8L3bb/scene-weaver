import * as THREE from 'three'

export function viewLimits(navigation, exploration, focus) {
  return {
    yaw: navigation === 'look' ? Math.PI : exploration ? Math.PI / 4 : 0.1,
    pitch: navigation === 'look' ? exploration ? Math.PI * 4 / 9 : 0.7 : exploration ? Math.PI / 6 : 0.06,
    pan: focus * (exploration ? 0.5 : 0.03),
    back: exploration ? -focus * 0.5 : 0,
    forward: exploration ? focus * 0.65 : 0,
  }
}

export function constrainView(state, limits) {
  if (!state || ['yaw', 'pitch', 'panX', 'panY', 'zoom'].some(key => !Number.isFinite(state[key])) || !Number.isFinite(state.dolly ?? 0)) {
    throw new Error('无效的观察位置')
  }
  return {
    yaw: THREE.MathUtils.clamp(state.yaw, -limits.yaw, limits.yaw),
    pitch: THREE.MathUtils.clamp(state.pitch, -limits.pitch, limits.pitch),
    panX: THREE.MathUtils.clamp(state.panX, -limits.pan, limits.pan),
    panY: THREE.MathUtils.clamp(state.panY, -limits.pan, limits.pan),
    dolly: THREE.MathUtils.clamp(state.dolly ?? 0, limits.back, limits.forward),
    zoom: THREE.MathUtils.clamp(state.zoom, 0.8, 2.5),
  }
}

// Store translation in the source camera's axes, so turning after a move does
// not rotate the camera position. Input movement follows the current view.
export function translateView(state, pose, camera, right, up, forward, limits) {
  const delta = new THREE.Vector3(right, up, -forward).applyQuaternion(camera.quaternion)
  const sourceRight = new THREE.Vector3(1, 0, 0).applyQuaternion(pose.quaternion)
  return constrainView({
    ...state,
    panX: state.panX + delta.dot(sourceRight),
    panY: state.panY + delta.dot(pose.up),
    dolly: (state.dolly ?? 0) + delta.dot(pose.forward),
  }, limits)
}

// Supersampling improves display edges; it cannot add missing source detail.
// Bound allocations on large/high-DPI screens and respect GPU dimensions.
export function drawingPixelRatio(width, height, deviceRatio, scale, maxDimension, maxPixels = 12_000_000) {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('无效的显示分辨率')
  const requested = Math.min(deviceRatio || 1, 2) * THREE.MathUtils.clamp(scale, 0.25, 2)
  return Math.min(requested, maxDimension / width, maxDimension / height, Math.sqrt(maxPixels / (width * height)))
}
