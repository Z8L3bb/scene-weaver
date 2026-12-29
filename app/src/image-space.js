import * as THREE from 'three'
import {scenePaletteFromImage} from './scene-palette.js'
import { depthAt, imageFlowField, sceneFlowField } from './image-space-data.js'
import { arrivalDelay, HANDOFF_SHADER } from './gaussian-handoff.js'
import { frameGrid } from './scene-frame.js'
import { DEPTH_SPAN, READ_SHADER, sourceDepthPosition, sampleWidthFactor } from './source-flow.js'

export const SPACE_STAGES = ['图像采样', '深度展开', '高斯成形', '场景显现']
export const WAIT_STAGES = ['图像采样', '深度展开', '高斯成形', '场景显现']
export const SPACE_DESCRIPTIONS = ['扫描经过，原图化成像素向两侧流动', '同一批像素逐渐展开前后层次', '粒子沿弧线扩散，落向完整场景的画幅', '粒子在原位凝实，形成完整场景细节']

const fieldTexture = field => {
  const data = new Uint8Array(field.columns * field.rows * 4)
  for (let i = 0; i < field.near.length; i++) data.set([Math.round(field.near[i] * 255), Math.round(field.edges[i] * 255), 0, 255], i * 4)
  const map = new THREE.DataTexture(data, field.columns, field.rows, THREE.RGBAFormat)
  map.minFilter = map.magFilter = THREE.LinearFilter; map.needsUpdate = true
  return map
}

async function sourceCanvas(sourceUrl, signal) {
  const image = document.createElement('canvas')
  if (sourceUrl) {
    const response = await fetch(sourceUrl, { signal })
    if (!response.ok) throw new Error('源图暂时无法读取')
    const bitmap = await createImageBitmap(await response.blob())
    try {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
      image.width = bitmap.width; image.height = bitmap.height
      image.getContext('2d').drawImage(bitmap, 0, 0)
    } finally { bitmap.close() }
  } else {
    // A source-free waiting composition for SDXL. It is never an unfinished
    // reconstruction of an older project image.
    image.width = image.height = 768
    const ctx = image.getContext('2d'), gradient = ctx.createLinearGradient(0, 768, 768, 0)
    gradient.addColorStop(0, '#09111e'); gradient.addColorStop(.45, '#193b50'); gradient.addColorStop(.72, '#252d4c'); gradient.addColorStop(1, '#0b1526')
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 768, 768)
    for (let i = 0; i < 10; i++) {
      ctx.strokeStyle = `rgba(118,193,222,${.035 + i * .004})`; ctx.lineWidth = 2 + i * 2
      ctx.beginPath(); ctx.moveTo(-40, 640 - i * 35)
      ctx.bezierCurveTo(220, 860 - i * 60, 390, -100 + i * 65, 810, 180 + i * 20); ctx.stroke()
    }
  }
  return image
}

