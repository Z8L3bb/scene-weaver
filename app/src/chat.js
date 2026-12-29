import { settingsExample } from './settings-example-choice.js'
import { loadProjectData } from './project-loader.js'
import { installMobileViewport } from './mobile-viewport.js'
installMobileViewport()
import brandMarkUrl from './assets/scene-weaver-mark.svg'
import { assistantCopy, assistantName } from './assistant-identity.js'
import { fetchJson, postJson } from './api-client.js'
import { readSubmission, rememberSubmission, forgetSubmission, uncertainSubmission } from './task-submission.js'
import { forgetProjectState, localRead, localWrite, localRemove, storageKey } from './local-state.js'
import { draftChanged, displayedImage, findVersion, isActive, selectResults, sourceRelation, versionLabel } from './workbench-state.js'
import { normalizeGeneration, settingsFromVersion, generationSummary, presets, aspects } from './generation-settings.js'
import { createImageCreation } from './image-creation.js'

const $ = id => document.getElementById(id)
const state = { apiBase: location.origin, jobId: '', project: null, prompt: '', negativePrompt: '', legacyEnglish: false, description: '', negativeZh: '', creative: null, option: '', history: [], selection: {}, restoring: false, revision: 0, followLatest: true, generation: normalizeGeneration() }
const pending = new Set(), executions = new Map()
let creatingInPreview = document.documentElement.classList.contains('spaces-mode')
let previewPreparing = false, portalSession = null
let workspace = null, previewOpening = null, previewHandoff = false
let recentJobs = [], trashItems = [], taskMessage = '', projectAction = null, actionRunning = false
let optionsSignature = '', nameEditing = false, nameSaving = false, nameProject = ''
let libraryEdit = null, libraryEditRunning = false
let imageCreation = null, hiddenImageKey = ''
let expansionVersion=''
const stages = { generating_image: '生成图片', generating_scene: '重建 3D', preparing_viewer: '准备查看资产', validating: '校验场景', image_ready: '图片已生成', ready: '场景就绪' }
const taskKey = (jobId = state.jobId, base = state.apiBase) => `${base}:${jobId}`
const key = suffix => storageKey(state.apiBase, suffix)
const api = (path, options = {}, base = state.apiBase) => fetchJson(base, path, options)
const currentTask = () => executions.get(taskKey())?.task
const busy = () => state.restoring || pending.has(taskKey()) || isActive(currentTask()) || Boolean(executions.get(taskKey())?.syncing)
const notify = text => addMessage('sys', text)
function libraryNotice(text, error = false) {
  $('library-notice').textContent = text; $('library-notice').hidden = !text
  $('library-notice').dataset.error = String(error)
}
function projectLocked(item) {
  const entry = executions.get(taskKey(item.job_id))
  return pending.has(taskKey(item.job_id)) || isActive(entry?.task) || isActive(item.task) || (state.jobId === item.job_id && state.restoring)
}
function updateProjectLocks() {
  for (const button of $('project-list').querySelectorAll('.project-delete,.project-rename,.project-favorite')) {
    const item = recentJobs.find(item => item.job_id === button.dataset.jobId)
    button.disabled = batchRunning || !item || projectLocked(item)
    button.title = button.disabled ? '项目正在处理，完成后可以修改' : button.classList.contains('project-favorite') ? (item.favorite?'取消收藏':'收藏到我的作品') : button.classList.contains('project-rename') ? '重命名' : '删除，可从回收站恢复'
  }
  for (const button of $('trash-list').querySelectorAll('button')) button.disabled = batchRunning || pending.has(taskKey(button.dataset.jobId))
}
function assistantText(content) {
  return assistantCopy(content).replace(/```json\s*(\{[\s\S]*?\})\s*```/g, (block, json) => {
    try { return ['prompt', 'description_zh'].some(key => typeof JSON.parse(json)[key] === 'string') ? '方案已记录，你可以补充想法或直接生成。' : block } catch { return block }
  })
}
function addMessage(who, text, options = {}) {
  const row = document.createElement('div'); row.className = `msg ${who}${options.failed ? ' failed' : ''}${options.welcome ? ' welcome' : ''}`
  const label = document.createElement('div'); label.className = 'who'; label.textContent = who === 'user' ? '你' : assistantName
  if (who === 'agent') { const avatar = document.createElement('img'); avatar.src = brandMarkUrl; avatar.alt = ''; avatar.className = 'assistant-avatar'; label.prepend(avatar) }
  const bubble = document.createElement('div'); bubble.className = 'bubble'; bubble.textContent = who === 'user' ? text : assistantText(text)
  row.append(label, bubble)
  if (options.question) { const question = document.createElement('p'); question.className = 'past-question'; question.textContent = assistantCopy(options.question); bubble.appendChild(question) }
  if (options.suggestions?.length) {
    const choices = document.createElement('div'); choices.className = 'past-suggestions'
    for (const option of options.suggestions) { const title = document.createElement('span'); title.textContent = assistantCopy(option.title); choices.appendChild(title) }
    bubble.appendChild(choices)
  }
  if (options.spinner) { const spin = document.createElement('span'); spin.className = 'spin'; bubble.prepend(spin, ' ') }
  $('chat').appendChild(row); $('chat-scroll').scrollTop = $('chat-scroll').scrollHeight
  return row
}
function renderHistory() {
  $('chat').replaceChildren()
  const lastAssistant = state.history.findLastIndex(message => message.role === 'assistant')
  state.history.forEach((message, index) => {
    if (!['user', 'assistant'].includes(message.role)) return
    addMessage(message.role === 'user' ? 'user' : 'agent', message.content, index === lastAssistant ? {} : { question: message.question, suggestions: message.options })
  })
  if (!state.history.length) addMessage('agent', '想走进哪一段文字里的世界？\n贴入课文，或说说你想象中的场景。', { welcome: true })
}
function resultMessage(text, versionId) {
  const row = addMessage('sys', text), button = document.createElement('button')
  button.className = 'result-link'; button.textContent = '在画布中查看 →'
  button.onclick = () => selectVersion(versionId)
  row.querySelector('.bubble').appendChild(button)
}
function saveDraft() {
  if (!state.jobId || state.restoring) return
  localWrite(key(`draft:${state.jobId}`), { schema_version: 2, description_zh: state.description, negative_zh: state.negativeZh, prompt: state.prompt, negative_prompt: state.negativePrompt, legacy_english: state.legacyEnglish, message: $('msg-input').value, option_id: state.option, creative_revision: state.creative?.revision, generation: state.generation })
}
const settingsExampleUrls=import.meta.glob('./assets/settings-examples/*.webp',{eager:true,query:'?url',import:'default'})
let exampleVariation=1
$('generation-scene-reference').onload=()=>{$('example-loading').hidden=true;$('generation-scene-reference').hidden=false}
$('generation-scene-reference').onerror=()=>{$('example-loading').hidden=false;$('example-loading').textContent='样例加载失败，请关闭后重新打开设置。'}
$('btn-example-zoom').onclick=()=>{
  const zoom=$('btn-example-zoom').getAttribute('aria-pressed')!=='true'
  $('btn-example-zoom').setAttribute('aria-pressed',String(zoom));$('btn-example-zoom').textContent=zoom?'查看全图':'局部放大'
  $('generation-frame').classList.toggle('example-zoom',zoom)
}
$('btn-example-variation').onclick=()=>{exampleVariation++;paintGenerationSettings()}
function paintGenerationSettings() {
  const settings = state.generation
  $('btn-creative-settings').textContent = `生成设置 · ${generationSummary(settings)}`
  $('btn-creative-settings').disabled = state.restoring || !state.project
  $('btn-generation-settings').disabled = state.restoring || !state.project
  for (const group of $('generation-dialog').querySelectorAll('[data-generation-field]')) {
    for (const button of group.querySelectorAll('button')) button.setAttribute('aria-pressed', String(settings[group.dataset.generationField] === button.dataset.value))
  }
  $('generation-preset-help').textContent = presets[settings.preset].hint
  $('generation-aspect-help').textContent = `${aspects[settings.aspect].hint} · ${aspects[settings.aspect].size.join(' × ')} 像素`
  const [width,height]=aspects[settings.aspect].size
  $('generation-preview-label').textContent = `${width} × ${height}`
  $('generation-frame').style.aspectRatio=`${width} / ${height}`
  $('generation-frame').style.setProperty('--example-aspect',String(width/height))
  const sample=settingsExample(settings,exampleVariation),reference=$('generation-scene-reference')
  const referenceUrl=settingsExampleUrls[`./assets/settings-examples/${sample.id}.webp`]
  if(referenceUrl&&reference.dataset.source!==referenceUrl){reference.dataset.source=referenceUrl;reference.hidden=true;$('example-loading').hidden=false;$('example-loading').textContent='正在加载实际生成样例…';reference.src=referenceUrl}
  if(!referenceUrl){reference.hidden=true;$('example-loading').hidden=false;$('example-loading').textContent='此设置的样例暂不可用。'}
  $('generation-preview-source').textContent=`${sample.steps} 步 · 示例种子 ${sample.seed}`
  $('btn-example-variation').hidden=settings.seed_mode==='fixed'
  $('generation-summary').textContent=generationSummary(settings)
  $('generation-seed-help').textContent = settings.seed_mode === 'random' ? '每次使用不同的随机起点，探索新的构图。' : `固定种子 ${settings.seed}。相同设置便于比较调整，但不保证生成结果完全一致。`

}
function openGenerationSettings() { closeTools();$('more-aspects').open=state.generation.aspect==='wide';paintGenerationSettings(); $('generation-dialog').showModal() }
$('btn-creative-settings').onclick = openGenerationSettings
$('btn-generation-settings').onclick = openGenerationSettings
$('btn-generation-done').onclick = () => $('generation-dialog').close()
for (const group of $('generation-dialog').querySelectorAll('[data-generation-field]')) {
  for (const button of group.querySelectorAll('button')) button.onclick = () => {
    const selectedSeed = group.dataset.generationField === 'seed_mode' && button.dataset.value === 'fixed' ? displayedImage(state.project, state.selection)?.params?.seed : state.generation.seed
    state.generation = normalizeGeneration({ ...state.generation, seed: Number.isInteger(selectedSeed) ? selectedSeed : state.generation.seed, [group.dataset.generationField]: button.dataset.value })
    saveDraft(); paintGenerationSettings()
  }
}
$('btn-reuse-generation').onclick = () => {
  const image = displayedImage(state.project, state.selection)
  if (!image?.image_ready || !Number.isInteger(image.params?.seed)) return
  state.generation = settingsFromVersion(image); saveDraft(); openGenerationSettings()
}
function remember() {
  if(previewPreparing)return
  if (!state.project) return
  if (creatingInPreview) {
    localWrite(key('preview-draft'), state.jobId)
    history.replaceState(null, '', `/chat?intro=0&draft=${encodeURIComponent(state.jobId)}`)
    return
  }
  localWrite(key('active-project'), state.jobId)
  localWrite(key(`selection:${state.jobId}`), state.selection)
  const params = new URLSearchParams({ job: state.jobId })
  const selected = state.selection.mode === 'image' ? state.selection.imageVersion : state.selection.sceneVersion
  if (selected) { params.set('version', selected); params.set('view', state.selection.mode) }
  history.replaceState(null, '', `/chat?${params}`)
}
function paintCreative(locked) {
  const creative = state.creative, options = creative?.options || []
  const signature = `${state.jobId}:${creative?.revision}:${options.map(option => option.id).join(',')}`
  if (signature !== optionsSignature) {
    optionsSignature = signature
    const draft = localRead(key(`draft:${state.jobId}`))
    state.option = draft?.creative_revision === creative?.revision && options.some(option => option.id === draft?.option_id) ? draft.option_id : ''
    $('design-options').replaceChildren()
    for (const [index, option] of options.entries()) {
      const label = document.createElement('button'); label.type = 'button'; label.className = 'design-option'; label.dataset.optionId = option.id
      label.onclick = () => { state.option = state.option === option.id ? '' : option.id; saveDraft(); paint() }
      const copy = document.createElement('span'), title = document.createElement('strong'), detail = document.createElement('small'), number = document.createElement('span')
      number.className = 'design-option-number'; number.textContent = String(index + 1).padStart(2, '0'); number.setAttribute('aria-hidden', 'true')
      title.textContent = assistantCopy(option.title); detail.textContent = assistantCopy(option.description); copy.append(title, detail); label.append(number, copy); $('design-options').appendChild(label)
    }
  }
  $('creative-panel').hidden = !options.length
  $('design-question').textContent = assistantCopy(creative?.question)
  for (const button of $('design-options').querySelectorAll('button')) { button.disabled = locked; button.setAttribute('aria-pressed', String(button.dataset.optionId === state.option)) }
  const hasSupplement = Boolean($('msg-input').value.trim())
  const followup = Boolean(state.description || state.legacyEnglish || state.history.length || $('chat').querySelector('.msg.user'))
  $('composer').dataset.mode = followup ? 'followup' : 'initial'
  $('composer').hidden = pending.has(taskKey()) || isActive(currentTask())
  document.querySelector('.creative-actions').hidden = !followup
  $('btn-send').hidden = followup
  $('msg-input').placeholder = followup ? '也可以补充你的想法，或告诉我这些都不太像…' : '贴入一段课文，或描述你想探索的场景…'
  $('btn-adopt').textContent = state.option ? '采用建议' : hasSupplement ? '发送补充' : '采用建议'
  $('btn-adopt').disabled = locked || !state.project || (!state.option && !hasSupplement)
  const hasInput = Boolean(state.description.trim() || $('msg-input').value.trim() || (state.legacyEnglish && state.prompt.trim()))
  $('btn-direct').disabled = locked || !state.project || !hasInput
}
function setPanels(left, right, persist = true) {
  const wasLeftOpen = $('app').dataset.leftOpen === 'true'
  const wasRightOpen = $('assistant').open
  if (right) left = false
  if (left || right) closeTools()
  $('app').dataset.leftOpen = String(left); $('app').dataset.rightOpen = String(right)
  $('toggle-projects').setAttribute('aria-expanded', String(left)); $('toggle-assistant').setAttribute('aria-expanded', String(right))
  $('conversation-dock').setAttribute('aria-expanded', String(right))
  $('panel-backdrop').hidden = !left
  const docked = !document.documentElement.classList.contains('spaces-mode') && matchMedia('(min-width: 1100px)').matches
  if (right && $('assistant').open && $('assistant').dataset.docked !== String(docked)) $('assistant').close()
  $('assistant').dataset.docked = String(docked)
  $('assistant').setAttribute('aria-modal', String(!docked))
  if (right && !$('assistant').open) { if (docked) $('assistant').show(); else $('assistant').showModal() }
  else if (!right && $('assistant').open) { saveDraft(); $('assistant').close() }
  if (right && !wasRightOpen) requestAnimationFrame(() => { $('chat-scroll').scrollTop = $('chat-scroll').scrollHeight })
  if (creatingInPreview) localWrite(key('preview-dialog-open'), right)
  if (left && !wasLeftOpen) $('project-search').focus({ preventScroll: true })
}
function initPanels() {
  setPanels(false, false, false)
}
function closeTools() {
  if ($('workbench-tools').matches(':popover-open')) $('workbench-tools').hidePopover()
}
$('workbench-tools').addEventListener('toggle', event => {
  $('toggle-tools').setAttribute('aria-expanded', String(event.newState === 'open'))
  if (event.newState === 'open') setPanels(false, false, false)
})
$('toggle-projects').onclick = () => setPanels($('app').dataset.leftOpen !== 'true', false)
$('toggle-assistant').onclick = () => focusAssistant()
$('panel-backdrop').onclick = () => setPanels(false, false)
$('close-projects').onclick = () => { setPanels(false, false); $('toggle-projects').focus() }
window.addEventListener('resize', () => setPanels($('app').dataset.leftOpen === 'true', $('app').dataset.rightOpen === 'true', false))
window.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('panel-backdrop').hidden && !document.querySelector('dialog[open]')) $('close-projects').click() })
$('sidebar').addEventListener('keydown', event => {
  if (event.key !== 'Tab' || document.querySelector('dialog[open]')) return
  const controls = [...$('sidebar').querySelectorAll('button:not(:disabled),input:not(:disabled),summary,a[href]')].filter(element => element.checkVisibility())
  const first = controls[0], last = controls.at(-1)
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
})
async function focusAssistant() {
  if (!state.project && !state.restoring) await newJob()
  if (!state.project || state.restoring) return
  setPanels(false, true)
  $('msg-input').focus({ preventScroll: true })
}
$('btn-start').onclick = focusAssistant
$('conversation-dock').onclick = focusAssistant
$('assistant-close').onclick = () => { setPanels(false, false); (creatingInPreview ? document.querySelector('.spaces-create') : $('conversation-dock'))?.focus({ preventScroll: true }) }
window.addEventListener('keydown', event => {
  if (!event.defaultPrevented && event.key === 'Escape' && $('assistant').open && $('assistant').dataset.docked === 'true' && !document.querySelector('dialog:modal')) $('assistant-close').click()
})
$('assistant').oncancel = event => { event.preventDefault(); $('assistant-close').click() }
$('assistant').onclose = () => { if (!$('assistant').open) { $('app').dataset.rightOpen = 'false'; $('toggle-assistant').setAttribute('aria-expanded', 'false'); $('conversation-dock').setAttribute('aria-expanded', 'false') } }
let backdropDown = false
const outsideAssistant = event => { const rect = $('assistant').getBoundingClientRect(); return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom }
$('assistant').addEventListener('pointerdown', event => { backdropDown = event.target === $('assistant') && outsideAssistant(event) })
$('assistant').addEventListener('click', event => { if (backdropDown && event.target === $('assistant') && outsideAssistant(event)) $('assistant-close').click(); backdropDown = false })
$('btn-settings').onclick = () => { closeTools(); $('settings-dialog').showModal() }
$('btn-project-name').onclick = () => { if (state.project) openLibraryRename(state.project) }

