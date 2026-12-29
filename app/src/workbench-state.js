// Result selection is distinct from the project's confirmed source and tasks.
export const isActive = task => task && ['queued', 'running'].includes(task.status)
export const findVersion = (project, id) => project?.versions.find(version => version.version_id === id)

export function reconstructionSource(project, task) {
  if (!task || !['scene', 'scene_pipeline', 'pipeline', 'reconstruct'].includes(task.operation) || ['failed', 'cancelled'].includes(task.status)) return null
  // The standalone scene API does not prepare or publish a viewable result.
  if (task.operation === 'scene' && task.status === 'succeeded') return null
  const version = findVersion(project, task.version_id)
  const sourceId = version?.source_image_version || task.source_image_version
  const source = findVersion(project, sourceId)
  return source?.image_ready && source.image_url ? source : null
}

export function waitingPresentation(project, task) {
  const source = reconstructionSource(project, task)
  if (source) return { kind: 'scene', source }
  if (isActive(task) && task.operation==='expand') return {kind:'image',source:findVersion(project,findVersion(project,task.version_id)?.parent_image_version)}
  if (isActive(task) && ['image', 'pipeline'].includes(task.operation)) return { kind: 'image', source: null }
  return null
}

export function versionLabel(project, id) {
  const version = findVersion(project, id)
  if (!version) return '尚无结果'
  const index = project.versions.indexOf(version) + 1
  return `${version.legacy ? '历史' : `版本 ${index}`} · ${version.kind === 'image' ? version.parent_image_version ? '扩图' : '图片' : '3D 场景'}`
}

export function selectResults(project, preference = {}) {
  const usable = (id, key) => findVersion(project, id)?.[key] ? id : null
  const imageVersion = usable(preference.imageVersion, 'image_ready') || usable(project.current_image_version, 'image_ready')
  const sceneVersion = usable(preference.sceneVersion, 'scene_ready') || usable(project.current_scene_version, 'scene_ready')
  let mode = preference.mode || (sceneVersion ? 'scene' : 'image')
  const source = findVersion(project, sceneVersion)?.source_image_version
  if (!['image', 'scene', 'source'].includes(mode) || (mode === 'scene' && !sceneVersion) || (mode === 'source' && !usable(source, 'image_ready'))) mode = imageVersion ? 'image' : sceneVersion ? 'scene' : 'image'
  return { imageVersion, sceneVersion, mode }
}

export function displayedImage(project, selection) {
  // The comparison tab always uses the selected scene's source, even when
  // a newer image exists in the same project.
  const id = selection.mode === 'source' ? findVersion(project, selection.sceneVersion)?.source_image_version : selection.imageVersion
  return findVersion(project, id)
}

export function sourceRelation(project, sceneId) {
  const scene = findVersion(project, sceneId)
  if (!scene) return ''
  if (scene.source_association === 'legacy_unverified') return '历史场景未记录源图版本，关联尚未核实'
  return scene.source_image_version === project.current_image_version ? '场景与当前源图一致' : '此场景来自之前的源图，当前图片已有更新'
}

export function draftChanged(project, prompt, negativePrompt, language = 'en') {
  const image = findVersion(project, project?.current_image_version)
  return Boolean(image && prompt.trim() && (prompt.trim() !== (image[language === 'zh' ? 'description_zh' : 'prompt'] || '').trim() || negativePrompt !== (image[language === 'zh' ? 'negative_zh' : 'negative_prompt'] || '')))
}
