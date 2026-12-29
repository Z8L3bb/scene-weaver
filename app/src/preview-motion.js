// Start from the user's current view with zero initial velocity.
export function previewMotion(anchor, seconds) {
  const time=Math.max(0,seconds),t=Math.min(1,time/.8),gain=t*t*(3-2*t)
  return {...anchor,yaw:anchor.yaw+Math.sin(time*.3)*.025*gain,
    pitch:anchor.pitch+(Math.cos(time*.3)-1)*.005*gain}
}
