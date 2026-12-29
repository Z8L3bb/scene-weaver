import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { decodeParticlesBin, fovFromIntrinsic } from '../src/particles-bin.js'
import { calibratedProjection, sourceCameraPose } from '../src/camera.js'

function records(count = 37) {
  const bytes = new ArrayBuffer(4 + count * 56), view = new DataView(bytes)
  view.setUint32(0, count, true)
  for (let i = 0; i < count; i++) {
    const values = [i, i * 2, i + 10, (0.2 - 0.5) / 0.28209479177387814, 0, (0.9 - 0.5) / 0.28209479177387814, -10, -2, -3, -4, 1, 0, 0, 0]
    values.forEach((value, field) => view.setFloat32(4 + i * 56 + field * 4, value, true))
  }
  return bytes
}

test('fractional quality samples complete records and preserves SH0 colors/opacity', () => {
  for (const quality of [0.05, 0.25, 0.3, 0.4, 0.55, 0.95, 1]) {
    const data = decodeParticlesBin(records(), quality)
    const want = Math.round(37 * quality)
    assert.equal(data.rendered, want)
    for (let i = 0; i < want; i++) {
      const source = Math.floor(i * 37 / want)
      assert.equal(data.positions[i * 3], source)
      assert.equal(data.positions[i * 3 + 2], source + 10)
      assert.ok(Math.abs(data.colors[i * 3] - 0.2) < 1e-6)
      assert.ok(Math.abs(data.colors[i * 3 + 2] - 0.9) < 1e-6)
      assert.equal(data.rotations[i * 4], 1)
      assert.ok(data.opacities[i] < 0.001, 'transparent Gaussians must not be artificially made opaque')
      assert.ok(Math.abs(data.scales[i * 3] - Math.exp(-2)) < 1e-6)
    }
  }
})

test('decoder rejects truncated/corrupt assets and invalid quality', () => {
  assert.throws(() => decodeParticlesBin(new ArrayBuffer(0)))
  assert.throws(() => decodeParticlesBin(new ArrayBuffer(4)))
  assert.throws(() => decodeParticlesBin(records().slice(0, -1)))
  for (const q of [0, -1, NaN, 2]) assert.throws(() => decodeParticlesBin(records(), q))
  const data = records(), view = new DataView(data)
  view.setFloat32(4 + 30 * 56, NaN, true)
  assert.throws(() => decodeParticlesBin(data), /Invalid Gaussian at record 30/)
})

const metadata = {
  intrinsic: [[400, 0, 245], [0, 500, 251], [0, 0, 1]],
  extrinsic: [[1, 0, 0, -2], [0, 1, 0, 3], [0, 0, 1, -4]],
  image_size: [512, 512], disparity: [0.01, 0.1], color_space: 0,
}

test('source pose honors extrinsic translation and OpenCV axes', () => {
  const pose = sourceCameraPose(metadata)
  assert.deepEqual(pose.position.toArray(), [2, -3, 4])
  assert.deepEqual(pose.forward.toArray(), [0, 0, 1])
  assert.deepEqual(pose.up.toArray(), [0, -1, 0])
  assert.equal(pose.focus, 10)
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 1000)
  camera.position.copy(pose.position); camera.quaternion.copy(pose.quaternion); camera.updateMatrixWorld()
  calibratedProjection(camera, metadata, 512, 512)
  const world = new THREE.Vector3(3, -1, 14)
  const projected = world.project(camera)
  assert.ok(Math.abs((projected.x + 1) * 256 - 285) < 1e-8)
  assert.ok(Math.abs((1 - projected.y) * 256 - 351) < 1e-8)
  assert.ok(Math.abs(fovFromIntrinsic(metadata.intrinsic, [512, 512]) - 2 * Math.atan(256 / 500) * 180 / Math.PI) < 1e-9)
})

test('calibration contains the source frame instead of stretching it', () => {
  const pose = sourceCameraPose(metadata)
  const camera = new THREE.PerspectiveCamera(60, 1, 0.01, 1000)
  camera.position.copy(pose.position); camera.quaternion.copy(pose.quaternion); camera.updateMatrixWorld()
  calibratedProjection(camera, metadata, 1024, 512)
  const p = new THREE.Vector3(3, -1, 14).project(camera)
  assert.ok(Math.abs((p.x + 1) * 512 - (285 + 256)) < 1e-8)
  assert.ok(Math.abs((1 - p.y) * 256 - 351) < 1e-8)
})
