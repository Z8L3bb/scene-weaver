import { createIntroStrokeMotion } from './intro-stroke-motion.js'

// Keep readable lettering, with the same eased gesture that steers the particles.
export function createIntroTextMotion(surface) {
  const rows = [
    ['.intro-eyebrow', 0.50, 10, { radius: 25, drag: 12, spread: 7, shear: 6, maxOffset: 20, maxAngle: 20 }],
    ['.intro-copy h1', 1.00, 14, { title: true }],
    ['.intro-copy p', 0.65, 12, { radius: 27, drag: 14, spread: 8, shear: 7, maxOffset: 24, maxAngle: 22 }],
  ].map(([selector, weight, speed, options]) => {
    const anchor = surface.querySelector(selector), element = anchor?.querySelector('.intro-text-motion')
    return element ? { anchor, element, weight, speed, strokeMotion: createIntroStrokeMotion(element, options), position: new Float64Array(6), velocity: new Float64Array(6), target: new Float64Array(6), transform: '' } : null
  }).filter(Boolean)
  let needsMeasure = true, lastWidth = 0, lastHeight = 0
  const copy = surface.querySelector('.intro-copy')
  const observer = new ResizeObserver(() => { needsMeasure = true })
  if (copy) observer.observe(copy)

  function rest(row) {
    row.position.fill(0); row.velocity.fill(0)
    if (row.transform) {
      row.element.style.removeProperty('transform'); row.element.style.removeProperty('will-change')
      row.transform = ''
    }
  }
  function clear() {
    for (const row of rows) { rest(row); row.strokeMotion?.clear() }
    surface.dataset.textMotion = 'idle'
  }
  clear()
  return {
    clear,
    dispose() { clear(); rows.forEach(row => row.strokeMotion?.dispose()); observer.disconnect() },
    update(pointer, interaction, delta, width, height) {
      if (needsMeasure || width !== lastWidth || height !== lastHeight) {
        for (const row of rows) {
          // The untransformed row retains its layout while its inner lettering moves.
          const rect = row.anchor.getBoundingClientRect()
          row.x = rect.left + rect.width / 2; row.y = rect.top + rect.height / 2
          row.halfWidth = row.element.offsetWidth / 2; row.halfHeight = row.element.offsetHeight / 2
          row.strokeMotion?.measure()
        }
        needsMeasure = false; lastWidth = width; lastHeight = height
      }
      const mouseX = (pointer.x + 1) * width / 2, mouseY = (1 - pointer.y) * height / 2
      let moving = false
      for (const row of rows) {
        moving = row.strokeMotion?.update(pointer, interaction, delta, width, height) || moving
        const dx = mouseX - row.x, dy = mouseY - row.y
        const distance = Math.hypot(Math.max(0, Math.abs(dx) - row.halfWidth), Math.max(0, Math.abs(dy) - row.halfHeight))
        const falloff = Math.min(1, distance / 145)
        const influence = 1 - falloff * falloff * (3 - 2 * falloff)
        const activity = pointer.inside && interaction > 0.008 ? Math.min(1, interaction / 0.85) : 0
        const gain = influence * activity * row.weight
        const x = Math.max(-1, Math.min(1, dx / Math.max(90, row.halfWidth + 40)))
        const y = Math.max(-1, Math.min(1, dy / 80))
        const angle = -pointer.turn * 0.06
        const arcX = -dx * (Math.cos(angle) - 1) + dy * Math.sin(angle)
        const arcY = -dx * Math.sin(angle) - dy * (Math.cos(angle) - 1)
        row.target[0] = (x * 5 + pointer.vx * 4 + Math.max(-6, Math.min(6, arcX))) * gain
        row.target[1] = (y * 3 - pointer.vy * 4 + Math.max(-6, Math.min(6, arcY))) * gain
        row.target[2] = 6 * gain
        row.target[3] = -y * 3.5 * gain
        row.target[4] = x * 5 * gain
        row.target[5] = (-pointer.turn * 3.5 + x * 0.8) * gain

        // Exact critically damped spring: continuous velocity without frame-rate-dependent bounce.
        const decay = Math.exp(-row.speed * delta)
        let settled = gain === 0
        for (let axis = 0; axis < 6; axis++) {
          const offset = row.position[axis] - row.target[axis]
          const step = row.velocity[axis] + row.speed * offset
          row.position[axis] = row.target[axis] + (offset + step * delta) * decay
          row.velocity[axis] = (row.velocity[axis] - row.speed * step * delta) * decay
          if (Math.abs(row.position[axis]) > 0.005 || Math.abs(row.velocity[axis]) > 0.01) settled = false
        }
        if (settled) { rest(row); continue }
        moving = true
        const [tx, ty, tz, rx, ry, rz] = Array.from(row.position, value => value.toFixed(2))
        const transform = `perspective(700px) translate3d(${tx}px,${ty}px,${tz}px) rotateX(${rx}deg) rotateY(${ry}deg) rotateZ(${rz}deg)`
        if (transform !== row.transform) {
          row.element.style.willChange = 'transform'; row.element.style.transform = transform; row.transform = transform
        }
      }
      const label = moving ? 'active' : 'idle'
      if (surface.dataset.textMotion !== label) surface.dataset.textMotion = label
    },
  }
}
