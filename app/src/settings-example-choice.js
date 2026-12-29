import { normalizeGeneration, aspects, presets } from './generation-settings.js'
export function settingsExample(settings, variation=1) {
  const value=normalizeGeneration(settings)
  const index=value.seed_mode==='fixed'?0:Math.abs(Math.trunc(variation)||0)%2
  return {id:`${value.aspect}-${value.preset}-${index}`,seed:[42,314159][index],steps:presets[value.preset].steps,size:aspects[value.aspect].size}
}
