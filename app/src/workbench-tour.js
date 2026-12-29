import { createSceneVisit, distantState } from './agent-tour-visit.js'
import { readTourDepth } from './agent-tour-perception.js'
import { sourceCameraPose } from './camera.js'
import { selectOpeningPose, openingPose, validateOpeningProfile } from './agent-opening-pose.js'
import { captureTourFrame } from './agent-tour-motion.js'

export const visitSceneId = (jobId, versionId) => `${jobId}:${versionId}`
export const visitPath = (jobId, versionId, action) => `/jobs/${encodeURIComponent(jobId)}/versions/${encodeURIComponent(versionId)}/tour/${action}`

// Starts during reconstruction or asset loading. A missing/slow agent never
// holds up the rendered scene; the running visit owns late replies.
export function prepareWorkbenchVisit(base, jobId, versionId, request = fetch) {
  const abort = new AbortController(), sessionId = crypto.randomUUID()
  const promise = request(base + visitPath(jobId, versionId, 'prepare'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
    body: JSON.stringify({ scene_id: visitSceneId(jobId, versionId), session_id: sessionId }),
  }).then(async response => response.ok ? response.json() : null).catch(() => null)
  return { abort, sessionId, promise }
}

export function workbenchVisitPose(viewer, scene, {entryMode='distant',opening=null}={}) {
  viewer.setNavigation('look')
  // Every entry uses the default calibrated lens, including a manual replay
  // after a portal visit. Clearing custom framing preserves the current pose.
  viewer.setPortalFrame?.(null)
  const canvas = viewer.renderer.domElement
  const width = canvas.clientWidth || canvas.width, height = canvas.clientHeight || canvas.height
  const [sw, sh] = scene.camera.image_size
  const zoom = entryMode==='inside'?1:Math.min(2.2, 1.3 * Math.max(width / sw, height / sh) / Math.min(width / sw, height / sh))
  const anchor = { yaw: 0, pitch: 0, panX: 0, panY: 0, dolly: 0, zoom }
  const depth = readTourDepth(viewer, scene)
  if(opening && entryMode!=='inside')return {...selectOpeningPose(viewer,scene,anchor,opening.profile,depth,sourceCameraPose(scene.camera).focus),baseAnchor:anchor,depth,entryMode}
  return { anchor, depth, entryMode, far:entryMode==='inside'?{...anchor}:distantState(anchor, sourceCameraPose(scene.camera).focus, depth) }
}

export function createWorkbenchTour(viewer, scene, { base, jobId, versionId, signal, preparation = null, opening = null, reducedMotion = false, onUpdate = () => {}, request = fetch, createVisit = createSceneVisit, poseFor = workbenchVisitPose, capture = captureTourFrame } = {}) {
  let visit = null, prepared = null, disposed = false, source = preparation?.abort.signal.aborted ? null : preparation
  let openingRecord=null,openingRequest=null,verifying=null
  function acceptOpening(value){
    if(value?.status!=='ready'||value.scene_id!==scene.id||value.scene_binding?.scene_id!==scene.id||!value.provider_id)return
    validateOpeningProfile(value.profile)
    if(!visit?.active&&!prepared)openingRecord=value
  }
  try{acceptOpening(opening)}catch{}
  const aborted = () => stop('scene-changed')
  signal?.addEventListener('abort', aborted, { once: true })
  function ensureSource() { source ||= prepareWorkbenchVisit(base, jobId, versionId, request); return source }
  function stop(reason = 'manual') {
    visit?.stop(reason); source?.abort.abort(); source = null; prepared = null
    openingRequest?.abort();verifying?.abort()
    onUpdate({ active: false, reason })
  }
  return {
    get active() { return Boolean(visit?.active) },
    get trace() { return visit?.trace || [] },
    get opening() { return openingRecord },
    async loadOpening(){
      if(openingRecord||disposed||signal?.aborted)return openingRecord
      const abort=new AbortController();openingRequest=abort
      const timer=setTimeout(()=>abort.abort(),1500)
      try{
        const response=await request(base+visitPath(jobId,versionId,'opening'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:abort.signal})
        if(response.ok&&!abort.signal.aborted&&!disposed&&!signal?.aborted)acceptOpening(await response.json())
      }catch{}
      finally{clearTimeout(timer);if(openingRequest===abort)openingRequest=null}
      return openingRecord
    },
    prepare(options={}) {
      if (disposed || signal?.aborted) throw new DOMException('已取消', 'AbortError')
      ensureSource(); prepared ||= poseFor(viewer, scene, {...options,opening:openingRecord})
      return prepared
    },
    async verifyOpening(options={}){
      const pose=this.prepare(options)
      if(!openingRecord||!viewer.renderer||!pose.entryPath)return pose
      if(pose.validation?.raster&&Object.keys(pose.far).every(key=>Math.abs(viewer.getViewState()[key]-pose.far[key])<1e-8))return pose
      const abort=new AbortController();verifying?.abort();verifying=abort
      let candidate=pose
      try{
        for(let attempt=0;attempt<3;attempt++){
          if(disposed||signal?.aborted||abort.signal.aborted)throw new DOMException('已取消','AbortError')
          viewer.setViewState(candidate.far);const expected=viewer.getViewState()
          const shot=await capture(viewer,320,abort.signal)
          if(disposed||signal?.aborted||abort.signal.aborted||Object.keys(expected).some(key=>Math.abs(viewer.getViewState()[key]-expected[key])>1e-8))throw new DOMException('已接管','AbortError')
          candidate.validation={...candidate.validation,raster:shot.coverage,attempts:attempt+1}
          if(shot.coverage.background_fraction<.94&&shot.coverage.center_background_fraction<.97)break
          if(attempt===2)break
          const strength=Math.max(0,(candidate.validation.strength??1)-.5)
          candidate={...openingPose(pose.baseAnchor,openingRecord.profile,scene.camera,pose.depth,sourceCameraPose(scene.camera).focus,strength),baseAnchor:pose.baseAnchor,depth:pose.depth,entryMode:pose.entryMode}
        }
        prepared=candidate;return candidate
      }finally{if(verifying===abort)verifying=null}
    },
    start() {
      if (disposed || signal?.aborted) return
      visit?.dispose()
      const pose = prepared || poseFor(viewer, scene,{opening:openingRecord}), pending = ensureSource()
      prepared = null; source = null
      visit = createVisit(viewer, scene, {
        entryAnchor: pose.anchor, entryDepth: pose.depth, entryFar:pose.far,entryPath:pose.entryPath,opening:openingRecord?{provider_id:openingRecord.provider_id,scene_key:openingRecord.scene_key,profile:openingRecord.profile,validation:pose.validation}:null,entryMode:pose.entryMode, preparation: pending,
        decisionUrl: base + visitPath(jobId, versionId, 'decide'), request, gaitEnabled: !(typeof reducedMotion === 'function' ? reducedMotion() : reducedMotion),
        onFrame: frame => { if (!disposed) onUpdate({ ...frame, active: true }) },
        onFinish: result => { if (!disposed) onUpdate({ ...result, active: false, reason: result.cancelled ? 'manual' : result.reason || 'finished' }) },
      })
      visit.start()
      onUpdate({ active: true, phase:pose.entryMode==='inside'?'orienting':'distant' })
    },
    stop,
    dispose() { stop('disposed'); disposed = true; signal?.removeEventListener('abort', aborted) },
  }
}
