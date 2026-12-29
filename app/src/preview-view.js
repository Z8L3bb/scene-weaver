const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

// Feather the interaction near the doorway, instead of snapping at a rectangle.
export function previewPointerWeight(x, y) {
  const edge=Math.max(Math.abs(x)/1.25,Math.abs(y)/1.38)
  const t=clamp((1-edge)/.3,0,1)
  return t*t*(3-2*t)
}

export function advancePreviewView(current, target, elapsed) {
  const blend = 1 - Math.exp(-10 * clamp(elapsed, 0, .1))
  return {
    x: current.x + (clamp(target.x, -1, 1) - current.x) * blend,
    y: current.y + (clamp(target.y, -1, 1) - current.y) * blend,
  }
}

// Source-camera translation with an off-axis lens keeps the focus plane still.
// Closer reconstructions get smaller translations to avoid exposing large gaps.
export function previewCameraOffset(view, time, near = .55, focus = 1, reduced = false) {
  if (reduced || focus <= 0) return [0, 0]
  const limit = clamp(near * .05, .006, .03) * clamp(focus, 0, 1) ** 2
  return [
    clamp(view.x * .4 + Math.sin(time * .24) * .12, -1, 1) * limit,
    clamp(view.y * .4 + Math.cos(time * .19) * .09, -1, 1) * limit * .6,
  ]
}

export function previewDoorTilt(view, near = .55, focus = 1, reduced = false) {
  if(reduced || focus<=0)return {yaw:0,pitch:0,lift:0}
  const limit=clamp(near*.035,.004,.026)*clamp(focus,0,1)**2
  return {yaw:clamp(view.x,-1,1)*limit,pitch:clamp(view.y,-1,1)*limit*.55,lift:Math.hypot(clamp(view.x,-1,1),clamp(view.y,-1,1))*.012*focus}
}
