// Presentation geometry: source colors keep their image coordinates while
// depth adds a third coordinate. This normalized relief is a visual aid.
export const DEPTH_SPAN = 1.3
export const READ_START = .25
export const READ_END = 2.2
export const DEPTH_END = 4.3
export function sampleWidthFactor(aspect, viewportAspect, scale, expansion) {
  const halfHeight=Math.max(1,aspect/viewportAspect)
  const sourceHalfWidth=scale*aspect/(halfHeight*viewportAspect)
  const full=Math.max(1,.94/Math.max(.001,sourceHalfWidth))
  return 1+(full-1)*Math.max(0,Math.min(1,expansion))
}
export function sourceDepthPosition(x, y, nearDepth, separation) {
  return [x, y, (nearDepth - .5) * DEPTH_SPAN * separation]
}
export function readCoordinate(u, v) { return u + .028 * Math.sin(v * Math.PI * 2) }
export function colorExtracted(u, v, progress) {
  const front = -.08 + 1.16 * progress
  const x = Math.max(0, Math.min(1, (front - readCoordinate(u, v) + .045) / .09))
  return x * x * (3 - 2 * x)
}
export const READ_SHADER = `
  float readCoordinate(vec2 uv) { return uv.x+.028*sin(uv.y*6.2831853); }
  float colorExtracted(vec2 uv,float progress) {
    float front=-.08+1.16*progress;
    return 1.0-smoothstep(front-.045,front+.045,readCoordinate(uv));
  }
`
