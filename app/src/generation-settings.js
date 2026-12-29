import { roomPreview } from './preview-room.js'
export const presets = {
  quick: { label: '快速', steps: 2, hint: '2 步，先看看构图与方向' },
  standard: { label: '标准', steps: 4, hint: '4 步，适合日常创作与构图探索' },
  detailed: { label: '细致', steps: 8, hint: '8 步，尝试更多采样；细节改善因画面而异' },
}
export const aspects = {
  square: { label: '方形', size: [1024, 1024], hint: '适合小潭、窗景、单个建筑，集中表现主体' },
  landscape: { label: '横向', size: [1152, 864], hint: '适合村落、庭院、山水，兼顾左右空间与上下层次' },
  broad: { label: '宽景', size: [1248, 832], hint: '适合河流、草原、街巷，展开横向空间' },
  wide: { label: '宽屏', size: [1280, 720], hint: '适合明确需要 16:9 构图的画面；屏幕比例不必与原图一致' },
}
export function normalizeGeneration(value = {}) {
  return { preset: Object.hasOwn(presets, value?.preset) ? value.preset : 'standard', aspect: Object.hasOwn(aspects, value?.aspect) ? value.aspect : 'landscape', seed_mode: value?.seed_mode === 'fixed' ? 'fixed' : 'random', seed: Number.isInteger(value?.seed) && value.seed >= 0 && value.seed <= 4294967295 ? value.seed : 42 }
}
export function settingsFromVersion(version) {
  const params = version?.initial_params || version?.params || {}, stored = version?.generation || {}
  const preset = Object.keys(presets).find(key => presets[key].steps === params.steps) || ({25:'quick',30:'standard',40:'detailed'})[params.steps]
  const aspect = Object.keys(aspects).find(key => aspects[key].size[0] === params.width && aspects[key].size[1] === params.height)
  return normalizeGeneration({ ...stored, preset: preset || stored.preset, aspect: aspect || stored.aspect, seed_mode: 'fixed', seed: params.seed })
}
export function generationSummary(settings) {
  const value = normalizeGeneration(settings)
  return `${presets[value.preset].label} · ${aspects[value.aspect].label} · ${value.seed_mode === 'fixed' ? '固定' : '随机'}`
}

// A code-drawn room illustrates the controls without consuming a model task.
// The details are explanatory and do not claim to predict a user's result.
export function generationPreview(settings, variation = 0) {
  const value = normalizeGeneration(settings)
  return roomPreview({ preset: value.preset, aspect: value.aspect, seed: value.seed_mode === 'fixed' ? value.seed : variation + 13 })
}
