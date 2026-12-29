// One lightweight context for every visible thumbnail; no Spark or full PLY download.
import { previewPointerWeight } from './preview-view.js'
import { portalParticles, portalFrame, portalCompletion } from './preview-portal.js'
const vertex = `
precision highp float;
attribute vec3 aPosition;
attribute vec3 aColor;
attribute float aOpacity;
uniform vec4 uLens;
uniform vec2 uFit;
uniform vec2 uView;
uniform vec2 uDepthBand;
uniform vec4 uAppearance;
uniform float uScale;
uniform float uTime;
uniform float uRatio;
uniform float uGlow;
uniform float uEmphasis;
uniform vec3 uFrame;
uniform vec4 uPlacement;
uniform vec2 uViewport;
uniform float uTravel;
uniform float uBurst;
uniform float uPortal;
uniform float uPortalRadius;
uniform float uHover;
uniform float uEntry;
uniform float uSceneBlend;
uniform float uPortalScale;
uniform vec2 uDoorTilt;
uniform vec3 uPointer;
uniform vec3 uImpulse;
uniform float uFlowTime;
uniform float uCompletion;
uniform mediump float uBacking;
varying vec3 vColor;
varying float vAlpha;
varying float vFocus;
varying vec2 vUV;
varying vec2 vAperture;
float archDistance(vec2 p){return max(length(vec2(p.x,max(0.0,p.y-.28)))-.82,-1.10-p.y);}
// Follow the offset perimeter itself: quarter-circle joins close both foot corners.
vec2 archPoint(float phase,float offset){
  float r=.82+offset;
  float crown=3.14159265*r,side=1.38,corner=1.57079633*offset;
  float s=fract(phase)*(crown+2.0*side+1.64+2.0*corner);
  if(s<crown){float a=s/r;return vec2(cos(a)*r,.28+sin(a)*r);}
  s-=crown;
  if(s<side)return vec2(-r,.28-s);
  s-=side;
  if(s<corner){float a=3.14159265+s/offset;return vec2(-.82,-1.10)+vec2(cos(a),sin(a))*offset;}
  s-=corner;
  if(s<1.64)return vec2(-.82+s,-1.10-offset);
  s-=1.64;
  if(s<corner){float a=4.71238898+s/offset;return vec2(.82,-1.10)+vec2(cos(a),sin(a))*offset;}
  s-=corner;
  return vec2(r,-1.10+s);
}
void main(){
  vec3 p=aPosition;
  // This equals moving the camera sideways and recentering its focus plane.
  // Near and far particles retain their real depths and move relative to it.
  p.xy+=uView*(p.z-1.0);
  vUV=p.xy/max(p.z,.001)*uLens.xy+uLens.zw;
  p*=mix(1.0,1.0/max(p.z,.001),uCompletion);
  vec2 rays=(p.xy*uLens.xy+p.z*(uLens.zw-.5))*vec2(2.0,-2.0);
  vec3 world=vec3(rays*uFit*uFrame.xy,(p.z-1.0)*uFrame.z);
  float phase=dot(aPosition,vec3(27.1,41.7,19.3));
  if(uPortal>.5){
    float age=fract(uFlowTime*.035+aPosition.z);
    float route=aPosition.x/6.283185+uFlowTime*.018;
    float drift=.012+aPosition.y*.085+sin(route*25.0+aPosition.z*6.28)*.006;
    vec2 path=archPoint(route,drift);
    world=vec3(path*uPortalRadius*uPortalScale,sin(route*12.0+aPosition.z*6.28)*uPortalRadius*.025);
    vec2 delta=uPointer.xy*uPortalRadius-world.xy;
    float influence=exp(-dot(delta,delta)/pow(uPortalRadius*.38,2.0))*uPointer.z*(1.0-uEntry);
    world.xy+=(delta*.18+vec2(-delta.y,delta.x)*.045+uImpulse.xy*uPortalRadius*.035)*influence;
    world.z+=influence*uPortalRadius*.04*uImpulse.z;
  }
  world.xy+=vec2(sin(phase+uTime*2.0),cos(phase*.71+uTime))*uTravel*5.0;
  world.z+=sin(phase*.39+uTime)*uTravel*8.0;
  vAperture=world.xy/uPortalRadius;
  vec3 apertureWorld=world;
  float release=1.0-pow(1.0-uBurst,2.2);
  vec3 jitter=vec3(sin(phase*1.71),cos(phase*.93),sin(phase*.53));
  vec3 outward=normalize(vec3(world.xy,world.z*.24)+jitter*38.0+vec3(.01));
  world+=outward*release*uFrame.z*(.18+.48*fract(sin(phase)*43758.54));
  world.xy+=vec2(-outward.y,outward.x)*release*uBurst*uFrame.z*.13;
  float pitch=uDoorTilt.y;
  world.yz=mat2(cos(pitch),sin(pitch),-sin(pitch),cos(pitch))*world.yz;
  apertureWorld.yz=mat2(cos(pitch),sin(pitch),-sin(pitch),cos(pitch))*apertureWorld.yz;
  float orbit=uPlacement.w+uDoorTilt.x;
  world.xz=mat2(cos(orbit),sin(orbit),-sin(orbit),cos(orbit))*world.xz;
  world+=uPlacement.xyz;
  apertureWorld.xz=mat2(cos(orbit),sin(orbit),-sin(orbit),cos(orbit))*apertureWorld.xz;
  apertureWorld+=uPlacement.xyz;
  float depth=uFrame.z+world.z;
  float nearPlane=uFrame.z*.015,farPlane=uFrame.z*64.0;
  // Clip in the portal plane after projection. Foreground points must stay
  // inside the opening even when a side preview rotates or moves in depth.
  float planeDepth=max(nearPlane,uFrame.z+uPlacement.z);
  float apertureDepth=max(nearPlane,uFrame.z+apertureWorld.z);
  vec2 aperture=(apertureWorld.xy/apertureDepth-uPlacement.xy/planeDepth)*planeDepth/uPortalRadius;
  aperture/=vec2(max(.5,cos(orbit)),max(.5,cos(pitch)));
  float edge=uPortal>.5 ? 1.0 : 1.0-smoothstep(-.075,.014,archDistance(aperture));
  float clipZ=(farPlane+nearPlane)/(farPlane-nearPlane)*depth-2.0*farPlane*nearPlane/(farPlane-nearPlane);
  gl_Position=vec4(world.xy*uFrame.z/uViewport,clipZ,depth);
  // Depth-layer parallax is bounded in CSS pixels, never amplified by 1/z.
  // Anchor the silhouette and protect the floor of single-view reconstructions.
  float sceneResponse=0.0;
  if(uPortal<.5 && uBacking<.5){
    vec2 delta=uPointer.xy-aperture;
    float distanceToPointer=length(delta);
    float anchored=smoothstep(.025,.20,-archDistance(aperture));
    float interaction=uPointer.z*anchored*uAppearance.w*uAppearance.w
      *(1.0-uEntry)*(1.0-uBurst)*(1.0-uSceneBlend);
    float depthRange=uDepthBand.y-uDepthBand.x;
    float layer=1.0-smoothstep(uDepthBand.x,uDepthBand.x+max(.001,depthRange),aPosition.z);
    float relief=mix(-.16,1.0,layer)*smoothstep(.01,.15,depthRange);
    float floorGuard=smoothstep(.04,.32,aperture.y+1.10);
    vec2 parallax=vec2(clamp(uPointer.x,-1.0,1.0)*12.0,
      clamp(uPointer.y,-1.0,1.0)*2.4*floorGuard)*relief*interaction;
    sceneResponse=exp(-dot(delta,delta)/(.32*.32))*interaction;
    vec2 direction=delta/max(.08,distanceToPointer);
    vec2 drift=parallax+(direction*(.35+.12*sin(uFlowTime*3.0+phase))
      +uImpulse.xy*.3)*sceneResponse;
    drift=clamp(drift,vec2(-12.6,-2.7),vec2(12.6,2.7));
    gl_Position.xy+=drift*depth/uViewport;
  }
  if(depth<nearPlane)gl_Position=vec4(3.0,3.0,3.0,1.0);
  float perspective=clamp(uFrame.z/max(depth,nearPlane),.25,8.0);
  gl_PointSize=uAppearance.x*uRatio*mix(uScale,perspective,.18)*mix(1.0,2.4,uGlow);
  gl_PointSize*=1.0+sceneResponse*.12;
  vColor=mix(clamp(pow(aColor,vec3(uAppearance.y))*uAppearance.z,0.0,1.0),vec3(.65,.85,1.0),.025);
  vColor=mix(vColor,min(vec3(1.0),vColor*1.12+vec3(.015)),sceneResponse*.25);
  vFocus=uAppearance.w;
  vAlpha=min(1.0,aOpacity*mix(.98,1.08,vFocus))*mix(1.0,.016,uGlow)*uEmphasis;
  vColor=mix(vColor,vec3(.72,.89,1.0),release*.28);
  vAlpha*=1.0-smoothstep(.08,1.0,uBurst);
  vAlpha*=edge;
  vAlpha*=1.0-uSceneBlend;
  if(uBacking>.5)vAlpha=uCompletion*uEmphasis*(1.0-uBurst)*(1.0-uSceneBlend);
  if(uPortal>.5){
    float age=fract(uFlowTime*.035+aPosition.z);
    float breathing=smoothstep(0.0,.14,age)*(1.0-smoothstep(.8,1.0,age));
    gl_PointSize=(2.0+aPosition.z*2.1)*uRatio*perspective*mix(1.0,2.8,uGlow);
    vColor=aColor*(1.0+uHover*.16);
    vAlpha=aOpacity*uEmphasis*(.35+.65*breathing)*mix(.78,1.15,uHover)*mix(1.0,.065,uGlow)*(1.0-uBurst)*(1.0-smoothstep(.55,.97,uEntry));
  }
}`
const fragment = `
precision mediump float;
uniform float uBacking;
uniform sampler2D uImage;
uniform highp vec4 uAppearance;
varying vec3 vColor;
varying float vAlpha;
varying float vFocus;
varying vec2 vUV;
varying vec2 vAperture;
void main(){
  if(uBacking>.5){
    float edge=max(length(vec2(vAperture.x,max(0.0,vAperture.y-.28)))-.82,-1.10-vAperture.y);
    if(edge>.014)discard;
    vec4 source=texture2D(uImage,vUV);
    gl_FragColor=vec4(clamp(pow(source.rgb,vec3(uAppearance.y))*uAppearance.z,0.0,1.0),source.a*vAlpha*(1.0-smoothstep(-.075,.014,edge)));
  }else{
    float r=length(gl_PointCoord-.5)*2.0;if(r>1.0)discard;
    gl_FragColor=vec4(vColor,exp(-r*r*mix(2.3,1.55,vFocus))*vAlpha);
  }
  // Invisible masked points must not occlude the drifting portal rim.
  if(gl_FragColor.a<.01)discard;
}`

