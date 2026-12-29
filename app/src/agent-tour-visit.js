import { sourceCameraPose } from './camera.js'
import { captureTourFrame, trackingStep } from './agent-tour-motion.js'
import { inspectTourScene, resolveTourFocus, readTourDepth } from './agent-tour-perception.js'
import { openingLook } from './agent-opening-pose.js'

export const VISIT_DURATION_MS = 120000
export const MAX_LIVE_FRAMES = 12
export const DISTANT_END_MS = 1000
export const WALK_IN_END_MS = 10800
export const EXPLORATION_START_MS = 11800
const DECISION_CUTOFF_MS = VISIT_DURATION_MS - 3000
const OBSERVATION_CUTOFF_MS = VISIT_DURATION_MS - 10000
const SETTLE_START_MS = VISIT_DURATION_MS - 800
const fields=['yaw','pitch','panX','panY','dolly','zoom']
const clamp=(value,lo,hi)=>Math.max(lo,Math.min(hi,value))
const ease=value=>{const x=clamp(value,0,1);return x*x*x*(x*(x*6-15)+10)}

export function validateVisitDecision(value) {
  if(['continue','stop'].includes(value?.directive)){if(typeof value.reason!=='string'||!value.reason.trim()||value.reason.length>100)throw new Error('观察目的无效');return value}
  if(Array.isArray(value?.steps)) {
    if(value.steps.length<1||value.steps.length>3||typeof value.reason!=='string'||!value.reason.trim()||value.reason.length>100)throw new Error('观察路线无效')
    for(const step of value.steps) {
      const f=step?.focus,b=step?.body,g=step?.gaze
      if(!['look','walk','pause','detail'].includes(step?.mode)||!f||typeof f.label!=='string'||!f.label.trim()||f.label.length>60||!Number.isFinite(f.u)||!Number.isFinite(f.v)||f.u<0||f.u>1||f.v<0||f.v>1)throw new Error('观察方向无效')
      if(!b||!g||!Number.isFinite(b.forward_ratio)||b.forward_ratio<-.04||b.forward_ratio>.08||!Number.isFinite(b.right_ratio)||Math.abs(b.right_ratio)>.055||!Number.isFinite(g.yaw_deg)||Math.abs(g.yaw_deg)>10||!Number.isFinite(g.pitch_deg)||Math.abs(g.pitch_deg)>10||!Number.isFinite(step.zoom_ratio)||step.zoom_ratio<1||step.zoom_ratio>1.15||!Number.isFinite(step.duration_ms)||step.duration_ms<2000||step.duration_ms>10000)throw new Error('身体与目光动作无效')
      if(step.zoom_ratio!==1&&(step.mode!=='detail'||b.forward_ratio!==0||b.right_ratio!==0))throw new Error('仅站定观察细节可以拉近镜头')
    }
    return value
  }
  const f=value?.focus
  if(!['observe','approach','detail'].includes(value?.mode)||!f||typeof f.label!=='string'||!f.label.trim()||f.label.length>60||!Number.isFinite(f.u)||!Number.isFinite(f.v)||f.u<0||f.u>1||f.v<0||f.v>1)throw new Error('实时关注点无效')
  if(!Number.isFinite(value.forward_ratio)||value.forward_ratio<0||value.forward_ratio>.08||!Number.isFinite(value.zoom_ratio)||value.zoom_ratio<1||value.zoom_ratio>1.3||typeof value.reason!=='string'||!value.reason.trim()||value.reason.length>100)throw new Error('实时观察动作无效')
  if((value.mode==='observe'&&(value.forward_ratio!==0||value.zoom_ratio!==1))||(value.mode==='approach'&&value.zoom_ratio!==1))throw new Error('观察动作与模式不一致')
  return value
}

// One calibrated lens throughout entry. The exterior distance is estimated
// from this image's reconstructed depth, so far framing needs no zoom pull.
export function distantState(anchor,focus,depth=null) {
  const distance=(depth?.median_ratio||1.8)*focus
  const back=clamp((anchor.zoom/.82-1)*distance,.6*focus,4.8*focus)
  const dolly=anchor.dolly-back,panX=anchor.panX-.16*focus
  return {...anchor,yaw:Math.atan2(panX-anchor.panX,focus+back),pitch:0,panX,dolly}
}

