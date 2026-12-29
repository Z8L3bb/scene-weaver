// Version-bound, individually authored maps based on cached 成景助手 plans.
// These are artistic controls, not measured depth or generated executable code.
const maps=import.meta.glob('./assets/home-covers/*-motion-map.png',{eager:true,query:'?url',import:'default'})
const windMaps=import.meta.glob('./assets/home-covers/*-wind-mask.png',{eager:true,query:'?url',import:'default'})
// User-approved art-direction calibration, separate from the original 成景助手 plan.
// water amplitude, foliage amplitude, haze amplitude, background depth; then rates.
const tuning={
  bamboo: {strength:[1.4,0,0,0],rate:[2.5,0,0,0],flow:[.35,1],mist:18},
  peach: {strength:[1.3,0,.7,0],rate:[2.25,0,.34,0],flow:[.45,1],mist:30},
  autumn: {strength:[1.2,0,.7,0],rate:[1.9,0,.3,0],flow:[.6,1],mist:28},
  grassland: {strength:[.8,1.8,0,0],rate:[1.15,1.05,0,0],flow:[1,.18],mist:0},
  lotus: {strength:[1,1.5,0,0],rate:[1.35,.95,0,0],flow:[1,.12],mist:0},
  snow: {strength:[0,0,1.05,0],rate:[0,0,.3,0],flow:[0,0],mist:40},
  village: {strength:[.9,0,.65,0],rate:[1.4,0,.35,0],flow:[1,.35],mist:28,wind:1},
  garden: {strength:[1,0,0,.75],rate:[1.2,0,0,.25],flow:[1,.12],mist:0,wind:2},
}

