import assert from 'node:assert/strict'
import { coverProjects, nextCover, COVER_INTERVAL, COVER_FADE } from '../src/home-cover-data.js'
const origin='http://localhost:8000'
const project=(id,extra={})=>({job_id:id,name:id,favorite:true,scene_ready:true,scene_stale:false,thumbnail_url:`/jobs/${id}/versions/v1/assets/thumbnail.jpg`,current_scene_version:'s1',...extra})
const rows=coverProjects([project('a'),project('b',{favorite:false}),project('c',{scene_ready:false}),project('d',{scene_stale:true}),project('e',{thumbnail_url:'https://external.test/image.png'}),project('f',{thumbnail_url:'/jobs/a/versions/v1/assets/image.png'})],origin)
assert.equal(rows.length,1);assert.equal(rows[0].url,'/jobs/a/versions/v1/assets/image.png')
assert.deepEqual(coverProjects(null,origin),[])
assert.equal(coverProjects([project('published',{favorite:false,published:true})],origin).length,1)
assert.equal(coverProjects([project('personal',{favorite:true,published:false})],origin).length,0)
const items=coverProjects([project('a'),project('b'),project('c')],origin)
assert.equal(nextCover(items,items[0].key).id,'b')
assert.equal(nextCover(items,items[2].key).id,'a')
assert.equal(nextCover(items,'removed').id,'a')
assert.equal(nextCover(items,items[0].key,new Set([items[1].key])).id,'c')
assert.equal(nextCover(items,items[0].key,new Set(items.map(p=>p.key))),null)
assert.equal(nextCover([],null),null)
assert.equal(COVER_INTERVAL,5000);assert.ok(COVER_FADE<COVER_INTERVAL)
console.log('Home cover selection checks passed')
