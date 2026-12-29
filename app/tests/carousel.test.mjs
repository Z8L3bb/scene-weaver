import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advanceCarousel, carouselPose, nearestTurn, wrapIndex } from '../src/carousel-motion.js'

test('gallery wrapping stays continuous for two doors and hides distant doors before relocating them', () => {
  assert.equal(wrapIndex(-1, 3), 2)
  assert.equal(nearestTurn(0, 2.8, 3), 3)
  for (const count of [2, 3, 5]) {
    const before = carouselPose(0, count / 2 - .00001, count, 1440, 570)
    const after = carouselPose(0, count / 2 + .00001, count, 1440, 570)
    if(count===2){
      assert.ok(Math.abs(before.screenX - after.screenX) < .1)
      assert.ok(Math.abs(before.screenY - after.screenY) < .1)
      assert.ok(Math.abs(before.yaw-after.yaw)<.001)
    } else {
      assert.ok(before.emphasis<.001 && after.emphasis<.001)
      assert.equal(before.visible,false);assert.equal(after.visible,false)
    }
    assert.ok(after.scale > 0 && after.scale < 1)
  }
  const front = carouselPose(0, 0, 3, 1440, 570)
  assert.equal(front.scale, 1)
  assert.equal(front.z, 0)
  assert.ok(carouselPose(1, 0, 3, 1440, 570).z > 0)
})

test('adjacent gallery doors keep collection order, clear the center and share a threshold', () => {
  for(const count of [3,5,20])for(const width of [390,1440]){
    const center=carouselPose(0,0,count,width,570)
    const left=carouselPose(count-1,0,count,width,570),right=carouselPose(1,0,count,width,570)
    assert.ok(left.screenX<-.25*width && right.screenX>.25*width)
    assert.ok(left.scale<1 && right.scale<1 && left.visible && right.visible)
    assert.ok(left.yaw>0 && right.yaw<0)
    const foot=Math.min(width*(width<650 ? .86 : .84),760,570*(width<650 ? .9 : .92))*.34*1.1
    for(const door of [center,left,right])assert.ok(Math.abs(door.screenY+foot*door.scale-foot)<1e-8)
  }
})

test('carousel settling is smooth under interrupted motion and independent of frame subdivision', () => {
  let a = { position: 0, velocity: 0 }, b = { ...a }
  for (let i = 0; i < 60; i++) a = advanceCarousel(a.position, a.velocity, 1, 1 / 60)
  for (let i = 0; i < 30; i++) b = advanceCarousel(b.position, b.velocity, 1, 1 / 30)
  assert.ok(Math.abs(a.position - b.position) < 1e-8)
  const reversed = advanceCarousel(a.position, a.velocity, -1, 1 / 60)
  assert.ok(Math.abs(reversed.position - a.position) < .03)
  for (let i = 0; i < 240; i++) a = advanceCarousel(a.position, a.velocity, 1, 1 / 60)
  assert.equal(a.position, 1)
  assert.equal(a.velocity, 0)
})
