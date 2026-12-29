import * as THREE from 'three'
import {portalSceneMotion, PORTAL_ENTRY_DURATION} from './portal-entry-motion.js'

import { createImageSpace, SPACE_DESCRIPTIONS, SPACE_STAGES } from './image-space.js'
import { REVEAL_DURATION, spaceMotion } from './generation-motion.js'
export { REVEAL_DURATION } from './generation-motion.js'

// Project actual SHARP centers back onto their source image. Keep the nearest
// sufficiently opaque sample in each screen cell, rather than animating random
// invented depth. The preview budget never changes the full scene's splats.
export function sampleRevealSplats(mesh, metadata, camera, budget = 24000) {
  const source = mesh.extSplats || mesh.packedSplats
  if (!source?.getSplat) throw new Error('场景不支持粒子演示')
  const [width, height] = metadata.image_size
  const K = metadata.intrinsic
  const columns = Math.max(1, Math.round(Math.sqrt(budget * width / height)))
  const rows = Math.max(1, Math.floor(budget / columns))
  const cells = new Map()
  const step = Math.max(1, Math.floor(mesh.numSplats / (budget * 5)))
  camera.updateMatrixWorld()
  const cv = new THREE.Vector3()
  for (let index = 0; index < mesh.numSplats; index += step) {
    const splat = source.getSplat(index)
    if (splat.opacity < .12) continue
    cv.copy(splat.center).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
    const depth = -cv.z
    if (!(depth > camera.near)) continue
    const u = (K[0][0] * cv.x / depth + K[0][2]) / width
    const v = (-K[1][1] * cv.y / depth + K[1][2]) / height
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
    const cell = Math.floor(v * rows) * columns + Math.floor(u * columns)
    // Spark decodes into a shared scratch record; retain values, not that record.
    if (!cells.has(cell) || depth < cells.get(cell).depth) cells.set(cell, {
      splat: {
        center: splat.center.clone(), color: splat.color.clone(), opacity: splat.opacity,
        scales: splat.scales?.clone() || new THREE.Vector3(.01, .01, .01),
        quaternion: splat.quaternion?.clone() || new THREE.Quaternion(),
      }, u, v, depth,
    })
  }
  if (!cells.size) throw new Error('场景没有可演示的可见粒子')
  return [...cells.values()]
}

export async function createSceneReveal({ mesh, metadata, camera, sourceUrl, signal, samples, frame, container }) {
  samples ||= sampleRevealSplats(mesh, metadata, camera)
  const composition = await createImageSpace({ sourceUrl, signal, samples, frame, mesh, metadata, sourceCamera: camera })
  composition.attachAnnotations(container)
  const presentation = document.createElement('div')
  presentation.className = 'space-replay-presentation'
  presentation.hidden = true
  const caption = document.createElement('p')
  caption.setAttribute('role', 'status')
  const provenance = document.createElement('span')
  provenance.className = 'space-replay-provenance'
  provenance.textContent = '场景数据回放 · 过程演出'
  const steps = document.createElement('div')
  steps.className = 'space-replay-steps'
  for (const [index, name] of SPACE_STAGES.entries()) {
    const step = document.createElement('span'); step.textContent = `0${index + 1} ${name}`; steps.append(step)
  }
  presentation.append(provenance, caption, steps); container?.append(presentation)
  return {
    count: composition.count,
    update(elapsed, width, height, destinationCamera, pixelRatio = 1, mode = 'default') {
      const state = mode === 'portal' ? portalSceneMotion(elapsed) : spaceMotion(elapsed)
      composition.update(state, width, height, destinationCamera, { pixelRatio })
      presentation.hidden = false
      presentation.style.opacity = String(1 - state.fade)
      caption.textContent = SPACE_DESCRIPTIONS[state.stage]
      Array.from(steps.children).forEach((step, index) => {
        step.classList.toggle('active', index === state.stage)
        if (index === state.stage) step.setAttribute('aria-current', 'step')
        else step.removeAttribute('aria-current')
      })
      return { time: elapsed, sampling: state.sampling, photo: state.photo, stage: SPACE_STAGES[state.stage], separation: state.separation, shape: state.shape, data: 'scene', done: elapsed >= (mode === 'portal' ? PORTAL_ENTRY_DURATION : REVEAL_DURATION) }
    },
    render: composition.render,
    stop() { composition.stop(); presentation.hidden = true },
    dispose() { composition.dispose(); presentation.remove() },
  }
}
