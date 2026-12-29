import * as THREE from 'three'

// Independent demo adapter. The workbench's particle reveal is being edited
// separately; this viewer uses a source-photo dissolve and actual Gaussian depth.
export function sampleRevealSplats(mesh, metadata, camera, budget = 6000) {
  const source = mesh.extSplats || mesh.packedSplats
  if (!source?.getSplat) throw new Error('场景缺少可读取的高斯数据')
  const [width, height] = metadata.image_size, K = metadata.intrinsic
  const columns = Math.max(1, Math.round(Math.sqrt(budget * width / height)))
  const rows = Math.max(1, Math.floor(budget / columns)), cells = new Map(), point = new THREE.Vector3()
  const step = Math.max(1, Math.floor(mesh.numSplats / (budget * 5)))
  camera.updateMatrixWorld(); mesh.updateMatrixWorld()
  for (let index = 0; index < mesh.numSplats; index += step) {
    const splat = source.getSplat(index)
    if (splat.opacity < .12) continue
    point.copy(splat.center).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
    const depth = -point.z
    if (!(depth > camera.near)) continue
    const u = (K[0][0] * point.x / depth + K[0][2]) / width
    const v = (-K[1][1] * point.y / depth + K[1][2]) / height
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
    const key = Math.floor(v * rows) * columns + Math.floor(u * columns)
    if (!cells.has(key) || depth < cells.get(key).depth) cells.set(key, { u, v, depth })
  }
  if (!cells.size) throw new Error('场景没有可读取的源图深度')
  return [...cells.values()]
}

export async function createSceneReveal() {
  throw new Error('独立导览使用源图转场')
}
