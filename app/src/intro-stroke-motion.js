import { introStrokeData } from './intro-stroke-data.js'

const namespace = 'http://www.w3.org/2000/svg'
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value))
const smooth = value => value * value * (3 - 2 * value)
// Simple punctuation is drawn here; Chinese character outlines retain their original source data.
const punctuation = {
  '，': { strokes: ['M 175 234 C 224 234 239 197 219 159 C 204 131 175 106 137 89 L 123 108 C 157 133 178 155 183 177 C 157 178 140 192 142 211 C 143 225 156 234 175 234 Z'], medians: [[[174, 208], [200, 188], [179, 140], [132, 99]]] },
  '。': { strokes: ['M 245 190 A 55 55 0 1 0 135 190 A 55 55 0 1 0 245 190 M 219 190 A 29 29 0 1 1 161 190 A 29 29 0 1 1 219 190 Z'], medians: [[[190, 232], [232, 190], [190, 148], [148, 190], [190, 232]]] },
}

function svgNode(tag, attributes) {
  const node = document.createElementNS(namespace, tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  return node
}

function distanceToStroke(x, y, points) {
  let closest = Infinity
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i]
    const dx = bx - ax, dy = by - ay
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
    closest = Math.min(closest, Math.hypot(x - ax - dx * t, y - ay - dy * t))
  }
  return closest
}

// Animate solid, real strokes. Original outlines and their license live in /licenses/intro-strokes/.
export function createIntroStrokeMotion(element, { title = false, radius = 30, drag = 22, spread = 12, shear = 9, maxOffset = 34, maxAngle = 24 } = {}) {
  if (!element) return null
  const original = element.textContent, characters = [...original], strokes = [], glyphs = []
  const records = characters.map(character => introStrokeData[character] || punctuation[character])
  if (records.some(record => !record)) return null
  const label = document.createElement('span')
  label.className = 'intro-stroke-label'; label.textContent = original
  element.replaceChildren(label); element.classList.add('intro-stroke-text')
  if (title) element.classList.add('intro-stroke-title')
  for (const [glyphIndex, data] of records.entries()) {
    const svg = svgNode('svg', { viewBox: '0 0 1024 1024', 'aria-hidden': 'true', focusable: 'false', fill: 'currentColor', 'data-character': characters[glyphIndex] })
    const glyph = { svg, strokes: [] }
    for (let index = 0; index < data.strokes.length; index++) {
      const median = data.medians[index].map(([x, y]) => [x, 900 - y])
      const center = median.reduce(([x, y], point) => [x + point[0] / median.length, y + point[1] / median.length], [0, 0])
      const group = svgNode('g', { class: 'intro-stroke', 'data-stroke': `${glyphIndex}-${index}` })
      group.append(svgNode('path', { d: data.strokes[index], transform: 'translate(0 900) scale(1 -1)' }))
      svg.append(group)
      const stroke = { group, median, center, weight: 0.78 + (index % 4) * 0.07, energy: 0,
        position: new Float64Array(3), velocity: new Float64Array(3), direction: new Float64Array(3), transform: '' }
      strokes.push(stroke); glyph.strokes.push(stroke)
    }
    glyphs.push(glyph); element.append(svg)
  }

  function rest(stroke) {
    stroke.position.fill(0); stroke.velocity.fill(0); stroke.direction.fill(0); stroke.energy = 0
    if (stroke.transform) { stroke.group.removeAttribute('transform'); stroke.transform = '' }
  }
  function clear() { strokes.forEach(rest) }
  return {
    clear,
    dispose() { clear(); element.replaceChildren(document.createTextNode(original)); element.classList.remove('intro-stroke-text', 'intro-stroke-title') },
    measure() {
      // Measure the neutral layout once, independently of the title's small group tilt.
      const transform = element.style.transform
      element.style.transform = 'none'
      for (const glyph of glyphs) {
        const rect = glyph.svg.getBoundingClientRect(), scale = rect.width / 1024
        for (const stroke of glyph.strokes) {
          stroke.scale = scale
          stroke.x = rect.left + stroke.center[0] * scale; stroke.y = rect.top + stroke.center[1] * scale
          stroke.points = stroke.median.map(([x, y]) => [rect.left + x * scale, rect.top + y * scale])
        }
      }
      if (transform) element.style.transform = transform
      else element.style.removeProperty('transform')
    },
    update(pointer, interaction, delta, width, height) {
      const x = (pointer.x + 1) * width / 2, y = (1 - pointer.y) * height / 2
      const activity = pointer.inside ? Math.min(1, interaction / 0.55) : 0
      let moving = false
      for (const stroke of strokes) {
        if (!stroke.points || !stroke.scale) continue
        const distance = distanceToStroke(x, y, stroke.points)
        const gain = (1 - smooth(Math.min(1, distance / radius))) * activity * stroke.weight
        stroke.energy *= Math.exp(-2.9 * delta)
        if (gain > 0.008 && gain >= stroke.energy) {
          stroke.energy = gain
          // Drag, local shear and a small rotation separate neighboring strokes at different rates.
          const dx = clamp(stroke.x - x, 20) / 20, dy = clamp(stroke.y - y, 20) / 20
          const side = clamp(dx * pointer.vy + dy * pointer.vx, 1)
          const tx = pointer.vx * drag + dx * spread + pointer.vy * side * shear
          const ty = -pointer.vy * drag + dy * spread + pointer.vx * side * shear
          const limit = Math.min(1, maxOffset / (Math.hypot(tx, ty) || 1))
          stroke.direction[0] = tx * limit; stroke.direction[1] = ty * limit
          stroke.direction[2] = clamp(-pointer.turn * maxAngle * 0.65 + side * maxAngle * 0.85, maxAngle)
        }
        if (stroke.energy < 0.002) stroke.energy = 0
        const speed = stroke.energy > 0.05 ? 14 : 7.5, decay = Math.exp(-speed * delta)
        let settled = stroke.energy === 0
        for (let axis = 0; axis < 3; axis++) {
          const target = stroke.direction[axis] * stroke.energy
          const offset = stroke.position[axis] - target, step = stroke.velocity[axis] + speed * offset
          stroke.position[axis] = target + (offset + step * delta) * decay
          stroke.velocity[axis] = (stroke.velocity[axis] - speed * step * delta) * decay
          if (Math.abs(stroke.position[axis]) > 0.005 || Math.abs(stroke.velocity[axis]) > 0.01) settled = false
        }
        if (settled) { rest(stroke); continue }
        moving = true
        const [tx, ty, angle] = stroke.position
        const transform = `translate(${(tx / stroke.scale).toFixed(2)} ${(ty / stroke.scale).toFixed(2)}) rotate(${angle.toFixed(2)} ${stroke.center[0].toFixed(2)} ${stroke.center[1].toFixed(2)})`
        if (transform !== stroke.transform) { stroke.group.setAttribute('transform', transform); stroke.transform = transform }
      }
      return moving
    },
  }
}