export function walkInState(elapsed,far,anchor,path=null) {
  if(path){
    if(elapsed<=DISTANT_END_MS)return {...far}
    if(elapsed>=WALK_IN_END_MS)return {...anchor}
    const t=ease((elapsed-DISTANT_END_MS)/(WALK_IN_END_MS-DISTANT_END_MS)),q=1-t,back=anchor.dolly-far.dolly
    const distance=(path.depth?.median_ratio||1.8)*path.focus
    const remaining=back*q/(1+back/distance*t),progress=1-remaining/back,r=1-progress,dx=anchor.panX-far.panX
    const state={...anchor,panX:r**3*far.panX+3*r*r*progress*(far.panX+dx*.3125)+3*r*progress*progress*(far.panX+dx*.65625)+progress**3*anchor.panX,panY:far.panY*r,dolly:anchor.dolly-remaining}
    const point={u:path.startLook.u*r+path.arrivalLook.u*progress,v:path.startLook.v*r+path.arrivalLook.v*progress}
    const looking=openingLook(state,point,path.metadata,path.depth,path.focus)
    // Blend toward the validated arrival gaze without a last-frame snap.
    const blend=ease((progress-.65)/.35)
    return {...looking,yaw:looking.yaw+(anchor.yaw-looking.yaw)*blend,pitch:looking.pitch+(anchor.pitch-looking.pitch)*blend}
  }
  const t=ease((elapsed-DISTANT_END_MS)/(WALK_IN_END_MS-DISTANT_END_MS)),q=1-t
  const focus=(anchor.panX-far.panX)/.16,back=anchor.dolly-far.dolly
  // Distribute apparent approach evenly instead of rushing the final metres.
  // Actual near/far layers still move differently through this physical path.
  const depth=back/Math.max(.01,anchor.zoom/.82-1)
  const remaining=back*q/(1+back/depth*t)
  const progress=1-remaining/back,r=1-progress
  const panX=r*r*r*far.panX+3*r*r*progress*(anchor.panX-.11*focus)+3*r*progress*progress*(anchor.panX-.055*focus)+progress**3*anchor.panX
  const dolly=anchor.dolly-remaining
  return {...anchor,panX,dolly,yaw:Math.atan2(panX-anchor.panX,focus+remaining),pitch:0}
}

// The actuator adds a tiny, distance-driven gait to the independently planned
// body/gaze pose. Stationary views never develop time-based random drift.
export function gaitView(base,previous,gait,focus,seconds,gain=1) {
  const distance=Math.hypot(base.panX-previous.panX,base.dolly-previous.dolly)
  if(!(seconds>0))return {...base}
  // Preserve the original body/head sway; only slow its distance-driven
  // rhythm to 60%, so the walking sensation stays visible and unhurried.
  gait.phase+=distance/focus*(2*Math.PI/.3)*.6
  const desired=clamp(distance/(seconds*focus*.16),0,1)
  gait.amplitude+=(desired-gait.amplitude)*(1-Math.exp(-seconds/.18))
  if(gait.amplitude<1e-5)gait.amplitude=0
  const amount=gait.amplitude*gain,phase=gait.phase
  return {...base,panX:base.panX+Math.sin(phase/2)*.0012*focus*amount,
    panY:base.panY+Math.sin(phase)*.0018*focus*amount,
    yaw:base.yaw+Math.sin(phase/2)*(.06*Math.PI/180)*amount,
    pitch:base.pitch-Math.cos(phase)*(.07*Math.PI/180)*amount}
}

