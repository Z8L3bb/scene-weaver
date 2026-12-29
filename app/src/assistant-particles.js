const FONT = '"Noto Sans CJK SC", "PingFang SC", system-ui, sans-serif'
// Rasterize visible native text/geometry locally for a short-lived transition.
export function captureAssistant(dialog) {
  if (!dialog.open) return null
  const rect = dialog.getBoundingClientRect(), width = Math.ceil(rect.width), height = Math.ceil(rect.height)
  const bitmap = document.createElement('canvas'); bitmap.width = width; bitmap.height = height
  const ctx = bitmap.getContext('2d', { willReadFrequently: true }), lines = []
  ctx.fillStyle = getComputedStyle(dialog).backgroundColor; ctx.beginPath(); ctx.roundRect(0, 0, width, height, parseFloat(getComputedStyle(dialog).borderRadius) || 24); ctx.fill(); ctx.clip()
  for (const element of dialog.querySelectorAll('*')) {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element)
    if (!box.width || !box.height || style.display === 'none' || element.closest('.sr-only')) continue
    const fill = style.backgroundColor
    if (fill && fill !== 'rgba(0, 0, 0, 0)' && fill !== 'transparent') {
      ctx.fillStyle = fill; ctx.beginPath(); ctx.roundRect(box.left - rect.left, box.top - rect.top, box.width, box.height, Math.min(parseFloat(style.borderRadius) || 0, box.height / 2)); ctx.fill()
    }
    if (element instanceof HTMLImageElement && element.complete && element.naturalWidth) ctx.drawImage(element, box.left - rect.left, box.top - rect.top, box.width, box.height)
    if (element instanceof HTMLTextAreaElement) {
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`; ctx.fillStyle = '#86868b'; ctx.textBaseline = 'top'
      ctx.fillText(element.value || element.placeholder, box.left - rect.left + 14, box.top - rect.top + 12, box.width - 28)
    }
  }
  const walker = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT), scroll = dialog.querySelector('#chat-scroll').getBoundingClientRect()
  while (walker.nextNode()) {
    const node = walker.currentNode, element = node.parentElement, style = getComputedStyle(element)
    if (!node.textContent.trim() || style.visibility === 'hidden' || element.closest('.sr-only') || !element.getClientRects().length) continue
    const positions = [], range = document.createRange(), inScroll = Boolean(element.closest('#chat-scroll'))
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`; ctx.fillStyle = style.color; ctx.textBaseline = 'top'
    for (let index = 0; index < node.textContent.length; index++) {
      range.setStart(node, index); range.setEnd(node, index + 1)
      const box = range.getBoundingClientRect()
      if (!box.width || box.top < rect.top || box.bottom > rect.bottom || (inScroll && (box.top < scroll.top || box.bottom > scroll.bottom))) { positions.push(null); continue }
      positions.push({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
      ctx.fillText(node.textContent[index], box.left - rect.left, box.top - rect.top)
    }
    if (element.closest('.msg .bubble, .design-option[aria-pressed="true"]') && !element.closest('.past-suggestions, .past-question')) lines.push({ text: node.textContent, positions })
  }
  const pixels = ctx.getImageData(0, 0, width, height).data, particles = []
  for (let y = 4; y < height; y += 9) for (let x = 4; x < width; x += 9) {
    const i = (y * width + x) * 4
    if (pixels[i + 3] < 128) continue
    const hash = ((x * 73856093 ^ y * 19349663) >>> 0) / 4294967296
    particles.push({ x: x + rect.left, y: y + rect.top, color: `rgb(${pixels[i]},${pixels[i + 1]},${pixels[i + 2]})`, delay: hash * .38, drift: 40 + hash * 90, angle: hash * 11 })
  }
  return { bitmap, rect, particles, origin(text) {
    for (const line of [...lines].reverse()) {
      const offset = line.text.indexOf(text)
      if (offset < 0) continue
      const points = line.positions.slice(offset, offset + text.length).filter(Boolean)
      if (points.length === text.length) return { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length }
    }
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height * .58 }
  } }
}

export function drawAssistantDeparture(ctx, snapshot, elapsed, { gathering = false } = {}) {
  if (!snapshot || elapsed > 2400) return
  const progress = Math.max(0, Math.min(1, elapsed / 2400)), { rect } = snapshot
  ctx.globalAlpha = Math.max(0, 1 - (gathering ? elapsed / 750 : progress * 2.2)); ctx.drawImage(snapshot.bitmap, rect.left, rect.top, rect.width, rect.height)
  if (gathering) { ctx.globalAlpha = 1; return }
  for (const p of snapshot.particles) {
    const q = Math.max(0, Math.min(1, (progress - p.delay) / (1 - p.delay)))
    if (!q || q >= 1) continue
    const size = (3.5 + Math.sin(q * Math.PI) * 1.3) * (1 - q * .55)
    const x = p.x + (p.x < rect.left + rect.width / 2 ? -1 : 1) * p.drift * q + Math.sin(q * 4 + p.angle) * q * 17
    const y = p.y - p.drift * q * .8 + Math.cos(p.angle) * q * 25
    ctx.globalAlpha = Math.sin(q * Math.PI) * (1 - q) * .75; ctx.fillStyle = p.color; ctx.fillRect(x - size / 2, y - size / 2, size, size)
  }
  ctx.globalAlpha = 1
}

export function drawKeywordFlight(ctx, words, snapshot, targetRect, canvas, progress) {
  const t = Math.max(0, Math.min(1, progress)), smooth = t * t * (3 - 2 * t)
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  for (const [index, word] of words.entries()) {
    const from = snapshot?.origin(word.text) || { x: innerWidth / 2, y: innerHeight * .62 }
    const to = { x: targetRect.left + word.x / canvas.width * targetRect.width, y: targetRect.top + word.y / canvas.height * targetRect.height }
    const x = from.x + (to.x - from.x) * smooth + Math.sin(t * Math.PI) * (index % 2 ? 24 : -24)
    const y = from.y + (to.y - from.y) * smooth - Math.sin(t * Math.PI) * 46
    const size = 16 + (word.size / canvas.width * targetRect.width - 16) * smooth
    ctx.font = `500 ${size}px ${FONT}`; ctx.fillStyle = word.color; ctx.globalAlpha = Math.min(1, t * 5); ctx.fillText(word.text, x, y)
  }
  ctx.globalAlpha = 1
}