let cloningProject = false
$('btn-clone-project').onclick = async () => {
  if (cloningProject || state.project?.permissions?.write !== false) return
  const button = $('btn-clone-project'), label = button.querySelector('span'), feedback = $('tools-feedback')
  cloningProject = true; button.disabled = true; label.textContent = '正在复制…'; feedback.hidden = true
  try {
    const copy = await api(`/jobs/${encodeURIComponent(state.jobId)}/clone`, { ...postJson({}), timeoutMs: 120000 })
    location.assign(`/chat?job=${encodeURIComponent(copy.job_id)}`)
  } catch (error) {
    feedback.textContent = error.message; feedback.hidden = false
  } finally {
    cloningProject = false; button.disabled = false; label.textContent = '复制后创作'
  }
}
function paintReadonly(project) {
  const button = $('btn-clone-project')
  button.hidden = project?.permissions?.write !== false
  button.disabled = cloningProject || state.restoring
}
function paint() {
  paintGenerationSettings()
  const project = state.project, task = currentTask(), locked = busy() || project?.permissions?.write===false
  $('app').dataset.view = displayedImage(project, state.selection)?.image_ready || findVersion(project, state.selection.sceneVersion)?.scene_ready ? state.selection.mode : 'empty'
  $('app').dataset.taskActive = String(Boolean(isActive(task)))
  document.querySelector('.scene-instructions').hidden = $('app').dataset.view !== 'scene'
  const generating = creatingInPreview && isActive(task), failed = creatingInPreview && task?.status === 'failed'
  $('assistant-generation').hidden = !(generating || failed)
  $('assistant-generation-text').textContent = generating ? task.phase === 'compiling_prompt' ? '正在整理生成方案，请稍候…' : task.status === 'queued' ? `图片正在排队${task.queue_position ? ` · 第 ${task.queue_position} 位` : ''}，生成成功后进入工作台。` : `图片正在生成 · ${Math.round(task.elapsed_sec || 0)} 秒，完成后进入工作台。` : failed ? task.error?.message || '图片生成失败，想法已保留，可以重试。' : ''
  $('assistant-retry').hidden = !failed
  $('assistant-retry').disabled = locked
  $('conversation-dock').disabled = state.restoring
  $('assistant-project').textContent = project?.name || '新创作'
  $('assistant-name-toggle').disabled = locked || !project
  $('assistant-name-input').disabled = locked || !project
  if (nameEditing && nameProject !== state.jobId) cancelNameEdit()
  $('agent-status').hidden = !pending.has(taskKey())
  if (pending.has(taskKey())) $('agent-status').textContent = nameSaving ? '正在保存名称…' : '成景助手正在想…'
  $('dock-context').textContent = !project ? '从一句描述开始，创造你的下一处空间' : pending.has(taskKey()) ? '成景助手正在整理，点击查看对话' : isActive(task) ? '场景正在生成，点击查看或补充想法' : '继续当前项目，或从「新创作」开始'
  $('btn-new').disabled = state.restoring
  $('assistant-new').disabled = state.restoring
  $('btn-project-name').disabled = locked || !project
  $('msg-input').disabled = locked || !project
  $('btn-start').disabled = state.restoring
  $('btn-start').textContent = project ? '开始描述 →' : '新建项目'
  $('btn-send').disabled = locked || !project
  $('api-base').disabled = state.restoring || pending.size > 0 || [...executions.values()].some(entry => isActive(entry.task))
  for (const id of ['btn-rename', 'btn-delete']) $(id).disabled = locked || !project
  paintCreative(locked)
  $('btn-primary').disabled = locked || !project
  $('btn-select-source').disabled = locked || !project
  $('project-title').textContent = project?.name || (state.restoring ? '正在打开项目…' : '项目未打开')
  const taskStatus = isActive(task) ? task.status : task?.status === 'failed' ? 'failed' : project?.scene_ready || project?.image_ready ? 'ready' : 'draft'
  $('project-status').dataset.status = taskStatus
  $('project-status').textContent = state.restoring ? '正在恢复' : !project ? '没有项目' : pending.has(taskKey()) ? '正在处理' : isActive(task) ? task.status === 'queued' ? '排队中' : stages[task.stage] || '执行中' : task?.status === 'failed' ? '最近执行失败' : project?.scene_ready ? '场景已就绪' : project?.image_ready ? '图片已生成' : '草稿'
  $('task-dot').dataset.status = taskStatus
  let status = taskMessage || '告诉成景助手你的想法，或直接生成第一张图片'
  if (isActive(task)) status = task.status === 'queued' ? `排队中${task.queue_position ? ` · 第 ${task.queue_position} 位` : ''}，可以切换项目` : `${task.phase === 'compiling_prompt' ? '正在准备生成' : stages[task.stage] || '执行中'}${task.phase === 'waiting_gpu' ? ' · 等待 GPU' : ''} · 已运行 ${Math.round(task.elapsed_sec || 0)} 秒，可以切换项目`
  else if (task?.status === 'failed') status = task.error?.message || '执行失败，已有成功结果已保留'
  else if (!taskMessage && project?.scene_ready) status = '结果已保存 · 可以切换版本或继续调整'
  else if (!taskMessage && project?.image_ready) status = '图片已保存 · 确认所选图片后重建 3D'
  const connectionMessage = executions.get(taskKey())?.connectionMessage
  $('task-text').textContent = connectionMessage || status
  $('task-strip').hidden = !isActive(task) && task?.status !== 'failed' && !taskMessage && !connectionMessage
  $('btn-retry').hidden = task?.status !== 'failed' || !task.task_id
  $('btn-retry').disabled = locked
  $('btn-error-details').hidden = !task?.error?.details
  $('error-details').textContent = task?.error?.details || ''
  updateProjectLocks()
  paintToolVersions(project,locked)
  paintReadonly(project)
  if (!project) {
    $('btn-open-expansion').hidden=true
    for (const mode of ['image', 'scene']) { $(`tab-${mode}`).disabled = true; $(`tab-${mode}`).setAttribute('aria-selected', 'false') }
    $('version-select').replaceChildren(new Option(state.restoring ? '正在恢复项目…' : '尚无生成结果', ''))
    $('result-kind').textContent = '开始创作'; $('result-title').textContent = state.restoring ? '正在打开项目…' : '从一个想法开始'
    $('result-meta').textContent = '图片与 3D 会显示在这里'
    for (const id of ['result-notice', 'draft-notice', 'btn-select-source', 'btn-view-source', 'download-result', 'image-parameters', 'btn-regenerate','image-expansion']) $(id).hidden = true
    $('btn-primary').textContent = '生成图片'; return
  }
  const selection = state.selection, image = displayedImage(project, selection), scene = findVersion(project, selection.sceneVersion)
  paintExpansion(image,locked)
  const source = findVersion(project, scene?.source_image_version)
  for (const mode of ['image', 'scene']) {
    $(`tab-${mode}`).disabled = mode === 'scene' ? !scene?.scene_ready : !selection.imageVersion
    $(`tab-${mode}`).setAttribute('aria-selected', String(mode === selection.mode))
    $(`tab-${mode}`).tabIndex = mode === selection.mode ? 0 : -1
  }
  const chosen = selection.mode === 'scene' ? scene : image
  const params = image?.params || {}
  $('image-parameters').hidden = !image?.image_ready || !Number.isInteger(params.seed)
  $('image-parameter-text').textContent = `${params.width} × ${params.height} · ${params.steps} 步 · CFG ${params.guidance_scale} · 种子 ${params.seed}${params.oom_fallback ? ' · 实际尺寸已降级' : ''}${params.memory_fallback ? ' · 使用省显存模式' : ''}`
  $('btn-reuse-generation').disabled = locked
  $('btn-regenerate').hidden = !image?.image_ready
  $('btn-regenerate').disabled = locked || !(state.description.trim() || (state.legacyEnglish && state.prompt.trim()))
  $('result-kind').textContent = selection.mode === 'scene' ? '3D 场景' : selection.mode === 'source' ? '重建所用源图' : '生成图片'
  $('result-title').textContent = chosen ? project.name : '从一个想法开始'
  $('result-meta').textContent = chosen ? `${new Date(chosen.created_at).toLocaleString()}${selection.mode === 'scene' && source ? ` · 源图：${versionLabel(project, source.version_id)}` : project.confirmed_image_version === chosen.version_id ? ' · 已确认源图' : ''}` : '图片与 3D 会显示在这里'
  const relation = scene && sourceRelation(project, scene.version_id)
  const needsSourceNotice = scene && (scene.source_association === 'legacy_unverified' || scene.source_image_version !== project.current_image_version)
  const showRelation = relation && needsSourceNotice && (selection.mode !== 'image' || project.scene_stale)
  $('result-notice').hidden = !showRelation
  $('result-notice').textContent = relation || ''
  $('draft-notice').hidden = !draftChanged(project, state.description || state.prompt, state.description ? state.negativeZh : state.negativePrompt, state.description ? 'zh' : 'en')
  $('btn-select-source').hidden = true // Version adoption is explicit in history; avoid a duplicate source-changing action.
  $('btn-view-source').hidden = selection.mode !== 'scene' || !source?.image_ready || source.version_id === selection.imageVersion
  $('independent-viewer').hidden = selection.mode !== 'scene' || !scene?.scene_ready
  $('render-size').hidden = selection.mode !== 'scene'
  const downloadable = selection.mode === 'scene' ? scene?.scene_url : image?.image_url
  $('download-result').hidden = !downloadable
  if (downloadable) { $('download-result').href = state.apiBase + downloadable; $('download-result').download = selection.mode === 'scene' ? 'scene.ply' : 'image.png'; $('download-result').querySelector('[data-button-label]').textContent = selection.mode === 'scene' ? '下载 3D 文件（PLY）' : '下载原图（PNG）' }
  $('btn-primary').textContent = isActive(task) ? task.operation==='expand' ? '正在扩展画面…' : stages[task.stage] || '生成中…' : selection.mode === 'scene' ? '生成新图片' : image?.image_ready ? '确认图片，生成 3D' : '生成图片'
  if ((selection.mode === 'scene' || !image?.image_ready) && !(state.description.trim() || $('msg-input').value.trim() || (state.legacyEnglish && state.prompt.trim()))) $('btn-primary').disabled = true
  if (!imageCreation?.active) workspace?.render(project, selection, state.apiBase, state.jobId, task, state.followLatest)
  syncImageCreation(task)
}

