import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { sampleRevealSplats } from '../src/scene-reveal.js'
import { frameGrid } from '../src/scene-frame.js'

const metadata = { image_size: [100, 100], intrinsic: [[100, 0, 50], [0, 100, 50], [0, 0, 1]] }
const splat = (x, y, z, opacity = 1) => ({ center: new THREE.Vector3(x, y, z), color: new THREE.Color(1, .5, .2), opacity })
const mesh = records => ({ matrixWorld: new THREE.Matrix4(), numSplats: records.length, extSplats: { getSplat: index => records[index] } })

test('forming particles cover the final viewport for wide and portrait frames without source-image bounds',()=>{
  for(const aspect of [.46,1,1.52,2.5]){
    const grid=frameGrid(aspect)
    assert.ok(grid.samples.length<=24000&&grid.samples.length>23000)
    const xs=grid.samples.map(p=>p.targetU*2-1),ys=grid.samples.map(p=>1-p.targetV*2)
    assert.ok(Math.min(...xs)<-.98&&Math.max(...xs)>.98)
    assert.ok(Math.min(...ys)<-.98&&Math.max(...ys)>.98)
    assert.ok(Math.abs(grid.columns/grid.rows-aspect)<.03)
    assert.ok(grid.samples.every(p=>p.targetU>0&&p.targetU<1&&p.targetV>0&&p.targetV<1))
  }
})

test('reveal chooses visible foreground instead of occluded, offscreen or transparent centers', () => {
  const records = [splat(0, 0, -5), splat(0, 0, -2), splat(0, 0, -1, .01), splat(0, 0, 1), splat(20, 0, -2)]
  const samples = sampleRevealSplats(mesh(records), metadata, new THREE.PerspectiveCamera(), 1)
  assert.equal(samples.length, 1)
  assert.deepEqual(samples[0].splat.center.toArray(), records[1].center.toArray())
  assert.deepEqual([samples[0].u, samples[0].v, samples[0].depth], [.5, .5, 2])
  assert.deepEqual(records[1].center.toArray(), [0, 0, -2])
})

test('reveal source projection honors camera and mesh transforms and the image y axis', () => {
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(3, 4, 5)
  const input = mesh([splat(.25, .25, -2)])
  input.matrixWorld.makeTranslation(3, 4, 5)
  const [sample] = sampleRevealSplats(input, metadata, camera)
  assert.deepEqual([sample.u, sample.v, sample.depth], [.625, .375, 2])
})

test('reveal rejects an empty visible preview without altering the full scene', () => {
  const input = mesh([splat(0, 0, 1)])
  assert.throws(() => sampleRevealSplats(input, metadata, new THREE.PerspectiveCamera()), /可见粒子/)
  assert.equal(input.numSplats, 1)
})

test('reveal retains distinct endpoints when the decoder reuses a shared scratch record', () => {
  const scratch = splat(0, 0, -2)
  const input = mesh([scratch, scratch])
  input.extSplats.getSplat = index => { scratch.center.set(index ? .5 : -.5, 0, -2); return scratch }
  const samples = sampleRevealSplats(input, metadata, new THREE.PerspectiveCamera())
  assert.deepEqual(samples.map(sample => sample.splat.center.x), [-.5, .5])
  assert.notEqual(samples[0].splat.center, samples[1].splat.center)
})

test('replay retains actual covariance attributes when Spark reuses its decoder record', () => {
  const scratch = splat(0, 0, -2)
  scratch.scales = new THREE.Vector3()
  scratch.quaternion = new THREE.Quaternion()
  const input = mesh([scratch, scratch])
  input.extSplats.getSplat = index => {
    scratch.center.set(index ? .5 : -.5, 0, -2)
    scratch.scales.set(index + 1, 2, 3)
    scratch.quaternion.setFromAxisAngle(new THREE.Vector3(0,0,1), index * .4)
    return scratch
  }
  const samples=sampleRevealSplats(input,metadata,new THREE.PerspectiveCamera())
  assert.deepEqual(samples.map(s=>s.splat.scales.x),[1,2])
  assert.notDeepEqual(samples[0].splat.quaternion.toArray(),samples[1].splat.quaternion.toArray())
  assert.notEqual(samples[0].splat.scales,scratch.scales)
})