export function decodePreview(bytes) {
  const view = new DataView(bytes)
  if (view.byteLength < 12 || view.getUint32(0, true) !== 0x31565053) throw new Error('预览文件格式无效')
  const length = view.getUint32(4, true), offset = 8 + Math.ceil(length / 4) * 4
  if (length > 16384 || offset > view.byteLength) throw new Error('预览信息不完整')
  const metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, length)))
  const detail=metadata.detail ?? 1,grid=metadata.grid ?? [192,144]
  if(![1,2].includes(detail) || !Array.isArray(grid) || grid.length!==2 || grid.some(value=>!Number.isInteger(value) || value<=0) || grid[0]*grid[1]>110592)throw new Error('预览精度无效')
  if (!Number.isInteger(metadata.count) || metadata.count <= 0 || metadata.count > Math.max(32768,grid[0]*grid[1]) || metadata.stride !== 7 || view.byteLength !== offset + metadata.count * 28 || !metadata.lens?.every(Number.isFinite) || metadata.lens.length !== 4 || !(metadata.aspect > 0)) throw new Error('预览数据不完整')
  if(metadata.depth && (!Array.isArray(metadata.depth) || metadata.depth.length!==2 || !metadata.depth.every(Number.isFinite) || metadata.depth[0]<=0 || metadata.depth[1]<metadata.depth[0]))throw new Error('预览深度无效')
  const records = new Float32Array(bytes, offset)
  if (!records.every(Number.isFinite)) throw new Error('预览包含无效粒子')
  return { ...metadata, detail, grid, records }
}