function startImageCreation(resume = false) {
  if (imageCreation?.active) return imageCreation
  const jobId = state.jobId, base = state.apiBase, sourceKey = taskKey()
  const chosen = state.creative?.options?.find(option => option.id === state.option)
  const draftText = [$('msg-input').value, chosen?.title, chosen?.description, state.description || state.prompt].filter(Boolean).join('，')
  imageCreation = createImageCreation({ base, jobId, generation: state.generation, draftText, resume,
    closeAssistant: () => setPanels(false, false),
    onFinal: () => { if (taskKey() === sourceKey && state.project) workspace?.render(state.project, state.selection, base, jobId, currentTask(), state.followLatest) },
    onClose: () => { hiddenImageKey = sourceKey; imageCreation = null; paint() },
    onComplete: () => {
      imageCreation = null
      if (taskKey() === sourceKey) { if (!enterAfterPreviewImage(state.project, currentTask())) paint() }
    },
    onFailure: () => { imageCreation = null; if (taskKey() === sourceKey) { setPanels(false, true); paint() } },
  })
  return imageCreation
}
function syncImageCreation(task) {
  if (imageCreation?.active && task?.operation === 'image') {
    if (isActive(task) || imageCreation.taskId === task.task_id) imageCreation.setTask(task)
    return
  }
  if (isActive(task) && task.operation === 'image' && task.version_id && hiddenImageKey !== taskKey()) startImageCreation(true)?.setTask(task)
}
function applyProject(project, preference = null) {
  state.project = project
  const image = findVersion(project, project.current_image_version)
  if (image?.prompt) { state.prompt = image.prompt; state.negativePrompt = image.negative_prompt || '' }
  state.selection = selectResults(project, preference || state.selection)
  // Older comparison links still open their bound image in the two-view layout.
  if (state.selection.mode === 'source') state.selection = selectResults(project, { ...state.selection, imageVersion: displayedImage(project, state.selection)?.version_id, mode: 'image' })
  $('project-name').value = project.name
  $('project-detail').textContent = `${project.versions.length} 个结果版本${project.scene_stale ? ' · 已有场景来自之前的源图' : ''}`
  const select = $('version-select'); select.replaceChildren(new Option(project.versions.length ? '结果历史' : '尚无生成结果', ''))
  for (const version of [...project.versions].reverse()) {
    const status = { queued: '排队', running: '执行中', failed: '失败', succeeded: '完成' }[version.status] || version.status
    select.appendChild(new Option(`${versionLabel(project, version.version_id)} · ${status}`, version.version_id))
  }
  select.value = state.selection.mode === 'image' ? state.selection.imageVersion || '' : state.selection.sceneVersion || ''
  remember(); paint()
}
function selectVersion(versionId) {
  const version = findVersion(state.project, versionId)
  if (!version) return
  if (version.scene_ready) state.selection = selectResults(state.project, { ...state.selection, sceneVersion: versionId, mode: 'scene' })
  else if (version.image_ready) state.selection = selectResults(state.project, { ...state.selection, imageVersion: versionId, mode: 'image' })
  else { notify('此版本尚无可用结果，当前画面已保留。'); return }
  state.followLatest = false; applyProject(state.project)
}
function paintToolVersions(project,locked){
  const list=$('version-list');list.replaceChildren()
  $('version-history').hidden=!project?.versions?.length
  $('creation-tools').hidden=!project
  document.querySelector('.scene-instructions').hidden=state.selection.mode!=='scene'||!project?.scene_ready
  const selectedId=state.selection.mode==='scene'?state.selection.sceneVersion:state.selection.imageVersion
  const chosen=findVersion(project,selectedId)
  const currentId=state.selection.mode==='scene'?project?.current_scene_version:project?.current_image_version
  const isCurrent=selectedId===currentId && !(state.selection.mode==='scene'&&project?.scene_stale)
  $('btn-use-version').hidden=!chosen||isCurrent||!(chosen.scene_ready||chosen.image_ready)
  $('btn-use-version').disabled=locked
  $('btn-current-version').hidden=!chosen||isCurrent
  $('version-context').textContent=!chosen?'':isCurrent?'正在查看当前使用版本。':state.selection.mode==='scene'?'使用此场景会同时恢复其源图；收藏作品的首页展示也会随之更新。':'使用此图片会更新作品源图；若与现有 3D 不匹配，收藏作品将暂时退出首页，直到重新生成或切回原图。'
  for(const version of [...(project?.versions||[])].reverse()){
    const button=document.createElement('button');button.type='button';button.className='version-entry';button.dataset.versionId=version.version_id
    button.setAttribute('aria-pressed',String(version.version_id===selectedId))
    button.disabled=!(version.scene_ready||version.image_ready)
    const source=findVersion(project,version.source_image_version),url=version.thumbnail_url||source?.thumbnail_url
    if(url){const img=document.createElement('img');img.src=state.apiBase+url;img.alt='';img.loading='lazy';button.append(img)}
    const text=document.createElement('span'),label=document.createElement('strong'),meta=document.createElement('small')
    label.textContent=versionLabel(project,version.version_id)
    const used=version.version_id===(version.scene_ready?project.current_scene_version:project.current_image_version)
    const status={queued:'排队中',running:'生成中',failed:'生成失败'}[version.status]
    meta.textContent=[version.version_id===selectedId?'正在查看':'',used?'当前使用':'',status||new Date(version.created_at).toLocaleString(),version.scene_ready&&source?'源图：'+versionLabel(project,source.version_id):''].filter(Boolean).join(' · ')
    text.append(label,meta);button.append(text);button.onclick=()=>{selectVersion(version.version_id);list.querySelector('[aria-pressed="true"]')?.focus()};list.append(button)
  }
}
$('btn-use-version').onclick=async()=>{
  if(busy())return
  const scene=state.selection.mode==='scene'
  const id=scene?state.selection.sceneVersion:state.selection.imageVersion
  try { const saved=await editProject(scene?{scene_version:id}:{image_version:id});if(saved){libraryChanged();notify('已使用此版本，原有历史仍保留。')} }
  catch(error){notify(error.message)}
}
$('btn-current-version').onclick=()=>{
  const id=state.selection.mode==='scene'?state.project?.current_scene_version:state.project?.current_image_version
  if(id)selectVersion(id)
}
$('version-select').onchange = e => selectVersion(e.target.value)
$('btn-view-source').onclick = () => {
  const scene = findVersion(state.project, state.selection.sceneVersion)
  const image = findVersion(state.project, scene?.source_image_version)
  if (!image?.image_ready) return
  state.selection = selectResults(state.project, { ...state.selection, imageVersion: image.version_id, mode: 'image' })
  state.followLatest = false; applyProject(state.project); closeTools()
}
for (const button of document.querySelectorAll('.view-tabs [data-mode]')) button.onclick = () => { state.selection = selectResults(state.project, { ...state.selection, mode: button.dataset.mode }); applyProject(state.project) }
document.querySelector('.view-tabs').onkeydown = e => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
  const buttons = [...document.querySelectorAll('.view-tabs [data-mode]')].filter(button => !button.disabled)
  if (!buttons.length) return
  const index = buttons.indexOf(document.activeElement)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + (e.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length
  e.preventDefault(); buttons[next].click(); buttons[next].focus()
}
$('btn-error-details').onclick = () => $('error-dialog').showModal()

