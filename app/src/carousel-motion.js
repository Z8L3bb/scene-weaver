export const wrapIndex = (index, count) => count > 0 ? ((index % count) + count) % count : 0

export function nearestTurn(index, current, count) {
  if (count < 2) return 0
  return index + Math.round((current - index) / count) * count
}

// A front-facing gallery: neighbors follow the collection order and share a
// threshold. Distant doors fade before an index wraps behind the exhibition.
export function carouselPose(index, turn, count, width, height) {
  const camera = Math.max(900, width * .8)
  const distance = nearestTurn(index, turn, count) - turn
  const d = Math.abs(distance)
  const z = camera * (.26 * d + .18 * d * d)
  const scale = camera / (camera + z)
  const screenX = count === 2
    ? width * .31 * (Math.sin(distance * Math.PI) * .35 + (Math.cos(distance * Math.PI) - 1) * .55)
    : width * (width < 650 ? .64 : .31) * distance
  const foot = Math.min(width * (width < 650 ? .86 : .84), 760, height * (width < 650 ? .90 : .92)) * .34 * 1.10
  const screenY = foot * (1 - scale)
  const boundary = Math.min(2.3, count / 2)
  const fade = count < 3 ? 1 : Math.max(0, Math.min(1, (boundary - d) / .35))
  const yaw=count===2 ? -Math.sin(distance*Math.PI)*.24 : -Math.atan(distance*.27)
  return { x:screenX/scale, y:-screenY/scale, z, camera, scale, screenX, screenY, yaw, emphasis:(.35+.65*Math.exp(-d*.62))*fade, distance, visible:fade>.001 }
}

export function advanceCarousel(position, velocity, target, elapsed) {
  const dt = Math.min(.06, Math.max(0, elapsed)), omega = 7.5
  const offset = position - target, coefficient = velocity + omega * offset
  const decay = Math.exp(-omega * dt)
  const next = target + (offset + coefficient * dt) * decay
  const speed = (velocity - omega * coefficient * dt) * decay
  return Math.abs(next - target) < .0003 && Math.abs(speed) < .003 ? { position: target, velocity: 0 } : { position: next, velocity: speed }
}
