export const PORTAL_AXES = [.82, 1.10]
export const ARCH_SPRING = PORTAL_AXES[1] - PORTAL_AXES[0]
const TAU = Math.PI * 2
const ARCH_CAP = Math.PI * PORTAL_AXES[0]
const ARCH_SIDE = PORTAL_AXES[1] + ARCH_SPRING
const ARCH_LENGTH = ARCH_CAP + ARCH_SIDE * 2 + PORTAL_AXES[0] * 2
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
const random = seed => {
  let value = Math.imul(seed ^ seed >>> 16, 0x45d9f3b)
  value = Math.imul(value ^ value >>> 16, 0x45d9f3b)
  return ((value ^ value >>> 16) >>> 0) / 4294967296
}
export const smoothRange = (start, end, value) => {
  const t = clamp((value - start) / (end - start), 0, 1)
  return t * t * (3 - 2 * t)
}

// The arch has a semicircular crown, straight jambs and a flat threshold.
// Coordinates use the same frame in the preview shader and the live scene.
export function portalDistance(x, y) {
  return Math.max(Math.hypot(x, Math.max(0, y - ARCH_SPRING)) - PORTAL_AXES[0], -PORTAL_AXES[1] - y)
}

export function portalPoint(phase) {
  const s = ((phase % 1) + 1) % 1 * ARCH_LENGTH
  if (s < ARCH_CAP) {
    const angle = s / PORTAL_AXES[0]
    return [Math.cos(angle) * PORTAL_AXES[0], ARCH_SPRING + Math.sin(angle) * PORTAL_AXES[0]]
  }
  if (s < ARCH_CAP + ARCH_SIDE) return [-PORTAL_AXES[0], ARCH_SPRING - (s - ARCH_CAP)]
  if (s < ARCH_CAP + ARCH_SIDE + PORTAL_AXES[0] * 2) return [-PORTAL_AXES[0] + s - ARCH_CAP - ARCH_SIDE, -PORTAL_AXES[1]]
  return [PORTAL_AXES[0], -PORTAL_AXES[1] + s - ARCH_CAP - ARCH_SIDE - PORTAL_AXES[0] * 2]
}

function borderPhase(x, y) {
  const w = PORTAL_AXES[0], h = PORTAL_AXES[1]
  const angle = y < ARCH_SPRING ? x < 0 ? Math.PI : 0 : Math.atan2(y - ARCH_SPRING, x)
  const sideY = clamp(y, -h, ARCH_SPRING), baseX = clamp(x, -w, w)
  const candidates = [
    [Math.cos(angle) * w, ARCH_SPRING + Math.sin(angle) * w, angle * w],
    [-w, sideY, ARCH_CAP + ARCH_SPRING - sideY],
    [baseX, -h, ARCH_CAP + ARCH_SIDE + baseX + w],
    [w, sideY, ARCH_CAP + ARCH_SIDE + w * 2 + sideY + h],
  ]
  candidates.sort((a, b) => Math.hypot(x - a[0], y - a[1]) - Math.hypot(x - b[0], y - b[1]))
  return candidates[0][2] / ARCH_LENGTH
}

export function portalFrame(width, height, aspect = 1) {
  const radius = Math.min(width, height) * .34
  const imageWidth = Math.max(radius * 2 * PORTAL_AXES[0], radius * 2 * PORTAL_AXES[1] * aspect)
  return { radius, fit: [imageWidth / width, imageWidth / aspect / height] }
}

// Source pixels provide material only. Perimeter coverage, thickness and budget
// are independent of the source crop's area, depth, opacity and sample density.
export function portalParticles({ records, lens, aspect }, limit = 3600) {
  const border = []
  const scaleX = Math.max(PORTAL_AXES[0], PORTAL_AXES[1] * aspect)
  const scaleY = scaleX / aspect
  for (let offset = 0; offset < records.length; offset += 7) {
    const z = records[offset + 2]
    if (z <= 0) continue
    const x = (records[offset] / z * lens[0] + lens[2] - .5) * 2 * scaleX
    const y = -(records[offset + 1] / z * lens[1] + lens[3] - .5) * 2 * scaleY
    const distance = portalDistance(x, y)
    if (distance < -.14 || distance > .80 || records[offset + 6] < .12) continue
    border.push({ offset, phase: borderPhase(x, y) })
  }
  if (!border.length) return new Float32Array()
  border.sort((a,b)=>a.phase-b.phase)
  const count = Math.max(0, Math.floor(limit)), particles = new Float32Array(count * 7)
  let cursor = 0
  for (let index = 0; index < count; index++) {
    const route = index / count
    while (cursor + 1 < border.length && border[cursor + 1].phase < route) cursor++
    const before = route < border[0].phase ? border[border.length-1] : border[cursor]
    const after = route < border[0].phase ? border[0] : border[(cursor + 1) % border.length]
    const distance = phase => Math.min(Math.abs(phase-route),1-Math.abs(phase-route))
    const source = distance(before.phase) < distance(after.phase) ? before : after
    const phase = random(index + 31)
    const noise = random(index + 79001)
    // Two narrow streams; a smaller fraction of loose chips drifts outward.
    const lane = index % 7 === 0 ? .72 + noise * .28 : index % 2 ? .32 + noise * .18 : noise * .18
    particles.set([route * TAU, lane, phase, ...records.subarray(source.offset + 3, source.offset + 6), .46 + noise * .32], index * 7)
  }
  return particles
}

// Reproject side content towards the known source plane. This preserves its
// source rays rather than rotating an incomplete reconstruction into blind spots.
export function portalCompletion(distance) {
  return smoothRange(.08, .85, Math.abs(distance))
}

export function portalMaskPath(radius, centerX, centerY) {
  const width = radius * PORTAL_AXES[0], bottom = centerY + radius * PORTAL_AXES[1]
  const spring = centerY - radius * ARCH_SPRING
  return `M${centerX - width} ${bottom} L${centerX - width} ${spring} A${width} ${width} 0 0 1 ${centerX + width} ${spring} L${centerX + width} ${bottom} Z`
}

export const PORTAL_OVERSCAN = 1.04
export function portalViewportFit(width, height, sourceWidth, sourceHeight) {
  return Math.max(width / sourceWidth, height / sourceHeight) * PORTAL_OVERSCAN
}