function beginProject(jobId = '') {
  imageCreation?.dispose(); imageCreation = null
  closeTools()
  if ($('generation-dialog').open) $('generation-dialog').close()
  if ($('expansion-dialog').open) $('expansion-dialog').close()
  saveDraft(); state.revision++; state.restoring = true; workspace?.clear()
  state.project = null; state.jobId = jobId; state.prompt = ''; state.negativePrompt = ''; state.legacyEnglish = false; state.description = ''; state.negativeZh = ''; state.creative = null; state.option = ''; state.history = []; state.selection = {}; state.followLatest = true; state.generation = normalizeGeneration(); taskMessage = ''
  $('chat').replaceChildren(); $('msg-input').value = ''; $('job-id').value = jobId; paint()
  return state.revision
}
async function newJob() {
  libraryNotice('')
  const revision = beginProject(), base = state.apiBase
  try {
    const project = await api('/projects', postJson({}), base)
    if (revision !== state.revision) return
    state.jobId = project.job_id; $('job-id').value = state.jobId
    applyProject(project); renderHistory(); refreshRecentJobs()
  } catch (error) { if (revision === state.revision) notify(`创建项目失败：${error.message}`) }
  finally { if (revision === state.revision) { state.restoring = false; paint() } }
}
function clearProject(message = '点击新项目开始创作，或从回收站恢复项目') {
  const previousId = state.jobId
  beginProject()
  if (localRead(key('active-project')) === previousId) localRemove(key('active-project'))
  $('project-name').value = ''; $('project-detail').textContent = ''
  state.restoring = false; taskMessage = message
  if (creatingInPreview) { localRemove(key('preview-draft')); localRemove(key('preview-dialog-open')) }
  if(!previewPreparing)history.replaceState(null, '', creatingInPreview ? '/chat?intro=0' : '/chat')
  paint()
  return state.revision
}
async function loadExistingJob(jobId, urlSelection = null) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(jobId)) { notify('请输入有效项目 ID。'); return }
  const revision = beginProject(jobId), base = state.apiBase
  try {
    const { saved, prompt } = await loadProjectData(api, jobId, base)
    if (revision !== state.revision) return
    const draft = localRead(storageKey(base, `draft:${jobId}`))
    state.generation = normalizeGeneration(draft?.generation || saved.generation_settings)
    state.prompt = draft?.prompt ?? prompt.prompt ?? ''; state.negativePrompt = draft?.negative_prompt ?? prompt.negative_prompt ?? ''
    state.creative = saved.creative || prompt.creative || null
    state.description = draft?.description_zh ?? prompt.description_zh ?? state.creative?.description_zh ?? ''
    state.negativeZh = draft?.negative_zh ?? prompt.negative_zh ?? state.creative?.negative_zh ?? ''
    state.legacyEnglish = !state.description && !Object.hasOwn(prompt, 'description_zh') && !state.creative?.description_zh && Boolean(state.prompt) && (draft?.legacy_english === true || draft?.schema_version !== 2)
    $('msg-input').value = draft?.message || ''
    state.history = Array.isArray(saved.chat_history) ? saved.chat_history : []
    renderHistory()
    const preference = urlSelection || localRead(storageKey(base, `selection:${jobId}`), {})
    state.followLatest = !((preference.imageVersion && preference.imageVersion !== saved.current_image_version) || (preference.sceneVersion && preference.sceneVersion !== saved.current_scene_version))
    if (saved.task) { const entry = executions.get(taskKey(jobId, base)); if (!entry || !isActive(entry.task)) executions.set(taskKey(jobId, base), { task: saved.task, base }) }
    applyProject(saved, preference)
    const submission = readSubmission(base, jobId)
    if (submission) resumeSubmission(submission, base)
    else if (isActive(saved.task)) observeExecution(saved.task, base)
    $('agent-status').textContent = '描述想法，继续调整'; refreshRecentJobs()
  } catch (error) {
    if (revision === state.revision) {
      if (error.status === 404) {
        const message = '项目不存在或已删除，可从回收站恢复或选择其他项目。'
        clearProject(message); libraryNotice(message, true); refreshRecentJobs(); refreshTrash()
      } else { notify(`打开项目失败：${error.message}`); taskMessage = '可在项目列表重试，或新建项目继续' }
    }
  }
  finally { if (revision === state.revision) { state.restoring = false; paint() } }
}
async function startNewCreation() { if (state.restoring) return; await newJob(); if (state.project) focusAssistant() }
$('btn-new').onclick = () => { $('project-search').value = ''; libraryNotice(''); startNewCreation() }
$('assistant-new').onclick = startNewCreation
$('btn-open').onclick = () => { $('settings-dialog').close(); loadExistingJob($('job-id').value.trim()) }
$('recent-jobs').onchange = e => { if (e.target.value) { $('settings-dialog').close(); loadExistingJob(e.target.value) } }