export function visitTarget(anchor,decision,metadata,depth,focus,viewport=metadata.image_size,framingScale=1) {
  if(!decision.body)validateVisitDecision(decision)
  const depthRatio=resolveTourFocus(depth,decision.focus)
  const distance=(depthRatio||depth?.median_ratio||1)*focus
  const [width,height]=metadata.image_size,K=metadata.intrinsic
  const x=(decision.focus.u*width-K[0][2])/K[0][0]*distance
  const y=(decision.focus.v*height-K[1][2])/K[1][1]*distance
  const requested=decision.body?.forward_ratio??decision.forward_ratio
  const forward=depthRatio==null?0:clamp(requested,-.04,Math.min(.08,Math.max(0,(depth?.near_ratio||0)*.08)))*focus
  const right=depthRatio==null?0:decision.body?clamp(decision.body.right_ratio,-.055,.055)*focus:clamp(forward*x/distance,-.02*focus,.02*focus)
  const dz=Math.max(.01*focus,distance-forward-anchor.dolly)
  const zoom=clamp(anchor.zoom*decision.zoom_ratio,.8,2.5)
  const fit=Math.min(viewport[0]/width,viewport[1]/height)*zoom*framingScale
  const halfX=Math.atan(viewport[0]/(2*K[0][0]*fit)),halfY=Math.atan(viewport[1]/(2*K[1][1]*fit))
  const left=Math.max(0,Math.atan(K[0][2]/K[0][0])-halfX),rightEdge=Math.max(0,Math.atan((width-K[0][2])/K[0][0])-halfX)
  const up=Math.max(0,Math.atan(K[1][2]/K[1][1])-halfY),down=Math.max(0,Math.atan((height-K[1][2])/K[1][1])-halfY)
  return {...anchor,panX:anchor.panX+right,dolly:anchor.dolly+forward,
    yaw:clamp(-Math.atan2(x-anchor.panX-right,dz)+(decision.gaze?.yaw_deg||0)*Math.PI/180,-Math.min(Math.PI/15,rightEdge),Math.min(Math.PI/15,left)),
    pitch:clamp(Math.atan2(-y-anchor.panY,Math.hypot(x-anchor.panX-right,dz))+(decision.gaze?.pitch_deg||0)*Math.PI/180,-Math.min(Math.PI/12,down),Math.min(Math.PI/12,up)),zoom}
}

// Reaffirming an unchanged plan must not rewind its running observation.
function routeKey(decision) {
  return decision?.steps?JSON.stringify(decision.steps.map(step=>[step.mode,step.focus.u,step.focus.v,step.body.forward_ratio,step.body.right_ratio,step.gaze.yaw_deg,step.gaze.pitch_deg,step.zoom_ratio])):null
}

export function unseenVisitSteps(steps,completed) {
  const seen=[...completed]
  return steps.filter(step=>{
    const f=step.focus
    // Coordinates remain stable even when the model renames the same object.
    if(seen.some(old=>Math.hypot(old.u-f.u,old.v-f.v)<.055))return false
    seen.push(f);return true
  })
}

const LOCAL_VIEWS=[
  [3,2,'画面中央'],
  [1,2,'左侧近处'],
  [6,2,'右侧近处'],
  [3,1,'画面中上方'],
  [3,4,'画面近处下方'],
  [1,1,'左上方'],
  [6,1,'右上方'],
]

// A provider outage must not turn the browse button into a dead end. These
// targets are chosen from the real depth grid and only change the gaze; they
// never invent walkable ground or move through unobserved geometry.
export function localVisitDecision(depth,round=0){
  const columns=Number.isInteger(depth?.columns)?depth.columns:8
  const rows=Number.isInteger(depth?.rows)?depth.rows:6
  const grid=Array.isArray(depth?.depth_ratio_grid)?depth.depth_ratio_grid:[]
  const median=Number(depth?.median_ratio)
  const usable=[]
  for(const [column,row,label] of LOCAL_VIEWS){
    const value=grid[row*columns+column]
    if(Number.isFinite(value)&&value>0&&(!Number.isFinite(median)||value<=Math.max(median*4,1e-6))){
      usable.push({label,u:(column+.5)/columns,v:(row+.5)/rows})
    }
  }
  const fallback=[
    {label:'画面中央',u:.5,v:.55},
    {label:'左侧近处',u:.28,v:.58},
    {label:'右侧近处',u:.72,v:.58},
  ]
  for(const target of fallback){
    if(usable.length>=3)break
    if(!usable.some(item=>Math.abs(item.u-target.u)<.01&&Math.abs(item.v-target.v)<.01))usable.push(target)
  }
  const start=Number.isInteger(round)?Math.max(0,round):0
  const steps=[]
  for(let index=0;index<3;index++){
    const focus=usable[(start+index)%usable.length]
    steps.push({
      mode:'look',
      focus:{...focus},
      body:{forward_ratio:0,right_ratio:0},
      gaze:{yaw_deg:0,pitch_deg:0},
      zoom_ratio:1,
      duration_ms:4000,
    })
  }
  return {local:true,provider_id:'local-fallback',reason:'本地导览：观察当前可见层次',steps}
}

