import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { applyViewPose, calibratedProjection, sourceCameraPose } from '../src/camera.js'
import { constrainView, drawingPixelRatio, translateView, viewLimits } from '../src/viewer-controls.js'

const metadata = {
  intrinsic: [[400, 0, 256], [0, 400, 256], [0, 0, 1]],
  extrinsic: [[1, 0, 0, -2], [0, 1, 0, 3], [0, 0, 1, -4]],
  image_size: [512, 512], disparity: [.01, .2],
}
const zero = { yaw: 0, pitch: 0, panX: 0, panY: 0, dolly: 0, zoom: 1 }
const close = (actual, expected) => assert.ok(actual.distanceTo(expected) < 1e-10, `${actual.toArray()} != ${expected.toArray()}`)

test('forward movement changes camera position and perspective without changing the lens', () => {
  const pose = sourceCameraPose(metadata)
  const camera = new THREE.PerspectiveCamera()
  applyViewPose(camera, pose, zero)
  calibratedProjection(camera, metadata, 512, 512)
  const lens = camera.projectionMatrix.clone()
  const point = pose.position.clone().add(new THREE.Vector3(1, 0, 4))
  const before = point.clone().project(camera).x
  const moved = translateView(zero, pose, camera, 0, 0, 1, viewLimits('orbit', true, pose.focus))
  applyViewPose(camera, pose, moved)
  close(camera.position, pose.position.clone().addScaledVector(pose.forward, 1))
  assert.ok(point.clone().project(camera).x > before)
  assert.deepEqual(camera.projectionMatrix.elements, lens.elements)
  applyViewPose(camera, pose, zero)
  close(camera.position, pose.position)
  close(camera.getWorldDirection(new THREE.Vector3()), pose.forward)
})

test('translation follows the turned view and remains stationary when turning again', () => {
  const pose = sourceCameraPose(metadata)
  const camera = new THREE.PerspectiveCamera()
  const state = { ...zero, yaw: Math.PI / 3, pitch: -.3 }
  applyViewPose(camera, pose, state, 'look')
  const forward = camera.getWorldDirection(new THREE.Vector3())
  const moved = translateView(state, pose, camera, 0, 0, .5, viewLimits('look', true, pose.focus))
  applyViewPose(camera, pose, moved, 'look')
  close(camera.position, pose.position.clone().addScaledVector(forward, .5))
  const position = camera.position.clone()
  applyViewPose(camera, pose, { ...moved, yaw: -1.2, pitch: .5 }, 'look')
  close(camera.position, position)
})

test('view restoration accepts older states and bounds both exploration and legacy controls', () => {
  const pose = sourceCameraPose(metadata)
  const legacy = viewLimits('orbit', false, pose.focus)
  const old = { yaw: .08, pitch: .02, panX: .01, panY: .02, zoom: 1.2 }
  assert.deepEqual(constrainView(old, legacy), { ...old, dolly: 0 })
  const state = { ...zero, yaw: 100, pitch: 100, panX: 100, panY: -100, dolly: 100 }
  const expanded = constrainView(state, viewLimits('orbit', true, pose.focus))
  assert.ok(expanded.yaw > legacy.yaw * 7)
  assert.ok(expanded.panX > legacy.pan * 10)
  assert.ok(expanded.dolly < pose.focus, 'forward range must stay short of the orbit target')
  assert.equal(constrainView(state, legacy).dolly, 0)
  assert.throws(() => constrainView({ ...zero, dolly: NaN }, legacy))
})

test('higher display resolution obeys GPU dimensions and a bounded pixel allocation', () => {
  assert.equal(drawingPixelRatio(512, 512, 1, 1, 16384), 1)
  assert.equal(drawingPixelRatio(512, 512, 1, 2, 16384), 2)
  assert.equal(drawingPixelRatio(512, 512, 3, 2, 16384), 4)
  const budgeted = drawingPixelRatio(3840, 2160, 2, 2, 16384)
  assert.ok(3840 * 2160 * budgeted ** 2 <= 12_000_000 + 1e-6)
  assert.equal(drawingPixelRatio(10000, 100, 1, 2, 8192), .8192)
  assert.throws(() => drawingPixelRatio(512, 512, 1, NaN, 8192))
})
