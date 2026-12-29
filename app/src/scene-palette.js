// Sample the source image once: stable scene colors without per-frame readback.
export function scenePalette(pixels) {
  const bins = Array.from({length:13}, () => ({weight:0, rgb:[0,0,0]}))
  for(let i=0;i+3<pixels.length;i+=4){
    if(pixels[i+3]<128)continue
    const rgb=[pixels[i],pixels[i+1],pixels[i+2]].map(v=>v/255)
    const max=Math.max(...rgb),min=Math.min(...rgb),delta=max-min
    if(max<.06 || min>.96)continue
    let hue=0
    if(delta){
      hue=max===rgb[0] ? (rgb[1]-rgb[2])/delta : max===rgb[1] ? (rgb[2]-rgb[0])/delta+2 : (rgb[0]-rgb[1])/delta+4
      hue=(hue+6)%6
    }
    const bin=bins[delta<.07 ? 12 : Math.floor(hue*2)%12]
    const weight=.35+delta
    bin.weight+=weight
    rgb.forEach((value,c)=>bin.rgb[c]+=value*weight)
  }
  const dominant=bins.reduce((a,b)=>a.weight>=b.weight?a:b)
  if(!dominant.weight)return null
  const rgb=dominant.rgb.map(v=>v/dominant.weight)
  const gray=rgb.reduce((a,b)=>a+b,0)/3
  const tint=rgb.map(v=>(v-gray)*.35)
  const color=light=>'#'+tint.map(v=>Math.round(Math.min(1,Math.max(0,light+v))*255).toString(16).padStart(2,'0')).join('')
  return {canvas:color(.76),surface:color(.87)}
}

export async function sampleScenePalette(url, signal) {
  const response=await fetch(url,{signal})
  if(!response.ok)throw new Error('场景配色图片暂不可用')
  const bitmap=await createImageBitmap(await response.blob())
  try {
    signal?.throwIfAborted()
    return scenePaletteFromImage(bitmap)
  } finally {bitmap.close()}
}

// The replay and live viewer use exactly the same edge sampling and texture.
export function scenePaletteFromImage(image) {
    const canvas=document.createElement('canvas');canvas.width=canvas.height=48
    const context=canvas.getContext('2d',{willReadFrequently:true})
    context.drawImage(image,0,0,48,48)
    const pixels=context.getImageData(0,0,48,48).data
    const palette=scenePalette(pixels) || {canvas:'#dce2d5',surface:'#e8ebe2'}
    context.putImageData(new ImageData(edgeBackgroundPixels(pixels,48,48),48,48),0,0)
    return {...palette, edgeCanvas:canvas, edgeUrl:canvas.toDataURL()}
}

// Extend each border into the empty space, retaining its position around the scene.
export function edgeBackgroundPixels(pixels, width, height, size=48) {
  const edge=(x,y)=>{
    const rgb=[0,0,0];let weight=0
    for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){
      const sx=Math.max(0,Math.min(width-1,Math.round(x)+dx))
      const sy=Math.max(0,Math.min(height-1,Math.round(y)+dy))
      const i=(sy*width+sx)*4,a=pixels[i+3]/255
      for(let c=0;c<3;c++)rgb[c]+=pixels[i+c]*a
      weight+=a
    }
    return weight?rgb.map(v=>v/weight):[220,226,213]
  }
  const output=new Uint8ClampedArray(size*size*4)
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=x/(size-1),v=y/(size-1)
    const colors=[edge(u*(width-1),0),edge(width-1,v*(height-1)),edge(u*(width-1),height-1),edge(0,v*(height-1))]
    const weights=[v,1-u,1-v,u].map(d=>1/(.12+d)**3)
    const total=weights.reduce((a,b)=>a+b,0),i=(y*size+x)*4
    const rgb=[0,1,2].map(c=>colors.reduce((s,color,k)=>s+color[c]*weights[k],0)/total)
    const gray=rgb.reduce((a,b)=>a+b,0)/3
    for(let c=0;c<3;c++)output[i+c]=rgb[c]*.72+gray*.13+230*.15
    output[i+3]=255
  }
  return output
}