export function createSceneVisit(viewer,scene,{preparation=null,entryAnchor=null,entryDepth=null,entryFar=null,entryPath=null,opening=null,entryMode='distant',decisionUrl='/tour-api/visit-decide',gaitEnabled=true,onFrame=()=>{},onFinish=()=>{},onDecision=()=>{},capture=captureTourFrame,inspect=(viewer,scene,signal)=>inspectTourScene(viewer,scene,signal,{probe:false}),request=(url,options)=>fetch(url,options),schedule=requestAnimationFrame,cancel=cancelAnimationFrame,now=()=>performance.now()}={}) {
  const pose=sourceCameraPose(scene.camera),trace=[]
  let run=null
  const active=current=>run===current&&!current.abort.signal.aborted
  const matches=current=>fields.every(key=>Math.abs(viewer.getViewState()[key]-current.expected[key])<1e-8)
  function stop(reason='stopped') {
    const current=run;if(!current)return
    run=null;cancel(current.handle);current.abort.abort()
    trace.push({type:'stopped',reason,elapsed_ms:now()-current.started,state:viewer.getViewState()})
  }
  function applyStep(current,time) {
    const step=current.route[current.stepIndex]
    const canvas=viewer.renderer?.domElement
    const previous=current.target||current.expected
    const projection=viewer.getProjectionFrame?.()
    const viewport=projection?[projection.width,projection.height]:canvas?[canvas.width,canvas.height]:scene.camera.image_size
    const framingScale=projection?projection.fit/(Math.min(viewport[0]/scene.camera.image_size[0],viewport[1]/scene.camera.image_size[1])*viewer.getViewState().zoom):1
    current.target=visitTarget(current.anchor,step,scene.camera,current.depth,pose.focus,viewport,framingScale)
    if(step.hold_body){
      current.target.panX=current.base.panX;current.target.dolly=current.base.dolly
      current.velocity.panX=0;current.velocity.dolly=0
    }
    const walking=Math.hypot(current.target.panX-current.base.panX,current.target.dolly-current.base.dolly)>.001*pose.focus
    if(step.mode!=='detail'||walking)current.target.zoom=current.base.zoom
    if(step.mode==='pause'){current.target.panX=previous.panX;current.target.dolly=previous.dolly}
    current.omega=1.6
    current.stepStart=time
    current.stepEnd=time+current.stepDurations[current.stepIndex]
    trace.push({type:'agent-step',elapsed_ms:time,index:current.stepIndex,mode:step.mode,focus:step.focus,body:step.body,gaze:step.gaze,target:{...current.target}})
  }
  function applyDecision(current,decision,time,force=false) {
    if(!active(current)||time>=DECISION_CUTOFF_MS)return
    current.route=force?(decision.steps||[decision]):unseenVisitSteps(decision.steps||[decision],current.completed);current.stepIndex=0
    if(!current.route.length){current.route=null;return}
    const budget=Math.max(1000,SETTLE_START_MS-time),total=current.route.reduce((sum,step)=>sum+(step.duration_ms||budget),0)
    // Preserve normal observation/step durations throughout the long visit.
    // Further movement comes from new model decisions, not stretched actions.
    const scale=Math.min(1,budget/total)
    current.stepDurations=current.route.map(step=>(step.duration_ms||budget)*scale)
    current.applied=decision
    current.localActive=Boolean(decision.local)
    applyStep(current,time)
    trace.push({type:'agent-applied',elapsed_ms:time,mode:current.route[0].mode,focus:current.route[0].focus,steps:current.route,target:{...current.target},start:viewer.getViewState(),provider_id:decision.provider_id,cached:Boolean(decision.cached),local:Boolean(decision.local),input_kind:decision.input_kind})
  }
  function applyLocalRoute(current,time) {
    if(!active(current)||time>=DECISION_CUTOFF_MS)return false
    const decision=localVisitDecision(current.depth,current.localRound||0)
    current.localRound=(current.localRound||0)+1
    current.decision=decision
    current.latestDecisionFrame=current.latestDecisionFrame||0
    applyDecision(current,decision,time,true)
    trace.push({type:'local-fallback',elapsed_ms:time,round:current.localRound})
    onDecision(decision)
    return true
  }
  function receive(current,result,id) {
    if(!active(current)||!matches(current))return
    if(result.scene_id!==scene.id||result.session_id!==current.sessionId||result.frame_id!==id)throw new Error('这帧观察已过期')
    validateVisitDecision(result)
    current.agentUnavailable=false
    const received=now()-current.started
    trace.push({type:'agent-decision',elapsed_ms:received,...result})
    if(received>=DECISION_CUTOFF_MS||id<(current.latestDecisionFrame||0))return
    if(result.directive==='stop'){
      stop('agent-stop');onDecision(result)
      onFinish({cancelled:false,reason:'agent-stop',elapsed_ms:received});return
    }
    if(result.directive==='continue'||(routeKey(result)&&routeKey(result)===routeKey(current.decision))){
      if(!current.decision)return
      current.latestDecisionFrame=id;onDecision(result)
      trace.push({type:'agent-continued',elapsed_ms:received,provider_id:result.provider_id,index:current.stepIndex});return
    }
    current.latestDecisionFrame=id
    current.decision=result;onDecision(result)
    if(received>=current.explorationStart)applyDecision(current,result,received)
  }
  async function observe(current,phase,localOnly=false) {
    if(current.agentUnavailable)return
    if(!active(current)||now()-current.started>OBSERVATION_CUTOFF_MS||current.frames>=MAX_LIVE_FRAMES||current.pendingRequests>=2)return
    current.pendingRequests++
    try {
      const experience=current.experience||await inspect(viewer,scene,current.abort.signal)
      if(!active(current))return
      current.experience=experience;current.depth=experience.depth
      const shot=await capture(viewer,320,current.abort.signal)
      if(!active(current)||!matches(current))return
      const id=localOnly?0:++current.frames,elapsed=now()-current.started
      if(elapsed>OBSERVATION_CUTOFF_MS)return
      trace.push({type:'frame',phase,frame_id:id,elapsed_ms:elapsed,state:shot.state,coverage:shot.coverage,uploaded:!localOnly})
      if(localOnly)return
      const stepProgress=current.route?clamp((elapsed-current.stepStart)/(current.stepEnd-current.stepStart),0,1):null
      const response=await request(decisionUrl,{method:'POST',headers:{'Content-Type':'application/json'},signal:current.abort.signal,body:JSON.stringify({scene_id:scene.id,session_id:current.sessionId,frame_id:id,phase,elapsed_ms:elapsed,frame:shot.frame,state:shot.state,entry_anchor:current.anchor,entry_mode:current.inside?'inside':'distant',exploration_start_ms:current.explorationStart,depth:experience.depth,previous_decision:current.decision||null,current_step:current.stepIndex??null,current_step_progress:stepProgress,completed_observations:current.completed})})
      if(!active(current)||!matches(current))return
      if(!response.ok){
        current.agentUnavailable=true
        trace.push({type:'agent-unavailable',elapsed_ms:now()-current.started,status:response.status})
        if(current.exploring&&!current.route)applyLocalRoute(current,now()-current.started)
        return
      }
      const result=await response.json()
      if(!active(current)||!matches(current))return
      receive(current,result,id)
    }catch(error){
      if(active(current)){
        current.agentUnavailable=true
        trace.push({type:'agent-unavailable',elapsed_ms:now()-current.started,error:error.message})
        if(current.exploring&&!current.route)applyLocalRoute(current,now()-current.started)
      }
    }finally{current.pendingRequests--}
  }
  function frame(current,time) {
    if(!active(current))return
    if(!matches(current)){stop('manual-change');onFinish({cancelled:true});return}
    const elapsed=Math.max(0,time-current.started)
    let state
    if(elapsed<current.walkEnd)state=walkInState(elapsed,current.far,current.anchor,entryPath)
    else{
      if(!current.entered){
        current.entered=true;current.expected={...current.anchor};viewer.setViewState(current.anchor)
        trace.push({type:'entered',elapsed_ms:elapsed,state:viewer.getViewState()})

      }
      if(elapsed>=current.explorationStart&&!current.exploring){
        current.exploring=true;trace.push({type:'oriented',elapsed_ms:elapsed,state:viewer.getViewState()})
        if(current.decision)applyDecision(current,current.decision,elapsed)
        else if(current.agentUnavailable)applyLocalRoute(current,elapsed)
      }
      if(current.route&&elapsed>=current.stepEnd){
        if(current.completedStep!==current.stepStart){
          const step=current.route[current.stepIndex]
          current.completed.push({mode:step.mode,...step.focus});current.completed=current.completed.slice(-36)
          current.completedStep=current.stepStart
        }
        if(current.stepIndex<current.route.length-1){current.stepIndex++;applyStep(current,elapsed)}
        else {
          if(current.agentUnavailable)applyLocalRoute(current,elapsed)
        }
      }
      if(current.target){
        const seconds=Math.min(.1,Math.max(0,(time-current.lastTime)/1000))
        state={...current.base}
        for(const key of fields){
          const next=trackingStep(state[key],current.velocity[key],current.target[key],(key==='yaw'||key==='pitch')?2.5:current.omega,seconds)
          state[key]=next.position;current.velocity[key]=next.velocity
        }
      }else state={...current.anchor}
    }
    const seconds=Math.min(.1,Math.max(0,(time-current.lastTime)/1000))
    const entryGain=elapsed<current.walkEnd?ease((current.walkEnd-elapsed)/650):elapsed<current.explorationStart?0:1
    const gain=entryGain*ease((VISIT_DURATION_MS-elapsed)/800)
    const rendered=gaitView(state,current.base,current.gait,pose.focus,seconds,gaitEnabled?gain:0)
    current.base=state
    viewer.setViewState(rendered);current.expected=viewer.getViewState();current.lastTime=time
    if(current.feedbackIndex<current.feedbackTimes.length&&elapsed>=current.feedbackTimes[current.feedbackIndex]&&current.pendingRequests<2){
      current.feedbackIndex++;void observe(current,elapsed<current.walkEnd?'entering':'inside')
    }
    const phase=!current.inside&&elapsed<DISTANT_END_MS?'distant':elapsed<current.walkEnd?'entering':elapsed<current.explorationStart?'orienting':elapsed<SETTLE_START_MS?'exploring':'settled'
    onFrame({elapsed_ms:elapsed,phase,state:current.expected,progress:Math.min(1,elapsed/VISIT_DURATION_MS),local:Boolean(current.localActive),atmosphere:current.inside?0:1-ease((elapsed-DISTANT_END_MS)/(EXPLORATION_START_MS-DISTANT_END_MS))})
    if(elapsed>=VISIT_DURATION_MS){
      run=null;current.abort.abort()
      trace.push({type:'finished',elapsed_ms:elapsed,state:current.expected,agent_applied:Boolean(current.applied),session_id:current.sessionId})
      onFinish({cancelled:false,elapsed_ms:elapsed});return
    }
    current.handle=schedule(next=>frame(current,next))
  }
  return {
    trace,
    get active(){return Boolean(run)},
    start(){
      stop('restarted');viewer.setPreview(false);viewer.setNavigation('look')
      const anchor=entryAnchor?{...entryAnchor}:viewer.getViewState()
      const depth=entryDepth||(viewer.mesh&&viewer.camera?readTourDepth(viewer,scene):null)
      const inside=entryMode==='inside',far=inside?{...anchor}:entryFar?{...entryFar}:distantState(anchor,pose.focus,depth)
      const feedbackTimes=inside?[2200,10000,19000]:[3000,12000,19000]
      for(let time=31000;time<=OBSERVATION_CUTOFF_MS;time+=12000)feedbackTimes.push(time)
      const current={anchor,far,inside,walkEnd:inside?0:WALK_IN_END_MS,explorationStart:inside?1000:EXPLORATION_START_MS,feedbackTimes,feedbackIndex:0,pendingRequests:0,completed:[],base:{...far},depth,experience:depth?{depth,probes:[],entry_candidates:[]}:null,gait:{phase:0,amplitude:0},abort:new AbortController(),sessionId:preparation?.sessionId||crypto.randomUUID(),expected:far,started:now(),lastTime:now(),frames:0,agentUnavailable:false,localActive:false,localRound:0,velocity:Object.fromEntries(fields.map(key=>[key,0]))}
      run=current;viewer.setViewState(far);current.expected=viewer.getViewState()
      trace.push({type:'started',time:current.started,origin:inside?'portal-inside-live-agent':opening?'model-image-opening':'fixed-distant-live-agent',opening,session_id:current.sessionId,state:current.expected,anchor})
      frame(current,current.started)
      if(preparation){
        current.abort.signal.addEventListener('abort',()=>preparation.abort?.abort(),{once:true})
        void preparation.promise.then(result=>{if(result)receive(current,result,0)}).catch(()=>{})
      }
      void observe(current,inside?'inside':'distant',Boolean(preparation))
    },
    stop,
    dispose(){stop('disposed')},
  }
}
