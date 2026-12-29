import test from 'node:test'
import assert from 'node:assert/strict'
import { displayedImage, selectResults, sourceRelation, draftChanged, reconstructionSource } from '../src/workbench-state.js'

const project = {
  current_image_version: 'new-image', current_scene_version: 'old-scene',
  versions: [
    { version_id: 'old-image', image_ready: true, prompt: 'old', negative_prompt: '' },
    { version_id: 'old-scene', scene_ready: true, source_image_version: 'old-image', source_association: 'version_bound' },
    { version_id: 'new-image', image_ready: true, prompt: 'new', negative_prompt: 'blurry' },
    { version_id: 'failed-scene', scene_ready: false, status: 'failed', source_image_version: 'new-image' },
  ],
}

test('comparison uses the selected scene source while the image tab uses the new image', () => {
  const selection = selectResults(project, { mode: 'source' })
  assert.equal(displayedImage(project, selection).version_id, 'old-image')
  assert.equal(displayedImage(project, { ...selection, mode: 'image' }).version_id, 'new-image')
  assert.match(sourceRelation(project, selection.sceneVersion), /之前的源图/)
})
test('missing and unfinished versions recover to usable results without promoting partial scenes', () => {
  const selection = selectResults(project, { imageVersion: 'deleted', sceneVersion: 'failed-scene', mode: 'scene' })
  assert.equal(selection.imageVersion, 'new-image')
  assert.equal(selection.sceneVersion, 'old-scene')
  assert.equal(selectResults({ ...project, current_scene_version: null }, { mode: 'scene' }).mode, 'image')
})
test('source mode falls back if an old scene has no recorded source image', () => {
  const legacy = { ...project, versions: [{ version_id: 'old-scene', scene_ready: true, source_image_version: null }], current_image_version: null }
  assert.equal(selectResults(legacy, { mode: 'source' }).mode, 'scene')
})
test('draft edits are separate from generated image parameters', () => {
  assert.equal(draftChanged(project, 'new', 'blurry'), false)
  assert.equal(draftChanged(project, 'warmer lighting', 'blurry'), true)
  assert.equal(draftChanged(project, 'new', 'text'), true)
  assert.equal(project.versions[2].prompt, 'new')
})
test('Chinese draft changes are compared to the Chinese source of the image', () => {
  const saved = { ...project, versions: [...project.versions.slice(0, 2), { ...project.versions[2], description_zh: '湖畔木屋', negative_zh: '不要人物' }] }
  assert.equal(draftChanged(saved, '湖畔木屋', '不要人物', 'zh'), false)
  assert.equal(draftChanged(saved, '森林木屋', '不要人物', 'zh'), true)
  assert.equal(draftChanged(saved, '湖畔木屋', '不要文字', 'zh'), true)
  assert.equal(draftChanged(project, '湖畔木屋', '', 'zh'), true)
})

test('waiting animation binds the task source and never assumes the currently selected image', () => {
  const saved = { ...project, versions: project.versions.map(v => ({ ...v, image_url: v.image_ready ? `/${v.version_id}.png` : null })) }
  assert.equal(reconstructionSource(saved, { operation: 'reconstruct', status: 'queued', source_image_version: 'old-image' }).version_id, 'old-image')
  assert.equal(reconstructionSource(saved, { operation: 'scene_pipeline', status: 'running', version_id: 'failed-scene' }).version_id, 'new-image')
  assert.equal(reconstructionSource(saved, { operation: 'image', status: 'running', source_image_version: 'old-image' }), null)
  assert.equal(reconstructionSource(saved, { operation: 'scene_pipeline', status: 'failed', version_id: 'failed-scene' }), null)
  assert.equal(reconstructionSource(saved, { operation: 'scene_pipeline', status: 'cancelled', version_id: 'failed-scene' }), null)
  assert.equal(reconstructionSource(saved, { operation: 'scene_pipeline', status: 'queued', version_id: 'missing' }), null)
  assert.equal(reconstructionSource(saved, { operation: 'scene', status: 'succeeded', source_image_version: 'old-image' }), null)
})

test('pending image generation has its own presentation and never borrows an old scene', async () => {
  const { waitingPresentation } = await import('../src/workbench-state.js')
  const project={versions:[{version_id:'old',kind:'scene',scene_ready:true,image_ready:true,image_url:'/old.png'}]}
  assert.deepEqual(waitingPresentation(project,{operation:'image',status:'running',version_id:'new'}),{kind:'image',source:null})
  assert.equal(waitingPresentation(project,{operation:'image',status:'succeeded',version_id:'new'}),null)
  assert.equal(waitingPresentation(project,{operation:'scene_pipeline',status:'running',version_id:'new',source_image_version:'missing'}),null)
})