// Visual interpretation of SHARP's image encoding -> depth/initializer ->
// Gaussian composer -> rendering. Real PLY drives depth; the final renderer
// supplies the exact viewport composition. Display splats are presentation.
export async function createImageSpace({ sourceUrl, signal, samples, frame, mesh, metadata, sourceCamera, particleBudget = null, portalOrigin = null }) {
  const image = await sourceCanvas(sourceUrl, signal)
  if (signal?.aborted) { image.width = image.height = 1; throw new DOMException('已取消', 'AbortError') }
  const owned = [], texture = new THREE.CanvasTexture(image)
  texture.colorSpace = THREE.SRGBColorSpace; owned.push(texture)
  let edgeTexture=null
  if(sourceUrl && document.documentElement.dataset.theme === 'education'){
    edgeTexture=new THREE.CanvasTexture(scenePaletteFromImage(image).edgeCanvas)
    edgeTexture.colorSpace=THREE.SRGBColorSpace;owned.push(edgeTexture)
  }
  const aspect = image.width / image.height
  // Generation retains its original density; portal entry opts into a smaller field.
  const sourceBudget = particleBudget ?? 10000
  const columns = Math.max(8, Math.min(144, Math.round(Math.sqrt(sourceBudget * aspect))))
  const rows = Math.max(8, Math.min(144, Math.round(sourceBudget / columns)))
  const raster = document.createElement('canvas'); raster.width = columns; raster.height = rows
  const rc = raster.getContext('2d', { willReadFrequently: true }); rc.drawImage(image, 0, 0, columns, rows)
  const pixels = rc.getImageData(0, 0, columns, rows).data
  raster.width = raster.height = 1
  const initialField = imageFlowField(pixels, columns, rows)
  const initialMap = fieldTexture(initialField); owned.push(initialMap)
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .01, 100)
  camera.position.z = 5
  let disposed = false, count = 0, measured = false, modelMap = null, targetsConfigured = false
  let visualFrame = null, frameRevision = -1, sceneTexture = null, destinationGrid = null, currentField = initialField
  const common = {
    sceneMap: { value: texture }, colorViewport: { value: new THREE.Vector2(1, 1) },
    sourceMap: { value: texture }, initialMap: { value: initialMap }, modelMap: { value: initialMap }, fieldMix: { value: 0 },
    transform: { value: new THREE.Matrix4() }, destination: { value: new THREE.Matrix4() }, viewport: { value: new THREE.Vector2(1, 1) },
    separation: { value: 0 }, shape: { value: 0 }, encoding: { value: 0 }, sampling: { value: 0 },
    flowTime: { value: 0 }, cloud: { value: 0 }, fade: { value: 0 }, photoAlpha: { value: 1 }, pixelRatio: { value: 1 },
    cueAlpha: { value: 0 }, sampleGrid: { value: new THREE.Vector2(columns, rows) }, sourceReading: { value: sourceUrl ? 1 : 0 },
    storyTime: { value: 0 }, imageAspect: { value: aspect }, sampleWidth: { value: 1 }, expansion: { value: 0 },
    portalOrigin: { value: new THREE.Vector4(...(portalOrigin || [0,0,0,0])) },
    sourceFrame: { value: new THREE.Vector2(1, 1) }, sampleFrame: { value: new THREE.Vector2(1, 1) },
  }
  const fieldShader = `uniform sampler2D initialMap, modelMap; uniform float fieldMix;
    vec2 field(vec2 uv) { vec2 at = vec2(uv.x, 1.0 - uv.y);
      return mix(texture2D(initialMap, at).rg, texture2D(modelMap, at).rg, fieldMix); }`
  const projectionShader = `uniform mat4 transform, destination; uniform float separation, shape, flowTime, imageAspect,sampleWidth;uniform vec2 sampleFrame;
    vec4 sourceProjection(vec3 source,float nearDepth) {
      source.z=(nearDepth-.5)*${DEPTH_SPAN.toFixed(4)}*separation;
      return projectionMatrix*modelViewMatrix*transform*vec4(source,1.0);
    }
    vec4 sampleProjection(vec3 source,float nearDepth,float extracted){
      vec4 p=sourceProjection(source,nearDepth);
      vec4 planar=sourceProjection(source,.5);
      vec2 uv=vec2(source.x/imageAspect,source.y);
      // Keep the opened frame while depth moves locally within it. Rotating
      // or scaling the explanatory depth view must not narrow the whole cloud.
      vec2 unfolded=uv*sampleFrame+(p.xy/p.w-planar.xy/planar.w)*(1.0-abs(uv));
      p.xy=mix(p.xy,unfolded*p.w,extracted);return p;
    }`
  const photoGeometry = new THREE.PlaneGeometry(2 * aspect, 2)
  const photoMaterial = new THREE.ShaderMaterial({
    uniforms: common, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `varying vec2 vUv;
      ${projectionShader}
      void main() { vUv = uv; gl_Position = sourceProjection(position, 0.0); }`,
    fragmentShader: `uniform sampler2D sourceMap; uniform float encoding, sampling, flowTime, photoAlpha, sourceReading;
      uniform vec2 sampleGrid; varying vec2 vUv;
      ${READ_SHADER}
      void main() {
        vec3 rgb = texture2D(sourceMap, vUv).rgb;
        float front=-.08+1.16*sampling;
        float scan=exp(-pow((readCoordinate(vUv)-front)/.045,2.0))*encoding;
        vec2 cell=(floor(vUv*sampleGrid)+.5)/sampleGrid;
        rgb=mix(rgb,texture2D(sourceMap,cell).rgb,scan*.85);
        vec2 gap=abs(fract(vUv*sampleGrid)-.5);
        float grid=smoothstep(.40,.49,max(gap.x,gap.y));
        rgb*=1.0-scan*grid*.35;
        rgb+=scan*vec3(.035,.045,.05);
        // The photo and its particles share one extraction mask. A consumed
        // region disappears completely instead of leaving a duplicate behind.
        float extracted=colorExtracted(vUv,sampling)*sourceReading;
        gl_FragColor = vec4(rgb, photoAlpha*(1.0-extracted));
        #include <colorspace_fragment>
      }`,
  })
  const photo = new THREE.Mesh(photoGeometry, photoMaterial); photo.frustumCulled = false; photo.renderOrder = 1
  const cloudVertex = `attribute vec2 sourceUv,targetUv;attribute vec3 sourcePosition;attribute float seed,delay;
    uniform vec4 portalOrigin;
    uniform float cloud,sampling,expansion,pixelRatio,storyTime,measuredCloud;uniform vec2 viewport,sourceFrame,gridSize;
    uniform sampler2D sourceMap,sceneMap;varying vec2 vKernel;varying vec3 vColor;varying float vAlpha,vSettled;
    ${fieldShader} ${projectionShader} ${HANDOFF_SHADER} ${READ_SHADER}
    void main(){
      vec2 f=field(sourceUv);
      float path=measuredCloud>.5?particleTravel(storyTime,delay):0.0;
      float spread=particleSpread(storyTime,delay);
      float settled=regionReveal(storyTime,delay)*measuredCloud;
      float extracted=colorExtracted(sourceUv,sampling);
      vec4 sourceClip=sampleProjection(sourcePosition,f.x,extracted);
      if(portalOrigin.z>0.0)sourceClip=vec4(portalOrigin.xy+sourcePosition.xy*portalOrigin.zw,0.0,1.0);
      vec2 current=vec2(sin(sourceUv.y*5.0-flowTime*.7)+sin(sourceUv.x*3.0+flowTime*.45),
        cos(sourceUv.x*4.0-flowTime*.55)+sin(sourceUv.y*3.0+flowTime*.4));
      sourceClip.xy+=(current*sampleFrame*vec2(.0045,.003)+vec2(cos(seed*17.0),sin(seed*23.0))*sourceFrame*vec2(.025,.012))
        *extracted*expansion*(1.0-path)*sourceClip.w;
      // Every main particle lands on a cell of the actual final viewport.
      // There is no return to source-camera Gaussian-center bounds.
      vec4 end=vec4(targetUv*2.0-1.0,0.0,1.0);
      vec4 center=mix(sourceClip/sourceClip.w,end,path);
      float direction=seed*6.2831853+particleProgress(storyTime,delay)*.7;
      vec2 outward=normalize((sourceUv-.5)+vec2(cos(direction),sin(direction))*.45);
      vec2 curl=vec2(-outward.y,outward.x)*sin(particleProgress(storyTime,delay)*3.14159265)*.38;
      center.xy+=(outward+curl)*sourceFrame*spread*(.085+seed*.105);
      float spacing=min(viewport.x/gridSize.x,viewport.y/gridSize.y);
      float startRadius=${particleBudget == null ? '(1.8+f.y*.4+seed*.25)*pixelRatio' : 'max(1.8,min(4.0,spacing*.26))*(.9+seed*.2)'};
      vec2 radii=vec2(startRadius)*mix(vec2(1.0),vec2(1.35,.8),spread)+spread*pixelRatio*.9;
      // The same landed Gaussians grow into overlapping surface patches.
      // At full density their interiors exactly reproduce the rendered frame.
      radii=mix(radii,viewport/gridSize*1.5,settled);
      float rotation=spread*(seed-.5)*.6*(1.0-settled);
      vec2 offset=mat2(cos(rotation),sin(rotation),-sin(rotation),cos(rotation))*(position.xy*radii);
      gl_Position=vec4(center.xy+offset*2.0/viewport,center.z,1.0);
      vKernel=position.xy;vSettled=settled;
      vec3 original=texture2D(sourceMap,sourceUv).rgb;
      vColor=mix(original,texture2D(sceneMap,targetUv).rgb,path*measuredCloud);
      float visibility=measuredCloud>.5?fieldMix:1.0-fieldMix;
      vAlpha=cloud*visibility*colorExtracted(sourceUv,sampling)*mix(.78,1.0,settled);
    }`
  const cloudFragment = `uniform sampler2D sceneMap;uniform vec2 colorViewport;
    varying vec2 vKernel;varying vec3 vColor;varying float vAlpha,vSettled;
    void main(){
      float radius=dot(vKernel,vKernel);if(radius>1.0)discard;
      float gaussian=(exp(-3.0*radius)-exp(-3.0))/(1.0-exp(-3.0));
      float kernel=mix(gaussian,1.0-smoothstep(.72,1.0,radius),vSettled);
      vec3 rgb=mix(vColor,texture2D(sceneMap,gl_FragCoord.xy/colorViewport).rgb,vSettled);
      gl_FragColor=vec4(rgb,kernel*vAlpha);
      #include <colorspace_fragment>
    }`
  function cloudObject(grid,real,targetField=initialField){
    const records=grid.samples,geometry=new THREE.InstancedBufferGeometry()
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array([-1,-1,0,1,-1,0,1,1,0,-1,-1,0,1,1,0,-1,1,0]),3))
    const coords=new Float32Array(records.length*2),targets=new Float32Array(records.length*2),sources=new Float32Array(records.length*3)
    const seeds=new Float32Array(records.length),delays=new Float32Array(records.length)
    records.forEach(({u,v,targetU=u,targetV=v},i)=>{
      if(portalOrigin){
        // All destination particles originate inside the doorway, including its crown.
        const y=(.5-v)*2.2,cap=Math.max(0,y-.28)
        const x=(u*2-1)*Math.sqrt(Math.max(0,.82*.82-cap*cap))
        const fit=Math.max(.82,1.1*aspect)
        coords.set([.5+x/(2*fit),.5+y*aspect/(2*fit)],i*2)
        sources.set([x,y,0],i*3)
      }else{
        coords.set([u,1-v],i*2);sources.set([(u-.5)*2*aspect,(.5-v)*2,0],i*3)
      }
      targets.set([targetU,1-targetV],i*2)
      const hash=Math.sin(u*127.1+v*311.7)*43758.5453;seeds[i]=hash-Math.floor(hash)
      delays[i]=arrivalDelay(u,v,depthAt(targetField.near,columns,rows,u,v))
    })
    for(const [name,array,size] of [['sourceUv',coords,2],['targetUv',targets,2],['sourcePosition',sources,3],['seed',seeds,1],['delay',delays,1]])geometry.setAttribute(name,new THREE.InstancedBufferAttribute(array,size))
    geometry.instanceCount=records.length
    const material=new THREE.ShaderMaterial({uniforms:{...common,measuredCloud:{value:real?1:0},gridSize:{value:new THREE.Vector2(grid.columns,grid.rows)}},vertexShader:cloudVertex,fragmentShader:cloudFragment,transparent:true,depthWrite:false,depthTest:false})
    const object=new THREE.Mesh(geometry,material);object.frustumCulled=false;object.renderOrder=real?3:2
    return object
  }
  const hints = []
  for (let y=0;y<rows;y++) for (let x=0;x<columns;x++) hints.push({u:(x+.5)/columns,v:(y+.5)/rows})
  const hintCloud = cloudObject({columns,rows,samples:hints},false)
  let realCloud = null, depthGuides = null, annotationRoot = null, annotationLabels = []
  // Linear 8-bit intermediates visibly band the dark matte and shadow colors.
  const colorTarget = new THREE.WebGLRenderTarget(1,1,{type:THREE.HalfFloatType,depthBuffer:false,stencilBuffer:false})
  const compositeScene = new THREE.Scene()
  const compositeMaterial=new THREE.ShaderMaterial({
    uniforms:{image:{value:colorTarget.texture},closure:{value:0}},transparent:true,depthWrite:false,depthTest:false,
    vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
    fragmentShader:`uniform sampler2D image;uniform float closure;varying vec2 vUv;
      void main(){
        vec4 layer=texture2D(image,vUv);
        gl_FragColor=vec4(layer.rgb/max(.000001,layer.a),layer.a*(1.0-closure));
        #include <colorspace_fragment>
      }`,
  })
  const composite = new THREE.Mesh(new THREE.PlaneGeometry(2,2),compositeMaterial)
  composite.frustumCulled=false;compositeScene.add(composite)
  const savedViewport=new THREE.Vector4(),savedScissor=new THREE.Vector4(),savedClear=new THREE.Color()
  const matte = new THREE.Mesh(new THREE.PlaneGeometry(2,2), new THREE.ShaderMaterial({
    uniforms:{alpha:{value:1},gradientAmount:{value:1},edgeMap:{value:edgeTexture||texture},edgeEnabled:{value:edgeTexture?1:0}}, transparent:true, depthWrite:false, depthTest:false,
    vertexShader:'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
    fragmentShader:`uniform float alpha,gradientAmount,edgeEnabled; uniform sampler2D edgeMap; varying vec2 vUv; void main(){
      float glow = max(0.0,1.0-length((vUv-.5)*vec2(1.1,1.5))*2.0);
      vec3 background=vec3(.0027,.004,.0065)+vec3(.002,.004,.006)*glow*gradientAmount;
      if(edgeEnabled>.5)background=texture2D(edgeMap,vUv).rgb;
      gl_FragColor=vec4(background,alpha);
      #include <colorspace_fragment>
    }`,
  }));matte.frustumCulled=false;matte.renderOrder=0
  scene.add(matte,photo,hintCloud); scene.visible=false
  function guideObject(records) {
    const positions=[], coords=[], lifts=[], fixedDepths=[]
    const add=(x,y,u,v,lift,fixed=-1)=>{
      positions.push(x,y,0);coords.push(u,1-v);lifts.push(lift);fixedDepths.push(fixed)
    }
    // Short straight guides connect a source pixel to its depth sample.
    // They do not depict an invented network trajectory.
    const step=Math.max(1,Math.floor(records.length/36))
    for(let index=0;index<records.length;index+=step) {
      const {u,v}=records[index],x=(u-.5)*2*aspect,y=(.5-v)*2
      add(x,y,u,v,0);add(x,y,u,v,1)
    }
    const x=-aspect*.76,y=-.72
    add(x,y,0,0,0,0);add(x,y,0,0,0,1)
    for(const near of [0,1]){add(x,y-.025,0,0,0,near);add(x,y+.025,0,0,0,near)}
    const geometry=new THREE.BufferGeometry()
    for(const [name,array,size] of [['position',positions,3],['sourceUv',coords,2],['lift',lifts,1],['fixedDepth',fixedDepths,1]])geometry.setAttribute(name,new THREE.Float32BufferAttribute(array,size))
    const material=new THREE.ShaderMaterial({uniforms:common,transparent:true,depthWrite:false,depthTest:false,
      vertexShader:`attribute vec2 sourceUv;attribute float lift,fixedDepth;varying float vAxis;
        ${fieldShader} ${projectionShader}
        void main(){
          float near=fixedDepth<0.0?field(sourceUv).x*lift:fixedDepth;
          gl_Position=fixedDepth<0.0?sampleProjection(position,near,1.0):sourceProjection(position,near);vAxis=fixedDepth<0.0?0.0:1.0;
        }`,
      fragmentShader:`uniform float cueAlpha;varying float vAxis;
        void main(){
          gl_FragColor=vec4(.35,.55,.68,cueAlpha*mix(.25,.85,vAxis));
          #include <colorspace_fragment>
        }`,
    })
    const object=new THREE.LineSegments(geometry,material);object.frustumCulled=false;object.renderOrder=4
    return object
  }
  function syncFrame(){
    if(!visualFrame?.image||visualFrame.revision===frameRevision)return
    sceneTexture?.dispose();sceneTexture=new THREE.CanvasTexture(visualFrame.image)
    sceneTexture.colorSpace=THREE.SRGBColorSpace;common.sceneMap.value=sceneTexture;frameRevision=visualFrame.revision
    const grid=frameGrid(visualFrame.image.width/visualFrame.image.height,particleBudget ?? 24000)
    if(!destinationGrid||grid.columns!==destinationGrid.columns||grid.rows!==destinationGrid.rows){
      if(realCloud){scene.remove(realCloud);realCloud.geometry.dispose();realCloud.material.dispose()}
      destinationGrid=grid;realCloud=cloudObject(grid,true,currentField);scene.add(realCloud);count=grid.samples.length
    }
  }
  function setDestination(targetSamples,targetMesh,targetMetadata,targetCamera,targetFrame){
    if(!targetFrame?.image)throw new Error('场景完整画面尚未准备好')
    currentField=targetSamples?.length ? sceneFlowField(targetSamples,pixels,columns,rows) : initialField
    modelMap?.dispose();modelMap=fieldTexture(currentField);common.modelMap.value=modelMap
    visualFrame=targetFrame;frameRevision=-1;destinationGrid=null;syncFrame()
    if(depthGuides){scene.remove(depthGuides);depthGuides.geometry.dispose();depthGuides.material.dispose()}
    depthGuides=targetSamples?.length ? guideObject(targetSamples) : null
    if(depthGuides)scene.add(depthGuides)
    measured=true
  }
  function dispose(){
    if(disposed)return
    disposed=true
    for(const object of [matte,photo,hintCloud,realCloud,depthGuides].filter(Boolean)){object.geometry.dispose();object.material.dispose()}
    owned.forEach(value=>value.dispose());modelMap?.dispose();sceneTexture?.dispose();image.width=image.height=1;scene.clear()
    composite.geometry.dispose();compositeMaterial.dispose()
    colorTarget.dispose();compositeScene.clear()
    annotationRoot?.remove();annotationRoot=null;annotationLabels=[]
  }
  try {
    if(frame?.image)setDestination(samples,mesh,metadata,sourceCamera,frame)
    return {
      get count(){return count},get measured(){return measured},get sampleWidth(){return common.sampleWidth.value},setDestination,
      attachAnnotations(container){
        if(!container||disposed)return
        annotationRoot?.remove()
        annotationRoot=document.createElement('div');annotationRoot.className='image-depth-cues';annotationRoot.hidden=true
        annotationLabels=['远','近'].map(text=>{const label=document.createElement('span');label.textContent=text;annotationRoot.append(label);return label})
        container.append(annotationRoot)
      },
      update(state,width,height,destinationCamera,{dataMix=measured?1:0,flowTime=state.time,pixelRatio=1}={}){
        if(disposed)return
        syncFrame();scene.visible=true
        hintCloud.visible=dataMix<.9999
        const cameraAspect=width/height,halfHeight=Math.max(1,aspect/cameraAspect)
        camera.left=-halfHeight*cameraAspect;camera.right=halfHeight*cameraAspect;camera.top=halfHeight;camera.bottom=-halfHeight;camera.updateProjectionMatrix();camera.updateMatrixWorld()
        const rotation=new THREE.Quaternion().setFromEuler(new THREE.Euler(state.pitch,state.yaw,0))
        common.transform.value.compose(new THREE.Vector3(),rotation,new THREE.Vector3().setScalar(state.scale))
        common.viewport.value.set(width,height);common.fieldMix.value=dataMix;common.pixelRatio.value=pixelRatio
        common.sourceFrame.value.set(state.scale*aspect/(halfHeight*cameraAspect),state.scale/halfHeight)
        common.sampleWidth.value=sampleWidthFactor(aspect,cameraAspect,1,state.expansion)
        common.sampleFrame.value.set(aspect/(halfHeight*cameraAspect)*common.sampleWidth.value*(state.frameScale ?? 1),1/halfHeight*(state.frameScale ?? 1))
        common.expansion.value=state.expansion
        common.storyTime.value=state.time
        for(const name of ['separation','shape','encoding','sampling'])common[name].value=state[name]
        common.cloud.value=state.cloud
        common.cueAlpha.value=dataMix*state.depthCue
        common.flowTime.value=flowTime
        common.photoAlpha.value=state.photo
        compositeMaterial.uniforms.closure.value=state.fade
        const colorScale=Math.min(1,Math.sqrt(3000000/(width*height)))
        const cw=Math.max(1,Math.round(width*colorScale)),ch=Math.max(1,Math.round(height*colorScale))
        if(colorTarget.width!==cw||colorTarget.height!==ch)colorTarget.setSize(cw,ch)
        common.colorViewport.value.set(cw,ch)
        if(destinationCamera)common.destination.value.multiplyMatrices(destinationCamera.projectionMatrix,destinationCamera.matrixWorldInverse)
        if(annotationRoot){
          annotationRoot.hidden=common.cueAlpha.value<.01
          annotationRoot.style.opacity=String(common.cueAlpha.value)
          const anchors=[[-aspect*.76,-.72,0],[-aspect*.76,-.72,1]]
          anchors.forEach(([x,y,near],i)=>{
            const p=new THREE.Vector3().fromArray(sourceDepthPosition(x,y,near,state.separation)).applyMatrix4(common.transform.value).project(camera)
            annotationLabels[i].style.left=`${(p.x*.5+.5)*100}%`;annotationLabels[i].style.top=`${(.5-p.y*.5)*100}%`
            annotationLabels[i].hidden=state.separation<.45
          })
        }
      },
      render(renderer,{particlesOnly=false}={}){
        if(disposed||!scene.visible)return
        syncFrame()
        const hidden=particlesOnly?[matte,photo,hintCloud,depthGuides].filter(Boolean).map(object=>[object,object.visible]):[]
        hidden.forEach(([object])=>{object.visible=false})
        if(!targetsConfigured){
          if(!renderer.extensions.has('EXT_color_buffer_float')){
            colorTarget.texture.type=THREE.UnsignedByteType
            matte.material.uniforms.gradientAmount.value=0
          }
          targetsConfigured=true
        }
        const autoClear=renderer.autoClear,target=renderer.getRenderTarget(),alpha=renderer.getClearAlpha(),scissorTest=renderer.getScissorTest()
        renderer.getViewport(savedViewport);renderer.getScissor(savedScissor);renderer.getClearColor(savedClear)
        renderer.autoClear=false
        try{
          renderer.setScissorTest(false);renderer.setClearColor(0,0)
          renderer.setRenderTarget(colorTarget);renderer.clear();renderer.render(scene,camera)
          renderer.setRenderTarget(target);renderer.setViewport(savedViewport);renderer.setScissor(savedScissor);renderer.setScissorTest(scissorTest)
          renderer.clearDepth();renderer.render(compositeScene,camera)
        }finally{
          hidden.forEach(([object,visible])=>{object.visible=visible})
          renderer.setRenderTarget(target);renderer.setViewport(savedViewport);renderer.setScissor(savedScissor);renderer.setScissorTest(scissorTest)
          renderer.setClearColor(savedClear,alpha);renderer.autoClear=autoClear
        }
      },
      stop(){scene.visible=false;if(annotationRoot)annotationRoot.hidden=true},dispose,
    }
  } catch(error){dispose();throw error}
}
