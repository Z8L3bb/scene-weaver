// The scan and its progress bar use the same observed execution checkpoints.
// A quiet/slow model never advances the scan merely because time has elapsed.
const labels = { queued:'等待执行', waiting_job:'等待项目资源', waiting_gpu:'等待 GPU', model_running:'启动重建', loading_model:'加载重建模型', preprocessing:'准备图像输入', inference:'重建场景', postprocessing:'整理高斯数据', saving_scene:'保存场景', scene_output_ready:'读取重建结果' }
export function reconstructionProgress(task) {
  if(!task)return {fraction:0,label:'等待执行'}
  if(task.status==='succeeded')return {fraction:1,label:'场景生成完成'}
  if(task.status==='queued')return {fraction:0,label:labels.queued}
  if(task.stage==='validating'||task.stage==='ready')return {fraction:8/9,label:'校验场景'}
  if(task.stage==='preparing_viewer')return {fraction:7/9,label:'准备场景显示'}
  const event=[...(task.events||[])].reverse().find(event=>event.stage===task.stage&&event.data?.progress)
  const progress=task.progress||event?.data.progress
  let fraction=task.phase==='model_running'?1/9:0
  if(Number.isFinite(progress?.current)&&Number.isFinite(progress?.total)&&progress.total>0)fraction=Math.min(1,Math.max(0,progress.current/progress.total))
  return {fraction,label:labels[task.phase]||'重建场景'}
}

export function advanceProgress(current, target, delta) {
  if(!Number.isFinite(target))return current
  const goal=Math.max(current,Math.min(1,Math.max(0,target)))
  const next=goal-(goal-current)*Math.exp(-Math.max(0,delta)*2.5)
  return goal-next<.0001?goal:next
}