test('workbench generation handoff starts at the prepared exterior pose without retreating twice',async()=>{
  const {createWorkbenchTour,visitSceneId,visitPath}=await import('../src/workbench-tour.js')
  const {createSceneVisit,distantState}=await import('../src/agent-tour-visit.js')
  const camera={extrinsic:[[1,0,0,0],[0,1,0,0],[0,0,1,0]],disparity:[.1,.5],image_size:[512,512],intrinsic:[[500,0,256],[0,500,256],[0,0,1]]}
  const scene={id:visitSceneId('project','version'),camera}
  const anchor={yaw:0,pitch:0,panX:0,panY:0,dolly:0,zoom:1.7}
  const depth={columns:8,rows:6,depth_ratio_grid:Array(48).fill(1.5),sample_count:48,near_ratio:1,median_ratio:1.5,far_ratio:2}
  const far=distantState(anchor,2,depth)
  let state={...anchor},reads=0
  const viewer={setNavigation(){},setPreview(){},getViewState:()=>({...state}),setViewState:value=>{state={...value}}}
  const source={abort:new AbortController(),sessionId:'prepared-session',promise:Promise.resolve(null)}
  const controller=createWorkbenchTour(viewer,scene,{base:'http://local',jobId:'project',versionId:'version',preparation:source,
    poseFor:()=>{reads++;return{anchor,far,depth}},
    createVisit:(v,s,options)=>createSceneVisit(v,s,{...options,now:()=>0,schedule:()=>1,cancel(){},capture:async()=>({state:viewer.getViewState(),frame:'unit-only',coverage:{}})}),
  })
  const pose=controller.prepare();viewer.setViewState(pose.far)
  controller.start()
  assert.equal(reads,1,'reuse the exact framing used to form the 3D scene')
  assert.deepEqual(controller.trace[0].anchor,anchor)
  assert.deepEqual(controller.trace[0].state,far)
  assert.equal(controller.active,true)
  assert.equal(visitPath('project','version','decide'),'/jobs/project/versions/version/tour/decide')
  controller.stop('manual');const held=viewer.getViewState()
  await new Promise(setImmediate)
  assert.equal(controller.active,false);assert.equal(source.abort.signal.aborted,true)
  assert.deepEqual(viewer.getViewState(),held)
})

test('a version change cancels pending workbench preparation and prevents late startup',async()=>{
  const {createWorkbenchTour}=await import('../src/workbench-tour.js')
  let signal,created=0
  const lifetime=new AbortController()
  const controller=createWorkbenchTour({}, {id:'job:version'}, {base:'',jobId:'job',versionId:'version',signal:lifetime.signal,
    request:async(url,options)=>{signal=options.signal;return new Promise(()=>{})},
    poseFor:()=>({anchor:{},far:{},depth:{}}),createVisit:()=>{created++;return{}},
  })
  controller.prepare();lifetime.abort();controller.start()
  assert.equal(signal.aborted,true);assert.equal(created,0);assert.equal(controller.active,false)
})


test('workbench portal preparation reuses its distant pose when automatic browsing starts',async()=>{
  const {createWorkbenchTour}=await import('../src/workbench-tour.js')
  const anchor={yaw:0,pitch:0,panX:0,panY:0,dolly:0,zoom:1.8}
  const far={...anchor,panX:-.3,dolly:-4,yaw:-.05}
  let state={...anchor},createdOptions,preparedOptions
  const source={abort:new AbortController(),sessionId:'portal-session',promise:Promise.resolve(null)}
  const viewer={getViewState:()=>({...state}),setViewState:value=>{state={...value}}}
  const controller=createWorkbenchTour(viewer,{id:'portal:scene'},{base:'',jobId:'portal',versionId:'scene',preparation:source,
    poseFor:(viewer,scene,options)=>{preparedOptions=options;return{anchor,far,depth:{},entryMode:options.entryMode}},
    createVisit:(viewer,scene,options)=>{createdOptions=options;return{active:true,start(){assert.deepEqual(viewer.getViewState(),far)},stop(){},dispose(){}}},
  })
  const pose=controller.prepare({entryMode:'distant'});viewer.setViewState(pose.far)
  controller.prepare();controller.start()
  assert.equal(preparedOptions.entryMode,'distant')
  assert.equal(createdOptions.entryMode,'distant')
  assert.deepEqual(createdOptions.entryAnchor,anchor)
  assert.equal(createdOptions.preparation,source)
  controller.dispose();await new Promise(setImmediate)
})
