import test from 'node:test'
import assert from 'node:assert/strict'
import {scenePalette} from '../src/scene-palette.js'
const channels=hex=>hex.slice(1).match(/../g).map(v=>parseInt(v,16))
test('scene backgrounds retain warm, green and blue source character at restrained brightness',()=>{
  for(const [rgb,dominant] of [[[220,80,35],0],[[30,145,60],1],[[30,100,220],2]]){
    const palette=scenePalette([...rgb,255])
    const canvas=channels(palette.canvas),surface=channels(palette.surface)
    assert.equal(canvas.indexOf(Math.max(...canvas)),dominant)
    assert.ok(Math.max(...canvas)-Math.min(...canvas)<80)
    assert.ok(surface.every((v,i)=>v>canvas[i]))
  }
})
test('empty, transparent and clipped pixels cannot select a misleading color',()=>{
  assert.equal(scenePalette([]),null)
  assert.equal(scenePalette([255,0,0,0,255,255,255,255,0,0,0,255]),null)
  assert.equal(new Set(channels(scenePalette([128,128,128,255]).canvas)).size,1)
})
test('dominant scene color wins over a small contrasting accent',()=>{
  const pixels=[...Array.from({length:40},()=>[35,140,70,255]).flat(),240,40,40,255]
  const rgb=channels(scenePalette(pixels).canvas)
  assert.ok(rgb[1]>rgb[0] && rgb[1]>rgb[2])
})

test('edge extension preserves top/bottom colors and ignores the center subject',async()=>{
  const {edgeBackgroundPixels}=await import('../src/scene-palette.js')
  const make=center=>Uint8ClampedArray.from(Array.from({length:48*48},(_,i)=>{
    const y=Math.floor(i/48),x=i%48
    return y<8?[180,65,45,255]:y>39?[35,80,180,255]:x<8||x>39?[70,110,80,255]:[...center,255]
  }).flat())
  const a=edgeBackgroundPixels(make([250,0,250]),48,48)
  const b=edgeBackgroundPixels(make([0,250,0]),48,48)
  assert.deepEqual(a,b)
  const top=24*4,bottom=(47*48+24)*4
  assert.ok(a[top]>a[top+2])
  assert.ok(a[bottom+2]>a[bottom])
  assert.ok(a.every((v,i)=>i%4!==3||v===255))
})