import { devicePerformance } from './device-performance.js'
export function createPointPreviews(canvas, stage) {
  const profile=devicePerformance()
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: true, powerPreference: 'low-power' })
  if (!gl) return null
  const program = gl.createProgram(), shaders = [], items = new Map(), listeners = new AbortController()
  let frame = 0, disposed = false, dirty = true, suspended = false, entrance = null
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const paperTheme = document.documentElement.dataset.theme === 'education'
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type); shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || '缩略图绘制不可用')
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || '缩略图绘制不可用')
  } catch (error) {
    canvas.dataset.rendererError=error.message
    shaders.forEach(shader => gl.deleteShader(shader)); gl.deleteProgram(program); return null
  }
  gl.useProgram(program); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE)
  const attributes = ['aPosition', 'aColor', 'aOpacity'].map(name => gl.getAttribLocation(program, name))
  const uniforms = Object.fromEntries(['uLens', 'uFit', 'uView', 'uDepthBand', 'uAppearance', 'uScale', 'uTime', 'uRatio', 'uGlow', 'uEmphasis', 'uFrame', 'uPlacement', 'uViewport', 'uTravel', 'uBurst', 'uPortal', 'uPortalRadius', 'uHover', 'uEntry', 'uSceneBlend', 'uPortalScale', 'uDoorTilt', 'uPointer', 'uImpulse', 'uFlowTime', 'uCompletion', 'uBacking', 'uImage'].map(name => [name, gl.getUniformLocation(program, name)]))
  gl.uniform1i(uniforms.uImage,0)
  let drawn = 0, previousFrame = 0, ambientTime = 0
  function draw(now) {
    frame = 0
    if (disposed || suspended || document.hidden) return
    const exploding=[...items.values()].some(item=>item.burst?.resolve)
    // 32ms aligns to every other 60Hz frame; 45ms previously quantized to 20fps.
    // User-driven camera/entry changes still draw on every dirty frame.
    if (!dirty && !exploding && !entrance && (motion.matches || now - previousFrame < 32)) { if (!motion.matches) frame = requestAnimationFrame(draw); return }
    const elapsed=previousFrame ? Math.min(.1,(now-previousFrame)/1000) : 1/60
    previousFrame = now; dirty = false
    if(!motion.matches)ambientTime+=elapsed
    const ratio = Math.min(devicePixelRatio || 1, profile.previewRatio)
    const width = Math.round(innerWidth * ratio), height = Math.round(innerHeight * ratio)
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
    gl.disable(gl.SCISSOR_TEST); gl.depthMask(true); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.SCISSOR_TEST)
    const rect=stage.getBoundingClientRect()
    const x=Math.round(rect.x*ratio),y=Math.round((innerHeight-rect.bottom)*ratio),w=Math.round(rect.width*ratio),h=Math.round(rect.height*ratio)
    if(entrance){gl.viewport(0,0,width,height);gl.disable(gl.SCISSOR_TEST)}
    else {gl.viewport(x,y,w,h);gl.scissor(Math.max(0,x),Math.max(0,y),Math.max(0,Math.min(width,x+w)-Math.max(0,x)),Math.max(0,Math.min(height,y+h)-Math.max(0,y)))}
    const entry=entrance?.progress || 0
    if(entrance)entrance.element.dataset.entryProgress=String(entry)
    const visible=[...items].filter(([element,item])=>element.isConnected && item.pose?.visible && element.clientWidth && rect.width && rect.height && (!entrance || element===entrance.element)).sort((a,b)=>b[1].pose.z-a[1].pose.z)
    let totalPoints=0
    for(const [element,item] of visible) {
      const focus=Math.max(0,1-Math.abs(item.pose.distance))
      if(Math.abs(item.pose.distance)>=.6 || item.centered || motion.matches)clearPointer(item)
      // A single-view reconstruction has no pixels behind foreground objects.
      // Keep its source projection; local particle response runs in screen space.
      item.camera=[0,0]
      const hover=element.parentElement.matches(':hover,:focus-visible') ? focus : 0
      item.hover=motion.matches ? hover : (item.hover || 0)+(hover-(item.hover || 0))*(1-Math.exp(-8*elapsed))
      const idle=motion.matches || item.centered
      item.door={yaw:0,pitch:0,lift:0}
      const pointer=idle ? {x:0,y:0,active:0} : item.pointer || {x:0,y:0,active:0}
      const blend=1-Math.exp(-10*elapsed)
      item.mouse ||= {x:0,y:0,active:0}
      if(idle)item.mouse={x:0,y:0,active:0}
      else for(const key of ['x','y','active'])item.mouse[key]+=(pointer[key]-item.mouse[key])*blend
      item.impulse ||= {x:0,y:0,energy:0}
      for(const key of ['x','y','energy'])item.impulse[key]*=idle ? 0 : Math.exp(-elapsed*3.6)
      item.flowTime=(item.flowTime || 0)+elapsed*(1+item.hover*.35+item.impulse.energy*.65)
      item.step=item.detail===2 && focus<.45 ? 4 : 1
      item.drawCount=Math.ceil(item.count/item.step);totalPoints+=item.drawCount
      element.dataset.viewX=String(item.camera[0]);element.dataset.viewY=String(item.camera[1])
      element.dataset.tiltX=String(item.door.yaw);element.dataset.tiltY=String(item.door.pitch)
      element.dataset.pointerForce=String(item.mouse.active);element.dataset.pointerEnergy=String(item.impulse.energy)
    }
    for(const [element,item] of visible)if(item.burst?.resolve){
      const elapsed=Math.min(1,(now-item.burst.start)/item.burst.duration)
      item.burst.progress=item.burst.reverse ? 1-elapsed : elapsed
      item.burst.complete=elapsed>=1
      element.dataset[item.burst.reverse ? 'gatherProgress' : 'burstProgress']=String(elapsed)
    }
    for (const glow of (paperTheme ? [0] : [1,0])) {
      gl.depthMask(!glow);gl.blendFuncSeparate(gl.SRC_ALPHA,glow ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
      if(glow)gl.disable(gl.DEPTH_TEST);else gl.enable(gl.DEPTH_TEST)
      for (const [element,item] of visible) {
        gl.bindBuffer(gl.ARRAY_BUFFER,item.buffer)
        for(let i=0;i<3;i++){gl.enableVertexAttribArray(attributes[i]);gl.vertexAttribPointer(attributes[i],i<2 ? 3 : 1,gl.FLOAT,false,28*item.step,i===0 ? 0 : i===1 ? 12 : 24)}
        const pose=item.pose,{radius,fit}=portalFrame(element.clientWidth,element.clientHeight,item.aspect),focus=Math.max(0,1-Math.abs(pose.distance))
        const approach=entrance?.approach || 1
        const sceneFit=fit.map(value=>value*approach)
        const density=Math.max(.5,Math.sqrt(Math.min(1,item.count/(item.grid[0]*item.grid[1]))))
        const spacing=Math.max(element.clientWidth*fit[0]/(item.grid[0]/item.step),element.clientHeight*fit[1]/item.grid[1])/density
        const diameter=Math.max(1.8,Math.min(8,spacing*(1.5+.2*focus)))
        gl.uniform4fv(uniforms.uLens,item.lens);gl.uniform2fv(uniforms.uFit,sceneFit)
        gl.uniform2fv(uniforms.uDepthBand,item.depth || [1,1])
        gl.uniform2fv(uniforms.uView,item.camera)
        gl.uniform4f(uniforms.uAppearance,diameter*approach,paperTheme ? 1 : .84-.14*focus,paperTheme ? 1 : 1+.1*focus,focus)
        gl.uniform1f(uniforms.uScale,pose.scale)
        gl.uniform1f(uniforms.uTime,motion.matches ? 0 : ambientTime);gl.uniform1f(uniforms.uRatio,ratio)
        gl.uniform1f(uniforms.uEmphasis,pose.emphasis);gl.uniform1f(uniforms.uGlow,glow)
        gl.uniform3f(uniforms.uFrame,element.clientWidth/2,element.clientHeight/2,pose.camera)
        const offsetX=entrance ? entrance.x-innerWidth/2 : 0
        const offsetY=entrance ? innerHeight/2-entrance.y : 0
        gl.uniform4f(uniforms.uPlacement,pose.x+offsetX,pose.y+offsetY+item.door.lift*radius,pose.z,pose.yaw)
        gl.uniform2f(uniforms.uViewport,(entrance ? innerWidth : rect.width)/2,(entrance ? innerHeight : rect.height)/2)
        gl.uniform1f(uniforms.uTravel,motion.matches || entrance ? 0 : item.travel || 0)
        gl.uniform1f(uniforms.uBurst,item.burst?.progress || 0)
        gl.uniform1f(uniforms.uPortalRadius,entrance?.radius || radius)
        gl.uniform1f(uniforms.uHover,item.hover)
        gl.uniform1f(uniforms.uEntry,entry)
        gl.uniform1f(uniforms.uSceneBlend,entrance?.compositing ? 0 : entrance?.blend || 0)
        gl.uniform1f(uniforms.uPortalScale,entrance?.scale || 1)
        gl.uniform2f(uniforms.uDoorTilt,item.door.yaw,item.door.pitch)
        gl.uniform3f(uniforms.uPointer,item.mouse.x,item.mouse.y,item.mouse.active)
        gl.uniform3f(uniforms.uImpulse,item.impulse.x,item.impulse.y,item.impulse.energy)
        gl.uniform1f(uniforms.uFlowTime,motion.matches ? 0 : item.flowTime)
        const completion=portalCompletion(pose.distance)
        gl.uniform1f(uniforms.uCompletion,completion)
        gl.uniform1f(uniforms.uBacking,0)
        gl.uniform1f(uniforms.uPortal,0)
        gl.bindTexture(gl.TEXTURE_2D,item.imageTexture)
        if(!glow && completion>0 && item.imageReady){
          gl.bindBuffer(gl.ARRAY_BUFFER,item.backingBuffer)
          for(let i=0;i<3;i++)gl.vertexAttribPointer(attributes[i],i<2 ? 3 : 1,gl.FLOAT,false,28,i===0 ? 0 : i===1 ? 12 : 24)
          gl.uniform1f(uniforms.uBacking,1)
          // Image fills only uncovered pixels; observed scene points remain in front.
          gl.depthMask(false);gl.disable(gl.DEPTH_TEST)
          gl.drawArrays(gl.TRIANGLES,0,6)
          gl.depthMask(true);gl.enable(gl.DEPTH_TEST)
          gl.uniform1f(uniforms.uBacking,0)
          gl.bindBuffer(gl.ARRAY_BUFFER,item.buffer)
          for(let i=0;i<3;i++)gl.vertexAttribPointer(attributes[i],i<2 ? 3 : 1,gl.FLOAT,false,28*item.step,i===0 ? 0 : i===1 ? 12 : 24)
        }
        gl.drawArrays(gl.POINTS,0,item.drawCount)
        gl.bindBuffer(gl.ARRAY_BUFFER,item.portalBuffer)
        for(let i=0;i<3;i++)gl.vertexAttribPointer(attributes[i],i<2 ? 3 : 1,gl.FLOAT,false,28,i===0 ? 0 : i===1 ? 12 : 24)
        gl.uniform1f(uniforms.uPortal,1)
        gl.drawArrays(gl.POINTS,0,item.portalCount)
        element.dataset.preview='particles';element.dataset.points=String(item.count)
        element.dataset.portalRenderer='particles'
        element.dataset.portalColorSource='scene-border'
        element.dataset.portalShape='arch'
        element.dataset.portalPoints=String(item.portalCount)
        element.dataset.completion=String(completion)
        element.dataset.imageBacking=String(Boolean(item.imageReady && completion>0))
        element.dataset.detail=String(item.detail);element.dataset.drawPoints=String(item.drawCount)
      }
    }
    canvas.dataset.renderer='spatial-carousel';canvas.dataset.loaded=String(items.size)
    canvas.dataset.drawPoints=String(totalPoints)
    canvas.dataset.portalPoints=String(visible.reduce((count,[,item])=>count+item.portalCount,0))
    for(const [,item] of visible)if(item.burst?.complete && item.burst.resolve)finishBurst(item,true)
    canvas.dataset.frames = String(++drawn)
    if (!motion.matches && items.size) frame = requestAnimationFrame(draw)
  }
  function update() { dirty = true; if (!frame && !disposed && !suspended && !document.hidden) frame = requestAnimationFrame(draw) }
  const options = { signal: listeners.signal }
  function clearPointer(item) {
    item.target={x:0,y:0};item.pointer={x:0,y:0,active:0};item.previousPointer=null
  }
  function releasePointer() { for(const item of items.values())clearPointer(item);update() }
  stage.addEventListener('pointermove',event=>{
    if(event.buttons || event.pointerType==='touch' || motion.matches){releasePointer();return}
    const rect=stage.getBoundingClientRect()
    for(const [element,item] of items) {
      const pose=item.pose,radius=portalFrame(element.clientWidth,element.clientHeight).radius*(pose?.scale || 1)
      const x=(event.clientX-rect.x-rect.width/2-(pose?.screenX || 0))/Math.max(1,radius)
      const y=-(event.clientY-rect.y-rect.height/2-(pose?.screenY || 0))/Math.max(1,radius)
      const active=!item.centered && Math.abs(pose?.distance ?? 2)<.6 ? previewPointerWeight(x,y) : 0
      const pointer={x,y,time:event.timeStamp}
      if(active && item.previousPointer){
        const dt=Math.max(.016,(pointer.time-item.previousPointer.time)/1000)
        const vx=Math.max(-1,Math.min(1,(x-item.previousPointer.x)/dt*.10)),vy=Math.max(-1,Math.min(1,(y-item.previousPointer.y)/dt*.10))
        item.impulse={x:vx*active,y:vy*active,energy:Math.min(1,Math.hypot(vx,vy))*active}
      }
      item.previousPointer=active ? pointer : null
      item.pointer={x,y,active}
      item.target={x:Math.max(-1,Math.min(1,x/.82))*active,y:Math.max(-1,Math.min(1,-y/1.10))*active}
      element.style.setProperty('--pointer-x',`${Math.max(0,Math.min(100,50+x/.82*50))}%`)
      element.style.setProperty('--pointer-y',`${Math.max(0,Math.min(100,50-y/1.10*50))}%`)
    }
    update()
  },options)
  for(const name of ['pointerleave','pointerdown','pointercancel','lostpointercapture'])stage.addEventListener(name,releasePointer,options)
  stage.addEventListener('pointerdown',event=>{
    if(event.pointerType!=='touch'||motion.matches)return
    for(const [element,item] of items)if(Math.abs(item.pose?.distance??2)<.6){
      item.pointer={x:0,y:0,active:.45};item.impulse={x:0,y:.14,energy:.2}
    }
    update()
  },options)
  stage.addEventListener('pointerup',releasePointer,options)
  window.addEventListener('blur',releasePointer,options)
  window.addEventListener('resize', update, options); window.addEventListener('scroll', update, { ...options, capture: true, passive: true })
  document.addEventListener('visibilitychange', () => { previousFrame=0;if (document.hidden) { cancelAnimationFrame(frame); frame = 0 } else update() }, options)
  motion.addEventListener('change', update, options)
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); for (const element of items.keys()) element.dataset.preview = 'image'; dispose() }, options)
  function finishBurst(item,played) {
    if(!item.burst)return
    clearTimeout(item.burst.timer)
    const resolve=item.burst.resolve
    item.burst.progress=item.burst.reverse ? 0 : 1;item.burst.resolve=null
    resolve?.(played)
  }
  function drop(element) { const item=items.get(element);if(!item)return;if(entrance?.element===element)entrance=null;finishBurst(item,false);item.listeners.abort();gl.deleteBuffer(item.buffer);gl.deleteBuffer(item.portalBuffer);gl.deleteBuffer(item.backingBuffer);gl.deleteTexture(item.imageTexture);items.delete(element);element.dataset.preview='image';delete element.dataset.portalRenderer;delete element.dataset.portalColorSource;delete element.dataset.imageBacking;delete element.dataset.completion;delete element.dataset.portalPoints }
  function clear() { for(const element of items.keys())drop(element);update() }
  function dispose() { if (disposed) return; disposed = true; cancelAnimationFrame(frame); listeners.abort(); clear(); shaders.forEach(shader => gl.deleteShader(shader)); gl.deleteProgram(program); gl.getExtension('WEBGL_lose_context')?.loseContext(); canvas.dataset.disposed = 'true' }
  return {
    add(element, bytes) {
      if (disposed) return false
      const data = decodePreview(bytes), buffer = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data.records, gl.STATIC_DRAW)
      const portalRecords=portalParticles(data),portalBuffer=gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER,portalBuffer);gl.bufferData(gl.ARRAY_BUFFER,portalRecords,gl.STATIC_DRAW)
      const previous=items.get(element)
      const view=previous?.view || {x:0,y:0},target=previous?.target || {x:0,y:0}
      drop(element)
      const backingBuffer=gl.createBuffer(),imageTexture=gl.createTexture()
      const plane=[]
      for(const [u,v] of [[0,0],[1,0],[0,1],[0,1],[1,0],[1,1]])plane.push((u-data.lens[2])/data.lens[0],(v-data.lens[3])/data.lens[1],1,1,1,1,1)
      gl.bindBuffer(gl.ARRAY_BUFFER,backingBuffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(plane),gl.STATIC_DRAW)
      gl.bindTexture(gl.TEXTURE_2D,imageTexture)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([0,0,0,0]))
      const item = { ...data, buffer, portalBuffer, portalRecords, backingBuffer, imageTexture, portalCount:portalRecords.length/7, view, target, flowTime:previous?.flowTime || 0, pose: element.carouselPose, listeners: new AbortController() }; items.set(element, item)
      const image=element.querySelector('img')
      const upload=()=>{
        if(disposed || items.get(element)!==item || !image?.naturalWidth)return
        try{gl.bindTexture(gl.TEXTURE_2D,imageTexture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);item.imageReady=true;update()}catch{item.imageReady=false}
      }
      if(image?.complete)upload()
      else image?.addEventListener('load',upload,{once:true,signal:item.listeners.signal})
      update(); return true
    },
    has: element => items.has(element),
    detail: element => items.get(element)?.detail || 0,
    portalRim: element => items.get(element)?.portalRecords,
    sceneParticles: element => items.get(element),
    animating: element => Boolean(items.get(element)?.burst?.resolve || items.get(element)?.centered || entrance?.element===element),
    center(element) { const item=items.get(element);if(item){item.centered=true;item.target={x:0,y:0};update()} },
    transition(element,state) {
      if(!items.has(element) || disposed)return
      const item=items.get(element);item.view={x:0,y:0};item.target={x:0,y:0};item.camera=[0,0]
      entrance={element,...state}
      // Capture this exact projection before the browser clears its WebGL buffer.
      cancelAnimationFrame(frame);frame=0;dirty=true;draw(performance.now())
      return canvas
    },
    resetEntrance() { entrance=null;for(const item of items.values())item.centered=false;update() },
    explode(element,{duration=1050}={}) {
      const item=items.get(element)
      if(!item || disposed || suspended || motion.matches || document.hidden)return Promise.resolve(false)
      finishBurst(item,false)
      return new Promise(resolve=>{
        item.burst={start:performance.now(),duration,progress:0,resolve,timer:setTimeout(()=>{finishBurst(item,true);update()},duration+150)}
        element.dataset.burstProgress='0';update()
      })
    },
    gather(element,{duration=1800}={}) {
      const item=items.get(element)
      if(!item || disposed || suspended || motion.matches || document.hidden)return Promise.resolve(false)
      finishBurst(item,false)
      return new Promise(resolve=>{
        item.burst={start:performance.now(),duration,progress:1,reverse:true,resolve,timer:setTimeout(()=>{finishBurst(item,true);update()},duration+150)}
        element.dataset.gatherProgress='0';update()
      })
    },
    pause(value) { suspended=value;previousFrame=0;if(value){cancelAnimationFrame(frame);frame=0}else update() },
    pose(element, pose, travel=0) { element.carouselPose=pose;const item=items.get(element);if(item){item.pose=pose;item.travel=travel}update() },
    retain(elements) { const keep=new Set(elements);for(const element of items.keys())if(!keep.has(element))drop(element) },
    clear, dispose, update,
  }
}
