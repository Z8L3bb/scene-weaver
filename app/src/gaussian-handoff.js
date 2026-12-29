// Shared schedule for particle movement and surface density at its endpoint.
// A landed Gaussian grows in place to form the corresponding scene details.
export const SPLASH_START = 4.3
export const FLIGHT_DURATION = 2.35
export const MAX_ARRIVAL_DELAY = .9
export const REGION_DURATION = 1.2
export const FIRST_ARRIVAL = SPLASH_START + FLIGHT_DURATION
export const LAST_ARRIVAL = FIRST_ARRIVAL + MAX_ARRIVAL_DELAY
export const CLEANUP_START = LAST_ARRIVAL + REGION_DURATION
export const HANDOFF_END = CLEANUP_START + .85
const clamp = x => Math.max(0, Math.min(1, x))
const ease = value => { const x=clamp(value); return clamp(x*x*x*(x*(x*6-15)+10)) }
export function arrivalDelay(u, v, nearDepth) {
  const radius=clamp(Math.hypot((u-.5)*1.4,(v-.5)*1.1)*1.4)
  return MAX_ARRIVAL_DELAY * clamp((1-clamp(nearDepth))*.55+radius*.45)
}
export function splatTransition(time, delay) {
  const progress=clamp((time-(SPLASH_START+delay))/FLIGHT_DURATION)
  const travel=ease((progress-.24)/.76)
  return { travel, spread:ease(progress/.34)*(1-travel), reveal:ease((time-(FIRST_ARRIVAL+delay))/REGION_DURATION) }
}
// Embed the same constants/easing in the GPU passes so density growth cannot
// precede the corresponding particle's arrival.
export const HANDOFF_SHADER = `
  float handoffEase(float value) { float x=clamp(value,0.0,1.0); return clamp(x*x*x*(x*(x*6.0-15.0)+10.0),0.0,1.0); }
  float arrivalDelayAt(vec2 uv,float nearDepth) {
    float radius=clamp(length((uv-.5)*vec2(1.4,1.1))*1.4,0.0,1.0);
    return ${MAX_ARRIVAL_DELAY.toFixed(4)}*clamp((1.0-clamp(nearDepth,0.0,1.0))*.55+radius*.45,0.0,1.0);
  }
  float particleProgress(float time,float delay) { return clamp((time-(${SPLASH_START.toFixed(4)}+delay))/${FLIGHT_DURATION.toFixed(4)},0.0,1.0); }
  float particleTravel(float time,float delay) { return handoffEase((particleProgress(time,delay)-.24)/.76); }
  float regionReveal(float time,float delay) { return handoffEase((time-(${FIRST_ARRIVAL.toFixed(4)}+delay))/${REGION_DURATION.toFixed(4)}); }
  float particleSpread(float time,float delay) { return handoffEase(particleProgress(time,delay)/.34)*(1.0-particleTravel(time,delay)); }
`
