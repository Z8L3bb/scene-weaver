import * as THREE from 'three'

/** SHARP world -> OpenCV camera -> Three.js camera, without moving the scene. */
export function sourceCameraPose(metadata) {
  const rows = metadata?.extrinsic
  if (!Array.isArray(rows) || rows.length !== 3 || rows.some(row => !Array.isArray(row) || row.length !== 4 || row.some(v => !Number.isFinite(v)))) {
    throw new Error('场景相机姿态无效，请重新准备场景资产')
  }
  const worldToCv = new THREE.Matrix4().set(...rows.flat(), 0, 0, 0, 1)
  const cvToGl = new THREE.Matrix4().makeScale(1, -1, -1)
  const cameraWorld = cvToGl.multiply(worldToCv).invert()
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  cameraWorld.decompose(position, quaternion, new THREE.Vector3())
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion)
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion)
  const nearDisparity = metadata.disparity?.[1]
  const focus = Number.isFinite(nearDisparity) && nearDisparity > 0 ? 1 / nearDisparity : 5
  return { position, quaternion, forward, up, focus }
}

/** Apply source-relative translation without changing the calibrated lens. */
export function applyViewPose(camera, pose, state, navigation = 'orbit') {
  const { yaw, pitch, panX, panY, dolly = 0 } = state
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(pose.quaternion)
  const translation = right.clone().multiplyScalar(panX)
    .addScaledVector(pose.up, panY).addScaledVector(pose.forward, dolly)
  camera.up.copy(pose.up)
  if (navigation === 'look') {
    camera.position.copy(pose.position).add(translation)
    camera.quaternion.copy(pose.quaternion)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch))
  } else {
    const target = pose.position.clone().addScaledVector(pose.forward, pose.focus).add(translation)
    const offset = pose.forward.clone().multiplyScalar(-pose.focus)
    offset.applyAxisAngle(pose.up, yaw).applyAxisAngle(right, pitch)
    camera.position.copy(target).add(offset)
    camera.lookAt(target)
  }
  camera.updateMatrixWorld()
}

/** Preserve calibrated fx/fy/principal point and contain the source frame. */
export function calibratedProjection(camera, metadata, width, height, zoom = 1, frame = null) {
  const K = metadata?.intrinsic
  const [sourceWidth, sourceHeight] = metadata?.image_size ?? []
  if (!K || !Number.isFinite(K[0]?.[0]) || !Number.isFinite(K[1]?.[1]) || K[0][0] <= 0 || K[1][1] <= 0 || !(sourceWidth > 0 && sourceHeight > 0)) {
    throw new Error('场景相机内参无效，请重新准备场景资产')
  }
  const fit = frame?.fit ?? Math.min(width / sourceWidth, height / sourceHeight) * zoom
  const fx = K[0][0] * fit
  const fy = K[1][1] * fit
  const cx = width / 2 + (K[0][2] - sourceWidth / 2) * fit + (frame?.offsetX || 0)
  const cy = height / 2 + (K[1][2] - sourceHeight / 2) * fit + (frame?.offsetY || 0)
  const n = camera.near, f = camera.far
  camera.projectionMatrix.set(
    2 * fx / width, 0, 1 - 2 * cx / width, 0,
    0, 2 * fy / height, 2 * cy / height - 1, 0,
    0, 0, -(f + n) / (f - n), -2 * f * n / (f - n),
    0, 0, -1, 0,
  )
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
}
