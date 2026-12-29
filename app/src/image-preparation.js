// These levels describe preparation milestones, never an estimate of elapsed work.
const STOP = new Set(['一个', '一间', '一些', '一种', '一处', '一座', '这个', '那个', '希望', '想要', '可以', '需要', '感觉', '场景', '画面', '描述', '完整', '测试', '不要', '避免', '人物', '水印', '文字', '补充', '内部', '方案', '标记', '采用', '建议', '改成', '改为', '只要', '没有', '里面', '中的', '以及', '非常', '比较', '落在', '照在', '洒在', '透过', '穿过', '呈现', '坐在', '面向', '放在', '看到', 'the', 'and', 'with', 'from', 'into', 'this', 'that'])

export function dialogueKeywords(text, limit = 6) {
  const positive = String(text || '').slice(0, 2400).split(/[，,。；;\n]/)
    .map(clause => clause.replace(/(?:不要|避免|排除|去掉|不出现|不需要|不希望|禁止|\bno\b|\bwithout\b).*/i, ''))
    .filter(clause => !/INTERNAL_|内部方案/.test(clause)).join('，')
  const segments = typeof Intl.Segmenter === 'function'
    ? [...new Intl.Segmenter('zh', { granularity: 'word' }).segment(positive)].filter(item => item.isWordLike).map(item => item.segment)
    : positive.match(/[\u3400-\u9fff]{2,8}|[a-zA-Z][\w-]{2,18}/g) || []
  const words = []
  for (const segment of segments) {
    const word = segment.trim()
    if (word.length < 2 || word.length > 14 || STOP.has(word.toLowerCase()) || /^\d+$/.test(word) || /INTERNAL_/i.test(word) || words.includes(word)) continue
    words.push(word)
    if (words.length >= limit) break
  }
  return words.length ? words : ['构思画面']
}

export function preparationState(task, metadata, noiseReady = false) {
  if (noiseReady) return { key: 'noise_ready', level: 1, title: '画面要素已就绪', detail: '正在从文字走向图像' }
  if (metadata?.keywords?.length) {
    if (task?.phase === 'waiting_gpu') return { key: 'waiting_gpu', level: .64, title: '画面已确认，等待生成', detail: '本次画面的关键词' }
    if (metadata.status === 'loading' || ['model_running', 'model_starting'].includes(task?.phase)) return { key: 'loading', level: .82, title: '正在准备生成画面', detail: '本次画面的关键词' }
    return { key: 'prompt_ready', level: .64, title: '画面要素正在就位', detail: '本次画面的关键词' }
  }
  if (task?.status === 'queued') return { key: 'queued', level: .24, title: '想象正在汇聚', detail: task.queue_position ? `等待生成 · 第 ${task.queue_position} 位` : '等待生成' }
  if (task?.version_id) return { key: 'compiling', level: .36, title: '成景助手正在整理你的画面', detail: '对话要素正在成形' }
  return { key: 'submitting', level: .18, title: '让对话里的想象，来到画面中', detail: '对话要素正在成形' }
}

export function advanceFormation(current, target, deltaMs) {
  return Math.min(1, Math.max(0, current + (target - current) * (1 - Math.exp(-Math.max(0, deltaMs) / 260))))
}