const vertex = `
attribute vec2 position;
varying vec2 uv;
void main(){uv=vec2(position.x*.5+.5,.5-position.y*.5);gl_Position=vec4(position,0.,1.);}
`
const fragment = `
precision mediump float;
varying vec2 uv;
uniform sampler2D picture;
uniform sampler2D control;
uniform sampler2D windControl;
uniform float time;
uniform float moving;
uniform vec4 strengths; // water, foliage, mist, depth
uniform vec4 rates;
uniform float bamboo;
uniform float artMasked;
uniform float scene;
uniform vec2 flow;
uniform float mistTravel;
uniform float windKind;
float waterAt(vec2 p){
  vec3 mask=texture2D(control,p).rgb;
  float isolation=mix(smoothstep(.12,.45,mask.g-max(mask.r,mask.b)),
    1.-smoothstep(.15,.55,max(mask.r,mask.b)),bamboo);
  return smoothstep(mix(.25,.55,bamboo),mix(.85,.95,bamboo),mask.g)*isolation;
}
void main(){
  // Erode water edges so shoreline objects stay fixed.
  vec2 margin=vec2(6./1536.,6./1024.);
  float water=min(waterAt(uv),min(min(waterAt(uv+vec2(margin.x,0.)),waterAt(uv-vec2(margin.x,0.))),
    min(waterAt(uv+vec2(0.,margin.y)),waterAt(uv-vec2(0.,margin.y)))));
  float edge=smoothstep(.38,.53,uv.x)*(1.-smoothstep(.95,1.,uv.x))
    *smoothstep(0.,.06,uv.y)*(1.-smoothstep(.64,.80,uv.y));
  float fade=edge*moving*smoothstep(0.,.6,time);
  // Conservative subject exclusions supplement the generated artistic masks.
  if(scene==1. && uv.y>.55 && uv.y<.59)fade=0.;
  if(scene==2. && ((uv.x>.71 && uv.x<.86 && uv.y>.455 && uv.y<.62) ||
    (uv.x>.86 && uv.y>.515 && uv.y<.65)))fade=0.;
  float amount=water*fade*strengths.x;
  float wave=sin(uv.y*190.+sin(uv.x*23.)*1.6-time*rates.x);
  float crossWave=sin(uv.x*115.+uv.y*85.-time*rates.x*.69);
  vec2 ripple=vec2(wave*.75+crossWave*.25,cos(uv.y*165.-time*1.8))*
    amount*vec2(3.2/1536.,1.4/1024.);
  // A second travelling component carries stream highlights downstream.
  float current=sin(dot(uv,vec2(70.,155.)*flow)-time*rates.x*1.6);
  ripple+=flow*current*amount*vec2(.65/1536.,.8/1024.);
  vec3 mask=texture2D(control,uv).rgb;
  vec4 original=texture2D(picture,uv);
  // A green-material gate protects pink lotus petals even at soft mask boundaries.
  float leaf=smoothstep(.3,.9,mask.r)*(1.-smoothstep(.1,.4,max(mask.g,mask.b)));
  float green=smoothstep(.005,.05,original.g-original.b)*smoothstep(-.025,.025,original.g-original.r);
  float breeze=sin(time*rates.y-uv.x*24.+uv.y*9.);
  breeze*=.7+.3*sin(uv.x*10.-time*rates.y*.65);
  vec2 sway=vec2(breeze,cos(time*rates.y*.8+uv.y*14.)*.25)*
    leaf*mix(1.,green,step(1.5,scene))*strengths.y*fade*vec2(2./1536.,2./1024.);
  float wind=smoothstep(.2,.85,texture2D(windControl,uv).r)*step(.5,windKind)*fade;
  // Reject residual dark pixels from generated masks below the intended canopy.
  wind*=1.-smoothstep(windKind<1.5?.41:.46,windKind<1.5?.45:.52,uv.y);
  // Source-derived masks select willow/kite fabric and bamboo leaves, never buildings.
  float flutter=sin(time*1.25-uv.x*17.+uv.y*12.);
  vec2 air=vec2(flutter,cos(time*.95+uv.x*8.)*.3)*wind*vec2(2.8/1536.,2.8/1024.);
  vec4 color=texture2D(picture,clamp(uv+ripple+sway+air,vec2(.001),vec2(.999)));
  // Broken, travelling highlights follow existing water detail, not a whole-image pulse.
  float detail=dot(color.rgb,vec3(.2126,.7152,.0722));
  float light=(wave*.5+crossWave*.25+current*.25)*.045*amount*smoothstep(.18,.72,detail);
  color.rgb+=light*vec3(.88,1.,1.);
  float blue=smoothstep(.08,.9,mask.b)*(1.-smoothstep(.1,.4,max(mask.r,mask.g)));
  // Drift only haze density; never displace mountain silhouettes or subjects.
  vec2 drift=vec2(sin(time*rates.z)*mistTravel/1536.,cos(time*rates.z*.7)*4./1024.);
  float wisps=texture2D(control,uv+drift).b;
  float haze=blue*wisps*(.5+.5*sin(uv.x*35.+uv.y*18.-time*rates.z*3.));
  color.rgb=mix(color.rgb,vec3(.93,.94,.93),haze*strengths.z*.28*fade);
  // Garden-only bounded depth-of-field; geometry stays registered.
  if(strengths.w>0.){
    vec2 d=vec2(1.5/1536.,1.5/1024.)*(.7+.3*sin(time*rates.w));
    vec3 soft=(texture2D(picture,uv+vec2(d.x,0.)).rgb+texture2D(picture,uv-vec2(d.x,0.)).rgb+
      texture2D(picture,uv+vec2(0.,d.y)).rgb+texture2D(picture,uv-vec2(0.,d.y)).rgb)*.25;
    color.rgb=mix(color.rgb,soft,blue*strengths.w*fade);
  }
  // Match cover-art in image coordinates. SVG masks on foreignObject are clipped
  // incorrectly by Chromium when its parent viewBox is cropped on mobile/tablet.
  float coverage=clamp((uv.x*1536.-610.)/129.64,0.,1.)*(1.-step(900./1024.,uv.y));
  gl_FragColor=vec4(color.rgb,mix(1.,coverage,artMasked));
}
`

