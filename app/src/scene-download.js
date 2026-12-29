export function downloadLabel({loaded,total}){
  const mb=value=>(value/1048576).toFixed(1)
  return total>0?`正在读取场景 · ${mb(loaded)} / ${mb(total)} MiB`:`正在读取场景 · 已接收 ${mb(loaded)} MiB`
}
export async function readSceneBytes(response,{signal,onProgress=()=>{}}={}){
  const raw=Number(response.headers.get('content-length'))
  const total=Number.isSafeInteger(raw)&&raw>0&&!response.headers.get('content-encoding')?raw:0
  if(!response.body?.getReader){const bytes=await response.arrayBuffer();signal?.throwIfAborted();onProgress({loaded:bytes.byteLength,total:bytes.byteLength});return bytes}
  const reader=response.body.getReader(),chunks=[]
  // A trusted-sized response can be filled directly, avoiding a second full copy.
  let target=total>0&&total<=512*1048576?new Uint8Array(total):null,loaded=0,last=0
  const cancel=()=>{void reader.cancel(signal.reason).catch(()=>{})}
  signal?.addEventListener('abort',cancel,{once:true})
  try{
    signal?.throwIfAborted();onProgress({loaded:0,total})
    while(true){
      const {done,value}=await reader.read();signal?.throwIfAborted();if(done)break
      if(target&&loaded+value.length>target.length){chunks.push(target.subarray(0,loaded));target=null}
      if(target)target.set(value,loaded);else chunks.push(value)
      loaded+=value.length
      const now=performance.now();if(now-last>200){onProgress({loaded,total:total>=loaded?total:0});last=now}
    }
    onProgress({loaded,total:loaded})
    if(target)return loaded===target.length?target.buffer:target.slice(0,loaded).buffer
    const result=new Uint8Array(loaded);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length}return result.buffer
  }finally{signal?.removeEventListener('abort',cancel);reader.releaseLock()}
}