async function refreshProject(jobId, base, preference = null) {
  const revision = state.revision
  const saved = await api(`/jobs/${jobId}/state`, {}, base)
  if (state.jobId === jobId && state.apiBase === base && state.revision === revision) applyProject(saved, preference)
  return saved
}
// Selection belongs to the library, independently of the currently open project.
const projectSelection=new Set(),trashSelection=new Set()
let projectBatch=false,trashBatch=false,batchRunning=false,projectOrdering=false,orderSaving=false
function visibleLibraryJobs(){
  const query=$('project-search').value.trim().toLowerCase()
  const ordered=projectOrdering?[...recentJobs].sort((a,b)=>(a.showcase_position||Infinity)-(b.showcase_position||Infinity)):recentJobs
  return ordered.filter(item=>(!$('project-favorites-only').checked||item.favorite)&&[item.name,item.prompt,item.description_zh].filter(Boolean).join(' ').toLowerCase().includes(query))
}
$('project-order-toggle').onclick=()=>{
  if(orderSaving||batchRunning)return
  projectOrdering=!projectOrdering;projectBatch=false;projectSelection.clear()
  $('project-order-toggle').setAttribute('aria-pressed',String(projectOrdering))
  $('project-order-toggle').textContent=projectOrdering?'完成排序':'首页排序'
  $('project-favorites-only').checked=projectOrdering;$('project-favorites-only').disabled=projectOrdering
  $('project-search').value='';$('project-search').disabled=projectOrdering
  renderProjects()
}
async function moveShowcase(item,direction){
  if(orderSaving||batchRunning)return
  const favorites=recentJobs.filter(x=>x.favorite).sort((a,b)=>a.showcase_position-b.showcase_position)
  const index=favorites.findIndex(x=>x.job_id===item.job_id),next=index+direction
  if(index<0||next<0||next>=favorites.length)return
  ;[favorites[index],favorites[next]]=[favorites[next],favorites[index]]
  const base=state.apiBase;orderSaving=true;renderProjects()
  try{
    await api('/projects/showcase-order',postJson({job_ids:favorites.map(x=>x.job_id)}),base)
    if(base===state.apiBase){await refreshRecentJobs();libraryChanged();libraryNotice('首页展示顺序已保存。')}
  }catch(error){if(base===state.apiBase){libraryNotice(error.message,true);await refreshRecentJobs()}}
  finally{orderSaving=false;renderProjects();document.querySelector(`.project-row[data-job-id="${item.job_id}"] .project-order-button:not(:disabled)`)?.focus()}
}
function selectionBox(item,trash=false){
  const input=document.createElement('input');input.type='checkbox';input.className='library-select'
  const selected=trash?trashSelection:projectSelection,id=trash?item.trash_id:item.job_id
  input.checked=selected.has(id);input.dataset.jobId=item.job_id
  input.setAttribute('aria-label',`选择“${item.name}”`)
  input.disabled=batchRunning||projectLocked(item)
  input.onchange=()=>{input.checked?selected.add(id):selected.delete(id);updateBatchControls()}
  return input
}
function updateBatchControls(){
  $('project-order-toggle').disabled=batchRunning||orderSaving
  $('project-batch-toggle').hidden=projectOrdering
  for(const [prefix,mode,selected] of [['project',projectBatch,projectSelection],['trash',trashBatch,trashSelection]]){
    $(prefix+'-batch-bar').hidden=!mode
    $(prefix+'-batch-toggle').textContent=mode?'完成选择':'批量管理'
    $(prefix+'-batch-toggle').disabled=batchRunning
    $(prefix+'-selected-count').textContent=`已选 ${selected.size} 项`
    for(const button of $(prefix+'-batch-bar').querySelectorAll('button'))button.disabled=batchRunning||(!selected.size&&!button.id.endsWith('select-all'))
  }
}
function libraryChanged(){window.dispatchEvent(new CustomEvent('scene-library-changed'))}
async function toggleFavorite(item){
  if(batchRunning||projectLocked(item))return
  const base=state.apiBase,k=taskKey(item.job_id,base);pending.add(k);paint()
  try{
    const saved=await api(`/jobs/${item.job_id}/project`,postJson({favorite:!item.favorite}),base)
    if(base!==state.apiBase)return
    if(state.jobId===item.job_id)state.project.favorite=saved.favorite
    await refreshRecentJobs();libraryChanged()
    libraryNotice(saved.favorite?'已加入个人收藏。':'已取消收藏，作品仍保留在项目库。')
  }catch(error){if(base===state.apiBase)libraryNotice(`收藏更新失败：${error.message}`,true)}
  finally{pending.delete(k);paint()}
}
function chosenItems(action){
  return ['restore','purge'].includes(action)?trashItems.filter(x=>trashSelection.has(x.trash_id)):recentJobs.filter(x=>projectSelection.has(x.job_id))
}
function openBatchAction(action){
  if(batchRunning||actionRunning)return
  const items=chosenItems(action);if(!items.length)return
  projectAction={action,items,base:state.apiBase}
  const permanent=action==='purge'
  $('project-action-title').textContent=permanent?'永久删除所选项目':'批量移入回收站'
  $('project-action-description').textContent=`${permanent?'永久删除':'移入回收站'}以下 ${items.length} 个项目：\n${items.map(x=>x.name).join('\n')}\n\n${permanent?'图片、3D、对话和所有版本将永久删除，无法恢复。':'项目及所有版本都会保留，可从回收站批量恢复。'}`
  $('project-action-confirm').textContent=permanent?'永久删除所选':'移入回收站'
  $('project-action-error').hidden=true
  $('project-action-dialog').showModal();$('project-action-cancel').focus()
}
async function runLibraryBatch(action,items=chosenItems(action),base=state.apiBase){
  if(batchRunning||!items.length)return
  batchRunning=true;actionRunning=true
  for(const id of ['project-action-confirm','project-action-cancel','project-action-close'])$(id).disabled=true
  let done=0;const failures=[]
  const keys=items.map(x=>taskKey(x.job_id,base));keys.forEach(k=>pending.add(k));paint();renderProjects();renderTrash()
  try{
    for(const item of items){
      try{
        if(action==='delete'&&state.apiBase===base&&state.jobId===item.job_id)saveDraft()
        const route=action==='delete'?`/jobs/${item.job_id}/delete`:action==='restore'||action==='purge'?`/trash/${item.trash_id}/${action}`:`/jobs/${item.job_id}/project`
        await api(route,postJson(['favorite','unfavorite'].includes(action)?{favorite:action==='favorite'}:{}),base)
        done++
        if(action==='delete'||action==='purge'){
          executions.delete(taskKey(item.job_id,base))
          if(action==='purge')forgetProjectState(base,item.job_id)
          else if(localRead(storageKey(base,'active-project'))===item.job_id)localRemove(storageKey(base,'active-project'))
          if(state.apiBase===base&&state.jobId===item.job_id)clearProject()
        }
        if(state.apiBase===base){
          if(['favorite','unfavorite'].includes(action)&&state.jobId===item.job_id)state.project.favorite=action==='favorite'
          projectSelection.delete(item.job_id);trashSelection.delete(item.trash_id)
        }
      }catch(error){failures.push(`${item.name}：${error.message}`)}
      if(state.apiBase===base)libraryNotice(`正在处理 ${done+failures.length} / ${items.length} 项…`)
    }
    $('project-action-dialog').close()
    if(state.apiBase===base){
      await refreshRecentJobs();await refreshTrash();libraryChanged()
      const label={delete:'移入回收站',restore:'恢复',purge:'永久删除',favorite:'收藏',unfavorite:'取消收藏'}[action]
      libraryNotice(`已${label} ${done} 项。${failures.length?` ${failures.length} 项未完成，已保留选择：${failures.join('；')}`:''}`,!!failures.length)
    }
  }finally{
    keys.forEach(k=>pending.delete(k));batchRunning=false;actionRunning=false
    for(const id of ['project-action-confirm','project-action-cancel','project-action-close'])$(id).disabled=false
    paint();renderProjects();renderTrash()
  }
}
$('project-batch-toggle').onclick=()=>{projectBatch=!projectBatch;if(!projectBatch)projectSelection.clear();renderProjects()}
$('trash-batch-toggle').onclick=()=>{trashBatch=!trashBatch;if(!trashBatch)trashSelection.clear();renderTrash()}
$('project-favorites-only').onchange=renderProjects
for(const prefix of ['project','trash'])$(prefix+'-select-all').onclick=()=>{
  const selected=prefix==='project'?projectSelection:trashSelection
  const items=(prefix==='project'?visibleLibraryJobs():trashItems).filter(x=>!projectLocked(x))
  const ids=items.map(x=>prefix==='project'?x.job_id:x.trash_id),all=ids.every(id=>selected.has(id))
  ids.forEach(id=>all?selected.delete(id):selected.add(id));prefix==='project'?renderProjects():renderTrash()
}
$('project-batch-delete').onclick=()=>openBatchAction('delete')
$('trash-batch-purge').onclick=()=>openBatchAction('purge')
$('trash-batch-restore').onclick=()=>runLibraryBatch('restore')
$('project-batch-favorite').onclick=()=>runLibraryBatch('favorite')
$('project-batch-unfavorite').onclick=()=>runLibraryBatch('unfavorite')

function renderProjects() {
  const query = $('project-search').value.trim().toLowerCase(), list = $('project-list')
  const jobs = visibleLibraryJobs()
  for(const id of projectSelection)if(!recentJobs.some(x=>x.job_id===id))projectSelection.delete(id)
  updateBatchControls()
  list.replaceChildren(); $('project-count').textContent = (query || $('project-favorites-only').checked) ? `${jobs.length} / ${recentJobs.length} 个项目` : `${recentJobs.length} 个项目`
  if (!jobs.length) {
    const empty = document.createElement('div'); empty.className = 'library-empty'
    const title = document.createElement('strong'), text = document.createElement('p')
    title.textContent = query ? '没有找到这个项目' : $('project-favorites-only').checked ? '还没有收藏的项目' : '还没有项目'
    text.textContent = query ? '换个名称试试，或查看全部项目。' : $('project-favorites-only').checked ? '点击项目旁的星标，收藏想再次查看的作品。' : '新建一个项目，让想象慢慢成形。'
    empty.append(title, text)
    if (query) { const clear = document.createElement('button'); clear.className = 'quiet'; clear.textContent = '查看全部'; clear.onclick = () => { $('project-search').value = ''; renderProjects(); $('project-search').focus() }; empty.appendChild(clear) }
    list.appendChild(empty)
  }
  for (const item of jobs) {
    const row = document.createElement('div'); row.className = 'project-row'; row.dataset.jobId = item.job_id
    const button = document.createElement('button'); button.className = `project-item${item.job_id === state.jobId ? ' selected' : ''}`; button.setAttribute('aria-pressed', String(item.job_id === state.jobId))
    button.dataset.jobId = item.job_id
    const thumb = document.createElement(item.thumbnail_url ? 'img' : 'span')
    if (item.thumbnail_url) { thumb.src = state.apiBase + item.thumbnail_url; thumb.alt = ''; thumb.loading = 'lazy' }
    else { thumb.className = 'project-placeholder'; thumb.textContent = '◇' }
    const copy = document.createElement('span'); copy.className = 'copy'
    const name = document.createElement('strong'), meta = document.createElement('small')
    name.textContent = item.name; name.title = item.prompt || item.name
    const label = isActive(item.task) ? item.task.status === 'queued' ? '排队中' : stages[item.task.stage] || '执行中' : item.task?.status === 'failed' ? '最近执行失败' : item.scene_ready ? '3D 场景' : item.image_ready ? '图片' : '草稿'
    const stamp = item.updated_at || item.created_at
    meta.textContent = `${label}${stamp ? ` · ${new Date(stamp).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}` : ''}`; copy.append(name, meta); button.append(thumb, copy)
    button.onclick = () => { if(projectOrdering)return; if(projectBatch){const box=row.querySelector('.library-select');if(box&&!box.disabled){box.checked=!box.checked;box.dispatchEvent(new Event('change'))}return} setPanels(false, false); loadExistingJob(item.job_id, { mode: 'scene' }) }
    if(item.published&&item.showcase_status){
      const visibility=document.createElement('small');visibility.className='project-exhibition-status'
      visibility.dataset.visible=String(item.showcase_status.visible);visibility.textContent=item.showcase_status.message
      copy.append(visibility)
    }
    if(projectOrdering){
      const order=document.createElement('div');order.className='project-order-controls'
      const position=document.createElement('span');position.textContent=`顺序 ${item.showcase_position}`;order.append(position)
      const favorites=recentJobs.filter(x=>x.favorite)
      for(const [direction,label,icon] of [[-1,'上移','↑'],[1,'下移','↓']]){
        const move=document.createElement('button');move.className='quiet project-order-button';move.textContent=icon
        move.setAttribute('aria-label',`${label}“${item.name}”`);move.title=label
        move.disabled=orderSaving||(direction<0?item.showcase_position===1:item.showcase_position===favorites.length)
        move.onclick=()=>moveShowcase(item,direction);order.append(move)
      }
      row.classList.add('project-ordering');row.append(button,order);list.append(row);continue
    }
    const actions = document.createElement('div'); actions.className = 'project-row-actions' 
    const rename = document.createElement('button'); rename.className = 'project-rename'; rename.dataset.jobId = item.job_id
    rename.appendChild(lineIcon(['m15 5 4 4', 'M5 19l4-1L19 8a2.8 2.8 0 0 0-4-4L5 14z']))
    rename.setAttribute('aria-label', `重命名项目“${item.name}”`); rename.onclick = () => openLibraryRename(item)
    const remove = document.createElement('button'); remove.className = 'project-delete'; remove.dataset.jobId = item.job_id
    remove.appendChild(lineIcon(['M4 7h16', 'M9 7V4h6v3', 'm6 7 1 13h10l1-13', 'M10 11v5m4-5v5']))
    remove.setAttribute('aria-label', `删除项目“${item.name}”`); remove.onclick = () => openProjectAction('delete', item)
    const favorite=document.createElement('button');favorite.className='project-favorite';favorite.dataset.jobId=item.job_id
    favorite.textContent=item.favorite?'★':'☆';favorite.setAttribute('aria-pressed',String(!!item.favorite));favorite.setAttribute('aria-label',`${item.favorite?'取消收藏':'收藏'}“${item.name}”`);favorite.title=item.favorite?'取消收藏':'收藏到我的作品';favorite.disabled=projectLocked(item)||batchRunning;favorite.onclick=()=>toggleFavorite(item)
    actions.append(favorite,rename, remove); if(projectBatch)row.append(selectionBox(item));row.append(button, actions); list.appendChild(row)
  }
  updateProjectLocks()
}
function lineIcon(paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) { const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.appendChild(path) }
  return svg
}

