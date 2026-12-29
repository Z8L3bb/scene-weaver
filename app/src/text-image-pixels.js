const clamp = value => Math.max(0, Math.min(1, value))
const ease = value => { const x = clamp(value); return x * x * (3 - 2 * x) }
const mix = (a, b, t) => a + (b - a) * t

function randomSource(seed) {
  let value = seed >>> 0
  return () => { value += 0x6D2B79F5; let t = value; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296 }
}

export function createPixelRenderer(canvas, noise, frames, finalImage, keywords, seed, options = {}) {
  const WIDTH = canvas.width, HEIGHT = canvas.height
  const sx = WIDTH / 960, sy = HEIGHT / 720
  const ctx = canvas.getContext('2d', { alpha: Boolean(options.transparent) })
  const text = document.createElement('canvas'); text.width = WIDTH; text.height = HEIGHT
  const tctx = text.getContext('2d', { willReadFrequently: true })
  const font = '"Noto Sans CJK SC", "PingFang SC", system-ui, sans-serif'
  let words = [
    { text: keywords[0], x: 244, y: 242, size: 57, color: '#adc0ab' },
    { text: keywords[1], x: 475, y: 398, size: 122, color: '#f7f3eb' },
    { text: keywords[2], x: 722, y: 270, size: 67, color: '#ead2a8' },
    { text: keywords[3], x: 680, y: 501, size: 46, color: '#bfb8aa' },
  ]
  if (options.layout === 'preparation') {
    const slots = [
      [.5, .45, 112, '#f7f3eb', .68], [.24, .25, 49, '#adc0ab', .4], [.76, .28, 45, '#ead2a8', .4],
      [.75, .62, 40, '#bfb8aa', .4], [.24, .63, 34, '#c2c9c0', .4], [.48, .79, 28, '#c3c4bc', .62],
      [.29, .11, 24, '#b0b7b4', .46], [.78, .85, 24, '#c8bda9', .39],
    ]
    words = keywords.slice(0, 8).map((text, index) => { const [x, y, size, color, limit] = slots[index]; return { text, x: x * 960, y: y * 720, size, color, limit } })
  } else if (options.primaryIndex === 0) [words[0].text, words[1].text] = [words[1].text, words[0].text]
  if (document.documentElement.dataset.theme === 'education' && options.transparent) {
    const inkColors = ['#315b43', '#234331', '#64704c', '#506a53']
    words.forEach((word, index) => { word.color = inkColors[index % inkColors.length] })
  }
  for (const word of words) {
    word.x *= sx; word.y *= sy; word.size *= Math.min(sx, sy); word.text ||= ''
    tctx.font = `500 ${word.size}px ${font}`
    const limit = WIDTH * (word.limit || (word.size > 90 ? .65 : .32))
    const measured = tctx.measureText(word.text).width
    if (measured > limit) word.size *= limit / measured
  }
  tctx.textAlign = 'center'; tctx.textBaseline = 'middle'
  for (const word of words) { tctx.font = `500 ${word.size}px ${font}`; tctx.fillStyle = word.color; tctx.fillText(word.text, word.x, word.y) }
  const bitmap = tctx.getImageData(0, 0, WIDTH, HEIGHT).data
  const source = []
  for (let y = 8; y < HEIGHT - 8; y += 3) for (let x = 8; x < WIDTH - 8; x += 3) {
    const i = (y * WIDTH + x) * 4
    if (bitmap[i + 3] > 110) source.push({ x, y, r: bitmap[i], g: bitmap[i + 1], b: bitmap[i + 2] })
  }
  const ncanvas = document.createElement('canvas'); ncanvas.width = noise.naturalWidth || noise.width; ncanvas.height = noise.naturalHeight || noise.height
  const nctx = ncanvas.getContext('2d', { willReadFrequently: true }); nctx.drawImage(noise, 0, 0)
  const nd = nctx.getImageData(0, 0, ncanvas.width, ncanvas.height).data
  const random = randomSource(seed), count = ncanvas.width * ncanvas.height
  const targets = Array.from({ length: count }, (_, i) => i)
  for (let i = targets.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [targets[i], targets[j]] = [targets[j], targets[i]] }
  const cellX = WIDTH / ncanvas.width, cellY = HEIGHT / ncanvas.height
  const particles = targets.map((target, i) => {
    const from = source[Math.floor(i / count * source.length)]
    return { ...from, tx: (target % ncanvas.width + 0.5) * cellX, ty: (Math.floor(target / ncanvas.width) + 0.5) * cellY,
      value: nd[target * 4], delay: random() * 0.16, angle: random() * Math.PI * 2, bend: 0.7 + random() * 0.6 }
  })
  const ambient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT)
  ambient.addColorStop(0, '#1b2222'); ambient.addColorStop(0.6, '#222621'); ambient.addColorStop(1, '#343029')
  const halo = ctx.createRadialGradient(680, 290, 0, 680, 290, 470)
  halo.addColorStop(0, 'rgba(207,175,124,.08)'); halo.addColorStop(1, 'rgba(207,175,124,0)')

  function background() { ctx.globalAlpha = 1; if (options.transparent) { ctx.clearRect(0, 0, WIDTH, HEIGHT); return }; ctx.fillStyle = ambient; ctx.fillRect(0, 0, WIDTH, HEIGHT); ctx.fillStyle = halo; ctx.fillRect(0, 0, WIDTH, HEIGHT) }
  function image(asset, opacity = 1) { ctx.globalAlpha = opacity; ctx.imageSmoothingEnabled = asset !== noise; ctx.drawImage(asset, 0, 0, WIDTH, HEIGHT); ctx.globalAlpha = 1 }

  const render = state => {
    background()
    if (state.phase === 'words') {
      const reveal = ease(state.progress * 3)
      ctx.globalAlpha = reveal
      ctx.drawImage(text, 0, 9 * (1 - reveal))
      if (!options.hideCaption) {
        ctx.globalAlpha = Math.min(1, state.progress * 2)
        ctx.fillStyle = '#a7aa9f'; ctx.font = `400 ${16 * sx}px ${font}`; ctx.textAlign = 'center'
        ctx.fillText('让晨光穿过落地窗，落在原木地板上。', WIDTH / 2, 601 * sy)
      }
      ctx.globalAlpha = 1
    } else if (state.phase === 'morph') {
      // Glyph pixels fold into a concentrated sheet, then spread into the true noise grid.
      const progress = state.progress
      for (const p of particles) {
        const q = clamp((progress - p.delay) / (1 - p.delay))
        const fold = ease(q / 0.43), spread = ease((q - 0.32) / 0.68)
        const swirl = Math.sin(q * Math.PI) * 58 * p.bend
        const cx = WIDTH / 2 + (p.x - WIDTH / 2) * 0.36 + Math.cos(p.angle + q * 5.5) * swirl
        const cy = HEIGHT / 2 + (p.y - HEIGHT / 2) * 0.25 + Math.sin(p.angle + q * 5.5) * swirl
        const x = mix(mix(p.x, cx, fold), p.tx, spread), y = mix(mix(p.y, cy, fold), p.ty, spread)
        const color = ease((q - 0.17) / 0.73)
        const r = Math.round(mix(p.r, p.value, color)), g = Math.round(mix(p.g, p.value, color)), b = Math.round(mix(p.b, p.value, color))
        const sizeX = mix(2.5, cellX + 0.25, spread), sizeY = mix(2.5, cellY + 0.25, spread)
        ctx.fillStyle = `rgb(${r},${g},${b})`; ctx.fillRect(x - sizeX / 2, y - sizeY / 2, sizeX, sizeY)
      }
      if (progress < 0.075) image(text, 1 - progress / 0.075)
      if (progress > 0.94) image(noise, ease((progress - 0.94) / 0.06))
    } else if (state.phase === 'noise') image(noise)
    else if (state.phase === 'diffusion') {
      const index = state.step - 1
      image(index === 0 ? noise : frames[index - 1])
      image(frames[index], state.blend)
    } else {
      image(frames[frames.length - 1]); image(finalImage, ease(state.progress * 2.5))
    }
  }
  render.wordTargets = words.filter(word => word.text).map(word => ({ ...word }))
  const glyphs = Array.from({ length: Math.min(4800, source.length) }, (_, i) => {
    const point = source[Math.floor(i * source.length / Math.min(4800, source.length))]
    return { ...point, rank: ((Math.imul(i + 1, 2654435761) >>> 0) / 4294967296), drift: (i * .61803398875) % 1 }
  })
  render.formation = (context, bounds, { level, time, entrance = 1, snapshot, opacity = 1 }) => {
    context.save(); context.translate(bounds.left, bounds.top); context.scale(bounds.width / WIDTH, bounds.height / HEIGHT)
    context.textAlign = 'center'; context.textBaseline = 'middle'; context.lineWidth = .9
    for (const word of words) {
      context.globalAlpha = opacity * .18; context.strokeStyle = word.color; context.font = `500 ${word.size}px ${font}`
      context.strokeText(word.text, word.x, word.y)
    }
    for (const [i, point] of glyphs.entries()) {
      const origin = snapshot?.particles[i % snapshot.particles.length]
      const begin = origin ? { x: (origin.x - bounds.left) / bounds.width * WIDTH, y: (origin.y - bounds.top) / bounds.height * HEIGHT } : { x: WIDTH / 2 + Math.cos(i) * WIDTH * .48, y: HEIGHT * .85 }
      const q = ease((entrance - point.drift * .15) / .85)
      const arrived = point.rank <= level
      const wave = time * .0012 + point.drift * Math.PI * 2
      const pulse = arrived ? 0 : 12 + 24 * (.5 + Math.sin(wave) * .5)
      const tx = point.x + Math.cos(wave + point.rank * 9) * pulse, ty = point.y + Math.sin(wave * .8 + i) * pulse
      const x = mix(begin.x, tx, q) + Math.sin(q * Math.PI) * (point.drift - .5) * 100
      const y = mix(begin.y, ty, q) - Math.sin(q * Math.PI) * 45
      context.globalAlpha = opacity * (arrived ? .7 + level * .3 : .15 + .14 * Math.sin(wave) ** 2)
      context.fillStyle = q < .5 && origin ? origin.color : `rgb(${point.r},${point.g},${point.b})`
      const size = arrived ? 2.8 : 1.7
      context.fillRect(x - size / 2, y - size / 2, size, size)
    }
    if (level > .96) { context.globalAlpha = opacity * ease((level - .96) / .04); context.drawImage(text, 0, 0) }
    context.restore()
  }
  return render
}