export async function mountCoverMotion(group, source, signal, profile, clean=true) {
  const controlURL=maps[`./assets/home-covers/${profile.name}-motion-map.png`]
  const calibration=tuning[profile.name]
  if(!controlURL||!calibration)return null
  const windURL=windMaps[`./assets/home-covers/${profile.name}-wind-mask.png`]
  if(calibration.wind&&!windURL)return null
  const canvas=document.createElement('canvas')
  const limited=globalThis.matchMedia?.('(pointer:coarse)').matches
  canvas.width=limited?768:1536;canvas.height=limited?512:1024
  canvas.style.cssText='display:block;width:1536px;height:1024px'
  canvas.setAttribute('aria-hidden','true')
  const gl=canvas.getContext('webgl',{alpha:true,premultipliedAlpha:false,antialias:false,depth:false,powerPreference:'low-power'})
  if(!gl)return null
  const scope=new AbortController(), options={signal:scope.signal}
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let dead=false,frame=0,last=0,elapsed=0,suspended=false,program,buffer
  const textures=[],shaders=[]
  const host=document.createElementNS('http://www.w3.org/2000/svg','foreignObject')
  for(const [key,value] of Object.entries({x:0,y:0,width:1536,height:1024}))host.setAttribute(key,value)
  host.dataset.coverMotion=profile.name
  host.dataset.coverEffects=profile.effects.map(e=>e.kind).join(',')
  if(calibration.wind)host.dataset.coverEffects+=',wind'
  host.dataset.motionRevision='3'
  host.append(canvas)
  function dispose(){
    if(dead)return;dead=true;cancelAnimationFrame(frame);scope.abort();host.remove();delete group.dataset.motionMounted
    signal.removeEventListener('abort',dispose)
    for(const texture of textures)gl.deleteTexture(texture)
    for(const shader of shaders)gl.deleteShader(shader)
    if(buffer)gl.deleteBuffer(buffer)
    if(program)gl.deleteProgram(program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  signal.addEventListener('abort',dispose,{once:true})
  if(signal.aborted){dispose();return null}
  try {
    const images=await Promise.all([source,controlURL,...(windURL?[windURL]:[])].map(async url=>{
      const image=new Image();image.src=url;await image.decode();return image
    }))
    if(dead||!group.isConnected){dispose();return null}
    function compile(type,text){
      const shader=gl.createShader(type);shaders.push(shader);gl.shaderSource(shader,text);gl.compileShader(shader)
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error('Cover shader unavailable')
      return shader
    }
    program=gl.createProgram()
    gl.attachShader(program,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,fragment))
    gl.linkProgram(program)
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('Cover program unavailable')
    gl.useProgram(program)
    buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW)
    const attribute=gl.getAttribLocation(program,'position')
    gl.enableVertexAttribArray(attribute);gl.vertexAttribPointer(attribute,2,gl.FLOAT,false,0,0)
    images.forEach((image,index)=>{
      const texture=gl.createTexture();textures.push(texture)
      gl.activeTexture(gl.TEXTURE0+index);gl.bindTexture(gl.TEXTURE_2D,texture)
      for(const direction of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,direction,gl.CLAMP_TO_EDGE)
      for(const filter of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,filter,gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image)
      gl.uniform1i(gl.getUniformLocation(program,['picture','control','windControl'][index]),index)
    })
    gl.uniform1f(gl.getUniformLocation(program,'bamboo'),profile.name==='bamboo'?1:0)
    if(!windURL)gl.uniform1i(gl.getUniformLocation(program,'windControl'),1)
    gl.uniform1f(gl.getUniformLocation(program,'artMasked'),clean?0:1)
    gl.uniform1f(gl.getUniformLocation(program,'scene'),profile.name==='grassland'?1:profile.name==='lotus'?2:0)
    gl.uniform4fv(gl.getUniformLocation(program,'strengths'),new Float32Array(calibration.strength))
    gl.uniform4fv(gl.getUniformLocation(program,'rates'),new Float32Array(calibration.rate))
    gl.uniform2fv(gl.getUniformLocation(program,'flow'),new Float32Array(calibration.flow))
    gl.uniform1f(gl.getUniformLocation(program,'mistTravel'),calibration.mist)
    gl.uniform1f(gl.getUniformLocation(program,'windKind'),calibration.wind||0)
    const clock=gl.getUniformLocation(program,'time'),moving=gl.getUniformLocation(program,'moving')
    function draw(){
      gl.uniform1f(clock,elapsed/1000);gl.uniform1f(moving,reduced.matches?0:1)
      gl.drawArrays(gl.TRIANGLES,0,6)
    }
    function tick(now){
      if(dead)return
      // Recheck before drawing, including browsers that defer the media change event.
      if(reduced.matches||document.hidden||suspended){sync();return}
      if(!last)last=now
      // 30 fps is sufficient for this slow scene; no animation catches up after a hidden tab.
      if(now-last>=32){elapsed+=Math.min(now-last,100);last=now;draw()}
      frame=requestAnimationFrame(tick)
    }
    function sync(){
      cancelAnimationFrame(frame);last=0
      const paused=document.hidden||suspended||reduced.matches
      host.dataset.motionState=paused?'static':'running'
      if(reduced.matches)draw()
      if(!paused&&!dead)frame=requestAnimationFrame(tick)
    }
    canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();dispose() },options)
    document.addEventListener('visibilitychange',sync,options)
    reduced.addEventListener('change',sync,options)
    window.addEventListener('pagehide',()=>{suspended=true;sync()},options)
    window.addEventListener('pageshow',()=>{suspended=false;sync()},options)
    draw();group.append(host);group.dataset.motionMounted='true';sync()
    return {dispose}
  } catch {dispose();return null} // The static artwork is always underneath.
}