function openLibraryRename(item) {
  if (libraryEditRunning || projectLocked(item)) return
  closeTools()
  libraryEdit = { item, base: state.apiBase }
  $('project-edit-name').value = item.name
  $('project-edit-error').hidden = true
  $('project-edit-dialog').showModal(); $('project-edit-name').focus(); $('project-edit-name').select()
}
function closeLibraryRename() { if (!libraryEditRunning) $('project-edit-dialog').close() }
$('project-edit-close').onclick = closeLibraryRename
$('project-edit-cancel').onclick = closeLibraryRename
$('project-edit-dialog').oncancel = event => { if (libraryEditRunning) event.preventDefault() }
$('project-edit-dialog').onclose = () => {
  const jobId = libraryEdit?.item.job_id; libraryEdit = null
  if ($('app').dataset.leftOpen === 'true') ($('project-list').querySelector(`.project-rename[data-job-id="${jobId}"]`) || $('project-search')).focus()
  else $('btn-project-name').focus()
}
$('project-edit-name').oninput = () => { $('project-edit-error').hidden = true }
$('project-edit-form').onsubmit = async event => {
  event.preventDefault()
  if (!libraryEdit || libraryEditRunning) return
  const { item, base } = libraryEdit, name = $('project-edit-name').value.trim(), pendingKey = taskKey(item.job_id, base)
  if (!name || name.length > 80) { $('project-edit-error').textContent = '请输入 1–80 字的项目名称。'; $('project-edit-error').hidden = false; $('project-edit-name').focus(); return }
  if (name === item.name) { closeLibraryRename(); return }
  if (projectLocked(item)) { $('project-edit-error').textContent = '项目正在处理，请完成后再重命名。'; $('project-edit-error').hidden = false; return }
  libraryEditRunning = true; pending.add(pendingKey); paint()
  for (const id of ['project-edit-name', 'project-edit-save', 'project-edit-close', 'project-edit-cancel']) $(id).disabled = true
  $('project-edit-save').textContent = '正在保存…'
  try {
    const saved = await api(`/jobs/${item.job_id}/project`, postJson({ name }), base)
    if (base === state.apiBase) {
      if (state.jobId === item.job_id) applyProject(saved)
      await refreshRecentJobs(); libraryNotice(`“${name}”已保存。`)
    }
    $('project-edit-dialog').close()
  } catch (error) { $('project-edit-error').textContent = `名称未能保存：${error.message}`; $('project-edit-error').hidden = false }
  finally {
    pending.delete(pendingKey); libraryEditRunning = false
    for (const id of ['project-edit-name', 'project-edit-save', 'project-edit-close', 'project-edit-cancel']) $(id).disabled = false
    $('project-edit-save').textContent = '保存名称'; paint()
  }
}

async function refreshRecentJobs() {
  const base = state.apiBase
  try {
    const { jobs } = await api('/jobs', {}, base)
    if (base !== state.apiBase) return
    recentJobs = jobs; renderProjects(); $('recent-jobs').replaceChildren(new Option('选择项目…', ''))
    for (const item of jobs) $('recent-jobs').appendChild(new Option(item.name, item.job_id))
    $('recent-jobs').value = state.jobId
    return jobs
  } catch {
    if (base !== state.apiBase) return
    $('project-list').replaceChildren()
    const button = document.createElement('button'); button.className = 'quiet'; button.textContent = '项目列表连接失败，点击重试'; button.onclick = refreshRecentJobs; $('project-list').appendChild(button)
  }
}
$('project-search').oninput = renderProjects
async function editProject(changes) {
  if (busy()) return
  const jobId = state.jobId, base = state.apiBase, revision = state.revision, pendingKey = taskKey()
  pending.add(pendingKey); paint()
  try {
    const saved = await api(`/jobs/${jobId}/project`, postJson(changes), base)
    if (revision === state.revision) applyProject(saved)
    refreshRecentJobs(); return saved
  } finally { pending.delete(pendingKey); paint() }
}
$('btn-rename').onclick = () => editProject({ name: $('project-name').value }).then(result => { if (result) $('settings-dialog').close() }).catch(error => notify(error.message))
function cancelNameEdit() {
  nameEditing = false
  $('assistant-name-input').hidden = true; $('assistant-name-toggle').hidden = false
  $('assistant-name-error').hidden = true
}
$('assistant-name-toggle').onclick = () => {
  if (busy() || !state.project) return
  nameEditing = true; nameProject = state.jobId
  $('assistant-name-toggle').hidden = true; $('assistant-name-input').hidden = false
  $('assistant-name-input').value = state.project.name
  $('assistant-name-input').focus(); $('assistant-name-input').select()
}
async function saveNameEdit() {
  if (!nameEditing || nameSaving) return
  const name = $('assistant-name-input').value.trim()
  if (!name || name.length > 80) {
    $('assistant-name-error').textContent = '给这个空间起一个 1–80 字的名字吧。'; $('assistant-name-error').hidden = false
    $('assistant-name-input').focus(); return
  }
  if (name === state.project?.name) { cancelNameEdit(); return }
  nameSaving = true
  try {
    const saved = await editProject({ name })
    if (saved && nameProject === state.jobId) { cancelNameEdit(); $('assistant-name-toggle').focus() }
  } catch (error) { $('assistant-name-error').textContent = `名称未能保存：${error.message}`; $('assistant-name-error').hidden = false }
  finally { nameSaving = false; paint() }
}
$('assistant-name-input').onblur = saveNameEdit
$('assistant-name-input').onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); saveNameEdit() }
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelNameEdit(); $('assistant-name-toggle').focus() }
}
function openProjectAction(action, item) {
  if (actionRunning || (action === 'delete' && projectLocked(item))) return
  projectAction = { action, item, base: state.apiBase }
  $('settings-dialog').close()
  const permanent = action === 'purge'
  $('project-action-title').textContent = permanent ? '永久清理项目' : '删除项目'
  $('project-action-description').textContent = permanent ? `永久清理“${item.name}”？\n该项目的图片、3D、对话和所有版本将被删除，无法恢复。` : `删除“${item.name}”？\n项目及所有版本将移入回收站，可以随时恢复。`
  $('project-action-error').hidden = true
  $('project-action-confirm').textContent = permanent ? '永久清理' : '删除项目'
  $('project-action-dialog').showModal(); $('project-action-cancel').focus()
}
$('btn-delete').onclick = () => { if (state.project && !busy()) openProjectAction('delete', state.project) }
function cancelProjectAction() { if (!actionRunning) $('project-action-dialog').close() }
$('project-action-cancel').onclick = cancelProjectAction
$('project-action-close').onclick = cancelProjectAction
$('project-action-dialog').oncancel = e => { if (actionRunning) e.preventDefault() }
$('project-action-dialog').onclose = () => { projectAction = null }
$('project-action-confirm').onclick = async () => {
  if (!projectAction || actionRunning) return
  if(projectAction.items){await runLibraryBatch(projectAction.action,projectAction.items,projectAction.base);return}
  const { action, item, base } = projectAction, jobId = item.job_id, pendingKey = taskKey(jobId, base)
  if (pending.has(pendingKey)) return
  actionRunning = true; pending.add(pendingKey); paint()
  for (const id of ['project-action-confirm', 'project-action-cancel', 'project-action-close']) $(id).disabled = true
  $('project-action-error').hidden = true; $('project-action-confirm').textContent = '正在处理…'
  if (action === 'delete' && state.jobId === jobId && state.apiBase === base) saveDraft()
  try {
    await api(action === 'delete' ? `/jobs/${jobId}/delete` : `/trash/${item.trash_id}/purge`, postJson({}), base)
    executions.delete(pendingKey)
    if (action === 'purge') forgetProjectState(base, jobId)
    else if (localRead(storageKey(base, 'active-project')) === jobId) localRemove(storageKey(base, 'active-project'))
    $('project-action-dialog').close()
    if (state.apiBase !== base) return
    let revision = null
    if (action === 'delete' && state.jobId === jobId) {
      revision = clearProject(); $('project-search').value = ''
    }
    const jobs = await refreshRecentJobs()
    if (revision !== null && state.revision === revision && jobs?.length) await loadExistingJob(jobs[0].job_id)
    libraryNotice(action === 'delete' ? `“${item.name}”已删除，可从回收站恢复。` : `“${item.name}”已永久清理。`)
    await refreshTrash();libraryChanged()
  } catch (error) {
    $('project-action-error').textContent = error.status === 409 ? '项目正在处理或状态已变化，请完成后重试。' : error.message
    $('project-action-error').hidden = false
    refreshRecentJobs(); refreshTrash()
  } finally {
    pending.delete(pendingKey); actionRunning = false
    for (const id of ['project-action-confirm', 'project-action-cancel', 'project-action-close']) $(id).disabled = false
    $('project-action-confirm').textContent = action === 'purge' ? '永久清理' : '删除项目'
    paint()
  }
}
async function restoreProject(item, base) {
  const pendingKey = taskKey(item.job_id, base)
  if (pending.has(pendingKey)) return
  pending.add(pendingKey); paint()
  try {
    const result = await api(`/trash/${item.trash_id}/restore`, postJson({}), base)
    if (base !== state.apiBase) return
    await loadExistingJob(result.job_id); await refreshRecentJobs(); await refreshTrash()
    libraryNotice(`“${item.name}”已恢复。`);libraryChanged()
  } catch (error) {
    if (base === state.apiBase) { libraryNotice(`恢复失败：${error.message}`, true); await refreshTrash() }
  } finally { pending.delete(pendingKey); paint() }
}
function renderTrash() {
  if(!trashItems.length)trashBatch=false
  $('trash-batch-toggle').parentElement.hidden=!trashItems.length
  for(const id of trashSelection)if(!trashItems.some(x=>x.trash_id===id))trashSelection.delete(id)
  updateBatchControls()
  $('trash-list').replaceChildren(); $('trash-count').textContent = trashItems.length ? `（${trashItems.length}）` : ''
  if (!trashItems.length) $('trash-list').textContent = '回收站为空'
  const base = state.apiBase
  for (const item of trashItems) {
    const row = document.createElement('div'); row.className = 'trash-item'; row.dataset.trashId = item.trash_id
    if(trashBatch)row.append(selectionBox(item,true))
    const title = document.createElement('p'); title.textContent = item.name; row.appendChild(title)
    const stamp = document.createElement('span'); stamp.className = 'muted'; stamp.textContent = `删除于 ${new Date(item.deleted_at).toLocaleString()}`; row.appendChild(stamp)
    for (const [action, label] of [['restore', '恢复'], ['purge', '永久清理']]) {
      const button = document.createElement('button'); button.textContent = label; button.dataset.jobId = item.job_id; button.dataset.action = action
      button.onclick = () => action === 'restore' ? restoreProject(item, base) : openProjectAction('purge', item)
      row.appendChild(button)
    }
    $('trash-list').appendChild(row)
  }
  updateProjectLocks()
}
async function refreshTrash() {
  const base = state.apiBase
  try {
    const { projects } = await api('/trash', {}, base)
    if (base !== state.apiBase) return
    trashItems = projects.filter(item => item.job_id && item.trash_id); renderTrash()
  } catch {
    if (base !== state.apiBase) return
    $('trash-list').replaceChildren()
    const button = document.createElement('button'); button.textContent = '回收站连接失败，点击重试'; button.onclick = refreshTrash
    $('trash-list').appendChild(button)
  }
}
$('trash-panel').ontoggle = e => { if (e.target.open) refreshTrash() }

