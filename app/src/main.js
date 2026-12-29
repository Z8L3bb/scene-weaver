import { createSceneViewer } from './scene-viewer.js'
import { fetchJson, sceneInfoPath } from './api-client.js'

const $ = id => document.getElementById(id)
const pending = new AbortController()
let viewer = null
$('btn-retry').onclick = () => location.reload()
window.addEventListener('pagehide', () => { pending.abort(); viewer?.dispose() }, { once: true })

async function json(url) {
  return fetchJson('', url, { signal: pending.signal })
}

async function main() {
  const params = new URLSearchParams(location.search)
  let jobId = params.get('job')
  let metadata, sceneUrl, imageUrl
  if (jobId) {
    const version = params.get('version')
    const info = await json(sceneInfoPath(jobId, version))
    metadata = info.camera
    sceneUrl = info.scene_url
    imageUrl = info.image_url
    params.set('version', info.version_id)
    history.replaceState(null, '', `/viewer?${params}`)
  } else {
    const index = await json('/phase8/index.json')
    jobId = index.job_id
    metadata = await json('/phase8/scene_camera.json')
    sceneUrl = '/phase8/scene.ply'
    imageUrl = '/phase8/image.png'
  }
  $('source-preview').src = imageUrl
  viewer = await createSceneViewer($('viewer'), {
    sceneUrl, metadata, signal: pending.signal,
    exploration: true, navigation: $('navigation').value, resolutionScale: Number($('resolution').value),
    onResolutionChange: value => { $('render-size').textContent = `${value.width}×${value.height}${value.limited ? '（已限制）' : ''}` },
    onStatus: text => { $('status').textContent = text },
  })
  document.title = `Scene Weaver · ${jobId}`
  $('status').textContent = `${jobId} · ${viewer.count.toLocaleString()} 个高斯`
  for (const id of ['btn-reset', 'btn-preview', 'btn-source']) $(id).disabled = false
  $('btn-reset').onclick = () => {
    viewer.reset(); $('btn-preview').textContent = '微移预览'
    $('source-preview').hidden = true; $('btn-source').textContent = '对照原图'
  }
  $('btn-preview').onclick = () => {
    viewer.setPreview(!viewer.preview)
    $('btn-preview').textContent = viewer.preview ? '暂停预览' : '微移预览'
  }
  $('btn-source').onclick = () => {
    $('source-preview').hidden = !$('source-preview').hidden
    $('btn-source').textContent = $('source-preview').hidden ? '对照原图' : '查看 3D'
  }
  $('resolution').onchange = e => viewer.setResolution(Number(e.target.value))
  $('navigation').onchange = e => {
    viewer.setNavigation(e.target.value)
    $('btn-preview').textContent = '微移预览'
    $('source-preview').hidden = true; $('btn-source').textContent = '对照原图'
  }
  // A settled flag allows visual regression checks to wait for worker sorting.
  document.documentElement.dataset.viewerReady = 'true'
  window.sceneWeaverViewer = viewer
}

main().catch(error => {
  if (error.name === 'AbortError') return
  $('status').textContent = error.status === 404
    ? '找不到这个场景，可能已被删除。请返回作品集选择其他作品。'
    : error.status === 409
      ? '这个场景尚未准备好。请稍后重试，或返回作品集查看生成状态。'
      : '场景暂时未能加载，请检查连接后重试。若仍失败，请返回作品集重新打开。'
  $('btn-retry').hidden = error.status === 404
  $('navigation').disabled = true
  $('resolution').disabled = true
  document.documentElement.dataset.viewerError = error.message
})
