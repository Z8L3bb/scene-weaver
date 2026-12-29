// Four presentation phases inspired by SHARP's encoder, depth/initializer,
// Gaussian decoder/composer and renderer. They are not inference percentages.
import { CLEANUP_START, FIRST_ARRIVAL, HANDOFF_END, LAST_ARRIVAL } from './gaussian-handoff.js'
import { READ_START, READ_END, DEPTH_END } from './source-flow.js'
export const GENERATION_PERIOD = 12
export const WAIT_POSITION = READ_END
export const REVEAL_DURATION = HANDOFF_END
export const CROSSFADE_START = CLEANUP_START
export const FINAL_YAW = .055
export function softEase(value) {
  const x = Math.max(0, Math.min(1, value))
  return x * x * x * (x * (x * 6 - 15) + 10)
}
const between = (a, b, t) => softEase((t - a) / (b - a))
export function spaceMotion(time, drift = 0) {
  const separation = between(READ_END, DEPTH_END, time)
  const shape = between(4.6, LAST_ARRIVAL, time)
  const stage = time < READ_END ? 0 : time < DEPTH_END ? 1 : time < FIRST_ARRIVAL ? 2 : 3
  return {
    time, stage, separation, shape,
    sampling: between(READ_START, READ_END, time),
    expansion: between(READ_START, READ_END, time),
    yaw: .62 * separation + drift * (1 - shape),
    pitch: -.06 * separation,
    scale: 1 - .18 * between(.8, 3.8, time),
    encoding: between(.25, .7, time) * (1 - between(4.3, 5.1, time)),
    depthCue: between(2.25, 3.1, time) * (1 - between(4.05, 4.55, time)),
    cloud: between(.25, 1.2, time),
    // The extraction mask consumes the image locally; depth has no photo layer.
    photo: 1 - between(READ_END, READ_END + .15, time),
    fade: between(CROSSFADE_START, REVEAL_DURATION, time),
  }
}
export function generationMotion(elapsed, progress = null) {
  const driven=Number.isFinite(progress)
  const time = driven ? WAIT_POSITION*Math.max(0,Math.min(1,progress)) : Math.min(Math.max(0, elapsed), WAIT_POSITION)
  const hold = Math.max(0, elapsed - WAIT_POSITION)
  const state = spaceMotion(time, .012 * Math.sin(hold * Math.PI * 2 / GENERATION_PERIOD))
  // Pending output only shows image information flowing. No inferred 3D surface
  // is claimed; the actual depth unfold starts after destination data arrives.
  const sampling=driven?Math.max(0,Math.min(1,progress)):state.sampling
  return { ...state, sampling, expansion:sampling, cloud:Math.min(1,sampling*4), stage: 0, separation: 0, yaw: 0, pitch: 0, depthCue: 0, shape: 0, scale: 1 - .06 * sampling, photo: 1 }
}
export function completionStart(elapsed) { return Math.min(Math.max(0, elapsed), WAIT_POSITION) }

// Data can arrive at any pose. Bring in actual depth without changing the
// photo, lens or geometry discontinuously on that first frame.
export function completionMotion(snapshot, time, elapsed) {
  const target = spaceMotion(time), mix = softEase(elapsed / 1.4)
  // Backend progress is linear while replay uses easing. Never un-extract
  // pixels or contract the cloud when switching between those two clocks.
  target.sampling = Math.max(snapshot.sampling, target.sampling)
  target.expansion = Math.max(snapshot.expansion, target.expansion)
  const result = { ...target }
  for (const key of ['sampling', 'expansion', 'separation', 'yaw', 'pitch', 'scale', 'encoding', 'depthCue', 'cloud', 'photo']) result[key] = snapshot[key] + (target[key] - snapshot[key]) * mix
  return result
}