async function sendToAgent(text, action = 'discuss', extra = {}) {
  if (busy() || !state.project) return
  const jobId = state.jobId, base = state.apiBase, revision = state.revision, pendingKey = taskKey()
  pending.add(pendingKey); paint()
  const userText = action === 'select' ? `${state.creative?.options.find(option => option.id === extra.option_id)?.title || ''}${text ? `，${text}` : ''}` : text || '继续聊聊这个空间'
  addMessage('user', userText)
  const message = addMessage('agent', '让我想一想…', { spinner: true })
  try {
    const result = await api(`/jobs/${jobId}/chat`, { ...postJson({ message: text, action, description_zh: state.description, negative_zh: state.negativeZh, creative_revision: state.creative?.revision, request_id: crypto.randomUUID(), ...extra }), timeoutMs: 180000 }, base)
    if (!result.ok) throw new Error(result.reply || '成景助手暂时无法连接')
    if (result.creative) {
      const draftKey = storageKey(base, `draft:${jobId}`), draft = localRead(draftKey, {})
      localWrite(draftKey, { ...draft, schema_version: 2, description_zh: result.creative.description_zh, negative_zh: result.creative.negative_zh, legacy_english: false })
    }
    if (taskKey() !== pendingKey || state.restoring) return
    state.history = result.history || [...state.history, { role: 'user', content: userText }, { role: 'assistant', content: result.reply, question: result.creative?.question, options: result.creative?.options }]
    if (result.creative) {
      state.creative = result.creative; state.description = result.creative.description_zh; state.negativeZh = result.creative.negative_zh; state.legacyEnglish = false
      saveDraft()
    }
    $('agent-status').textContent = result.prompt_ready ? '方案已准备，可补充或生成' : '选择方向，或直接生成'
    renderHistory(); paint(); $('chat-scroll').scrollTop = $('chat-scroll').scrollHeight
    await refreshProject(jobId, base).catch(() => {}); refreshRecentJobs()
    return true
  } catch (error) {
    const draftKey = storageKey(base, `draft:${jobId}`), draft = localRead(draftKey, {})
    localWrite(draftKey, { ...draft, message: text || draft.message || '' })
    if (taskKey() !== pendingKey || state.restoring) return
    const failed = revision === state.revision ? message : addMessage('agent', '')
    failed.classList.add('failed'); failed.querySelector('.bubble').textContent = `${assistantCopy(error.message)}\n想法已保留，可以重试、补充想法或直接生成。`
    $('msg-input').value = text; saveDraft(); $('agent-status').textContent = '成景助手暂时不可用，想法已保留'
  } finally { pending.delete(pendingKey); paint() }
}
function submitChat() {
  if (busy()) return
  const text = $('msg-input').value.trim(); if (!text) return
  $('msg-input').value = ''; $('msg-input').style.height = ''; saveDraft(); sendToAgent(text)
}
$('btn-send').onclick = submitChat
$('msg-input').oninput = () => { saveDraft(); $('msg-input').style.height = 'auto'; $('msg-input').style.height = `${Math.min($('msg-input').scrollHeight, 130)}px`; paint() }
$('msg-input').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').dataset.mode === 'followup' ? $('btn-adopt').click() : submitChat() } }
$('btn-adopt').onclick = () => {
  if (busy() || (!state.option && !$('msg-input').value.trim())) return
  const text = $('msg-input').value.trim(); $('msg-input').value = ''; saveDraft()
  if (state.option) sendToAgent(text, 'select', { option_id: state.option, creative_revision: state.creative.revision })
  else sendToAgent(text)
}

const reconnectDelay = () => new Promise(resolve => setTimeout(resolve, 2500))
function resumeSubmission(request, base) {
  const { jobId, operation, body } = request, executionKey = taskKey(jobId, base)
  const previous = executions.get(executionKey)
  if (previous?.submission?.body.request_id === body.request_id) return previous.promise
  const entry = { task: { task_id: `pending-${body.request_id}`, job_id: jobId, operation, source_image_version: body.image_version, status: 'queued', stage: ['image', 'expand'].includes(operation) ? 'generating_image' : 'generating_scene' }, base, submission: request, connectionMessage: '正在确认提交…' }
  executions.set(executionKey, entry); paint()
  entry.promise = (async () => {
    while (executions.get(executionKey) === entry) {
      try {
        const task = await api(request.path, postJson(body), base)
        task.source_image_version = body.image_version || task.source_image_version || previous?.task.source_image_version
        forgetSubmission(base, request)
        workspace?.adoptExecution(entry.task.task_id, task.task_id)
        observeExecution(task, base)
        refreshProject(jobId, base).catch(() => {})
        refreshRecentJobs()
        return
      } catch (error) {
        if (uncertainSubmission(error)) {
          entry.connectionMessage = '提交结果尚未确认，正在重新连接；请勿重复提交。'
          if (taskKey() === executionKey) paint()
          await reconnectDelay()
          continue
        }
        forgetSubmission(base, request)
        if (executions.get(executionKey) === entry) {
          if (previous) executions.set(executionKey, previous)
          else executions.delete(executionKey)
        }
        if (taskKey() === executionKey) {
          imageCreation?.fail(`提交失败：${error.message}`)
          taskMessage = `提交失败：${error.message}`; notify(taskMessage); paint()
        }
        return
      }
    }
  })()
  return entry.promise
}
async function submitExecution(operation, payload) {
  if (busy() || !state.project) return
  const jobId = state.jobId, base = state.apiBase
  if (!creatingInPreview) setPanels(false, false)
  state.followLatest = true; taskMessage = ''; saveDraft()
  return resumeSubmission(readSubmission(base, jobId) || rememberSubmission(base, jobId, `/jobs/${jobId}/${operation}`, payload, operation), base)
}
async function generateImage() {
  if (busy() || !state.project) return
  hiddenImageKey = ''
  const flow = startImageCreation()
  const generationKey = taskKey()
  const text = $('msg-input').value.trim()
  if (state.option) {
    const selected = { option_id: state.option, creative_revision: state.creative.revision, continue_discussion: false }
    $('msg-input').value = ''; saveDraft()
    if (!await sendToAgent(text, 'select', selected) || taskKey() !== generationKey) { flow?.fail('采用方案暂未完成，想法已保留，可以返回对话重试。'); return }
  } else if (text) {
    state.description = state.description.trim() ? `${state.description.trim()}\n补充：${text}` : text
    state.legacyEnglish = false; $('msg-input').value = ''; saveDraft()
  }
  if (state.description.trim()) {
    if (state.description.length > 20000) { flow?.fail('描述过长，请缩短到 20000 字以内。'); return }
    if (state.creative) state.creative = { ...state.creative, description_zh: state.description, summary: state.description.trim().slice(0, 100), question: '', options: [], ready: true }
    return submitExecution('image', { description_zh: state.description.trim(), negative_zh: state.negativeZh, generation: { ...state.generation } })
  }
  if (state.legacyEnglish && state.prompt.trim()) return submitExecution('image', { prompt: state.prompt.trim(), negative_prompt: state.negativePrompt, generation: { ...state.generation } })
  flow?.dispose(); imageCreation = null; setPanels(false, true)
}
$('btn-direct').onclick = generateImage
$('btn-regenerate').onclick = generateImage
function paintExpansion(image,locked){
  $('image-expansion').hidden=!image?.image_ready
  $('btn-open-expansion').hidden=!image?.image_ready
  $('btn-open-expansion').disabled=locked
  $('btn-open-expansion').querySelector('span').textContent=state.selection.mode==='scene'?'扩展源图':'扩展当前图片'
  const key=`${state.jobId}:${image?.version_id}`
  if(expansionVersion!==key){expansionVersion=key;$('expand-enabled').checked=false}
  $('expand-enabled').disabled=locked;$('expansion-percent').disabled=locked
  $('btn-expand-image').disabled=locked||!image?.image_ready
  $('expansion-options').hidden=!$('expand-enabled').checked
  const percent=Number($('expansion-percent').value)
  $('expansion-value').textContent=`${percent}%`
  const preview=$('expansion-preview-image')
  if(image?.image_url&&preview.getAttribute('src')!==state.apiBase+image.image_url)preview.src=state.apiBase+image.image_url
  const w=image?.params?.width||preview.naturalWidth,h=image?.params?.height||preview.naturalHeight
  $('expansion-frame').style.gridTemplateColumns=`${percent}fr 100fr ${percent}fr`
  const width=w?Math.ceil((w+2*Math.round(w*percent/100))/32)*32:0,height=h?Math.ceil(h/32)*32:0,tooLarge=width*height>2_800_000
  $('expansion-size').textContent=w&&h?`扩展后约 ${width} × ${height}${tooLarge?' · 请减少扩展幅度':''}`:''
  if(tooLarge||!w||!h)$('btn-expand-image').disabled=true
}
$('btn-open-expansion').onclick=()=>{
  if(busy())return
  if(state.selection.mode==='scene'){
    const scene=findVersion(state.project,state.selection.sceneVersion),source=findVersion(state.project,scene?.source_image_version)
    if(!source?.image_ready)return
    selectVersion(source.version_id)
  }
  closeTools();$('expand-enabled').checked=true
  paintExpansion(displayedImage(state.project,state.selection),busy());$('expansion-dialog').showModal()
}
$('expansion-preview-image').onload=()=>paintExpansion(displayedImage(state.project,state.selection),busy())
$('expansion-dialog').onclose=()=>{$('expand-enabled').checked=false}

$('expansion-percent').oninput=()=>paintExpansion(displayedImage(state.project,state.selection),busy())
$('btn-expand-image').onclick=()=>{
 const image=displayedImage(state.project,state.selection)
 if(!busy()&&image?.image_ready&&$('expand-enabled').checked&&!$('btn-expand-image').disabled){const percent=Number($('expansion-percent').value);$('expansion-dialog').close();submitExecution('expand',{image_version:image.version_id,expansion:{percent}})}
}
$('btn-primary').onclick = () => {
  if (busy()) return
  const image = displayedImage(state.project, state.selection)
  if (state.selection.mode !== 'scene' && image?.image_ready) submitExecution('reconstruct', { image_version: image.version_id, particle_budget: 0 })
  else generateImage()
}
$('btn-select-source').onclick = () => {
  const image = displayedImage(state.project, state.selection)
  if (image) editProject({ image_version: image.version_id }).catch(error => notify(error.message))
}
function observeExecution(task, base) {
  const executionKey = taskKey(task.job_id, base)
  const previous = executions.get(executionKey)
  if (previous?.task.task_id === task.task_id && previous.promise) { previous.task = task; paint(); return }
  const entry = { task, base, syncing: !isActive(task) }; executions.set(executionKey, entry); paint()
  entry.promise = (async () => {
    while (isActive(entry.task) && executions.get(executionKey) === entry) {
      await new Promise(resolve => setTimeout(resolve, 1000))
      try { entry.task = { ...await api(`/tasks/${entry.task.task_id}`, {}, base), source_image_version: entry.task.source_image_version }; entry.connectionMessage = ''; entry.syncing = !isActive(entry.task); if (taskKey() === executionKey) paint() }
      catch (error) {
        if (error.status === 404) { entry.task = { ...entry.task, status: 'failed', error: { message: '执行记录已不可用，请重新打开项目核对状态。' } }; break }
        entry.connectionMessage = '连接暂时中断，正在重新查询任务状态…'
        if (taskKey() === executionKey) paint()
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
    }
    if (executions.get(executionKey) !== entry) return
    entry.syncing = true
    while (taskKey() === executionKey && state.project && executions.get(executionKey) === entry) {
      try {
        let preference = null
        if (entry.task.status === 'succeeded' && state.followLatest) preference = ['image','expand'].includes(entry.task.operation) ? { imageVersion: entry.task.version_id, sceneVersion: state.selection.sceneVersion, mode: 'image' } : ['pipeline', 'scene_pipeline', 'verify'].includes(entry.task.operation) ? { sceneVersion: entry.task.version_id, mode: 'scene' } : null
        if (preference?.mode === 'scene' && ['pipeline', 'scene_pipeline'].includes(entry.task.operation)) workspace?.revealNext(base, entry.task.job_id, entry.task.version_id)
        const saved = await refreshProject(entry.task.job_id, base, preference)
        entry.syncing = false; entry.connectionMessage = ''
        if (taskKey() === executionKey && enterAfterPreviewImage(saved, entry.task)) return
        if (taskKey() === executionKey) {
          if (entry.task.status === 'failed') notify(entry.task.error?.message || '执行失败，之前的成功结果已保留。')
          else resultMessage(entry.task.operation === 'image' ? '新图片已生成，可在画布中查看。' : '执行完成，结果已保存。', entry.task.version_id)
        }
        break
      } catch (error) {
        if (error.status && error.status < 500 && error.status !== 408 && error.status !== 429) { taskMessage = `结果暂时无法读取：${error.message}。可重新打开项目。`; break }
        entry.connectionMessage = '任务已结束，正在重新连接并读取结果…'; paint(); await reconnectDelay()
      }
    }
    entry.syncing = false; entry.connectionMessage = ''; paint(); refreshRecentJobs()
  })()
}
$('btn-retry').onclick = () => {
  if (busy() || !currentTask()?.task_id) return
  const previous = currentTask(), base = state.apiBase
  hiddenImageKey = ''; taskMessage = ''; state.followLatest = true
  resumeSubmission(readSubmission(base, state.jobId) || rememberSubmission(base, state.jobId, `/tasks/${previous.task_id}/retry`, {}, previous.operation), base)
}
$('assistant-retry').onclick = () => $('btn-retry').click()

function enterAfterPreviewImage(project, task = project?.task) {
  if (!creatingInPreview || previewHandoff || imageCreation?.active || isActive(task) || task?.status === 'failed') return false
  const versionId = task?.operation === 'image' && task.status === 'succeeded' ? task.version_id : project?.current_image_version
  const image = findVersion(project, versionId)
  if (!image?.image_ready || !image.image_url) return false
  previewHandoff = true; saveDraft()
  localRemove(key('preview-draft')); localRemove(key('preview-dialog-open'))
  location.assign(`/chat?job=${encodeURIComponent(state.jobId)}&version=${encodeURIComponent(image.version_id)}&view=image`)
  return true
}

export async function openPreviewCreation({ resumeOnly = false, show = true } = {}) {
  if (!creatingInPreview) return
  if (previewOpening) return previewOpening
  previewOpening = (async () => {
    if (!state.project) {
      const draft = new URLSearchParams(location.search).get('draft') || localRead(key('preview-draft'))
      if (draft) await loadExistingJob(draft, { mode: 'image' })
      if (!state.project && !resumeOnly) await newJob()
    }
    if (state.project && enterAfterPreviewImage(state.project)) return
    if (show && (state.project || !resumeOnly)) {
      setPanels(false, true)
      if (!$('msg-input').disabled) $('msg-input').focus({ preventScroll: true })
    }
  })().finally(() => { previewOpening = null })
  return previewOpening
}
export function onPreviewProjectDeleted(jobId) {
  if(!creatingInPreview)return
  if(state.jobId===jobId){setPanels(false,false);clearProject('作品已移入回收站，可以撤销或开始新创作。')}
  refreshRecentJobs();refreshTrash()
}

// Load the real workspace behind the gallery, then keep that exact viewer at
// the end of the portal transition. No document navigation or second PLY load.
export async function preparePreviewWorkspace(project, signal, {replayEntry=false,onStatus=()=>{}}={}) {
  await ready
  signal?.throwIfAborted()
  const session={}
  let releaseStatus=()=>{}
  portalSession=session;previewPreparing=true;creatingInPreview=false
  const app=$('app'),root=document.documentElement
  root.classList.add('portal-preparing');app.hidden=false;app.inert=true
  app.setAttribute('aria-hidden','true')
  const cancel=()=>{
    if(portalSession!==session)return
    releaseStatus();portalSession=null
    beginProject();state.restoring=false
    creatingInPreview=true;previewPreparing=false
    root.classList.remove('portal-preparing','portal-revealing')
    app.hidden=true;app.inert=true
    $('scene-surface').style.removeProperty('clip-path')
    paint()
    signal?.removeEventListener('abort',cancel)
  }
  signal?.addEventListener('abort',cancel,{once:true})
  try {
    if(!workspace){const {createWorkbenchView}=await import('./workbench-view.js');signal?.throwIfAborted();workspace=createWorkbenchView()}
    releaseStatus=workspace.observeStatus(onStatus)
    initPanels()
    await loadExistingJob(project.job_id,{mode:'scene',sceneVersion:project.current_scene_version})
    signal?.throwIfAborted()
    if(state.project?.job_id!==project.job_id)throw new Error('空间暂时无法打开')
    const viewer=await workspace.whenReady()
    signal?.throwIfAborted()
    // Prepare the tour's opening pose before the portal captures its destination.
    // Playback starts only after the entry transition commits the workspace.
    onStatus('场景已就绪，正在准备入场…')
    const portalVisit=await workspace.preparePortalVisit()
    signal?.throwIfAborted()
    return {
      viewer,cancel,
      commit(pushHistory=true){
        releaseStatus()
        signal?.throwIfAborted()
        if(portalSession!==session)throw new DOMException('已取消','AbortError')
        signal?.removeEventListener('abort',cancel)
        portalSession=null;previewPreparing=false
        if(pushHistory)history.pushState(null,'',`/chat?job=${encodeURIComponent(project.job_id)}&view=scene`)
        remember()
        root.classList.remove('spaces-mode','portal-preparing','portal-revealing')
        app.inert=false;app.removeAttribute('aria-hidden')
        document.title=`Scene Weaver · ${project.name}`
        portalVisit?.start()
      },
    }
  } catch(error){cancel();throw error}
}

export function leavePreviewWorkspace() {
  initPanels();beginProject();state.restoring=false
  creatingInPreview=true;previewPreparing=false
  document.documentElement.classList.add('spaces-mode')
  document.documentElement.classList.remove('portal-preparing','portal-revealing')
  $('app').hidden=true;$('app').inert=true;$('app').setAttribute('aria-hidden','true')
  $('scene-surface').style.removeProperty('clip-path')
  paint();document.title='Scene Weaver · 空间预览'
}
$('api-base').value = state.apiBase
$('api-base').onchange = e => {
  try {
    const url = new URL(e.target.value.trim())
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('需要 HTTP 地址')
    beginProject(); state.apiBase = url.origin; e.target.value = url.origin; initPanels(); $('settings-dialog').close()
    recentJobs = []; trashItems = [];projectSelection.clear();trashSelection.clear(); renderProjects(); renderTrash(); libraryNotice('')
    initialize()
  } catch { e.target.value = state.apiBase }
}
window.addEventListener('pagehide', saveDraft)
window.addEventListener('scene-auth-expired',saveDraft)
async function initialize(fromUrl = false) {
  const params = new URLSearchParams(fromUrl ? location.search : '')
  if(params.get('library')==='1'){beginProject();state.restoring=false;paint();await refreshRecentJobs();await refreshTrash();setPanels(true,false);return}
  if (params.get('new') === '1') { await startNewCreation(); refreshTrash(); return }
  const requested = params.get('job') || localRead(key('active-project'))
  if (requested) {
    const version = params.get('version'), mode = params.get('view')
    const selection = version ? mode === 'image' ? { imageVersion: version, mode: 'image' } : { sceneVersion: version, mode: mode || 'scene' } : params.has('job') ? mode ? { mode } : null : { mode: 'scene' }
    loadExistingJob(requested, selection); refreshRecentJobs()
  } else {
    const revision = beginProject(), base = state.apiBase
    const jobs = await refreshRecentJobs()
    if (revision !== state.revision || base !== state.apiBase) return
    if (jobs?.length) await loadExistingJob((jobs.find(item => item.scene_ready) || jobs[0]).job_id, { mode: 'scene' })
    else clearProject(jobs ? undefined : '项目列表连接失败，可点击重试或检查服务地址')
  }
  refreshTrash()
}
export const ready = (async () => {
  if (creatingInPreview) return
  const { createWorkbenchView } = await import('./workbench-view.js')
  workspace = createWorkbenchView()
  initPanels(); await initialize(true)
})()
