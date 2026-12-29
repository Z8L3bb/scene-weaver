// Cover the final viewport, including fringes outside the source image.
export function frameGrid(aspect, budget = 24000) {
  if (!(aspect > 0) || !Number.isFinite(aspect)) throw new Error('无效的场景画幅')
  const columns = Math.min(budget, Math.max(1, Math.round(Math.sqrt(budget * aspect))))
  const rows = Math.max(1, Math.floor(budget / columns))
  const samples = []
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const u = (x + .5) / columns, v = (y + .5) / rows
    const hash = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
    const other = Math.sin(x * 269.5 + y * 183.3) * 43758.5453
    samples.push({ u, v, targetU: u + (hash - Math.floor(hash) - .5) * .64 / columns, targetV: v + (other - Math.floor(other) - .5) * .64 / rows })
  }
  return { columns, rows, samples }
}

// Capture immediately after the real render and before the presentation.
// No preserveDrawingBuffer requirement and no per-frame GPU readback.
export function captureSceneFrame(renderer, frame, viewRevision) {
  const source = renderer.domElement
  const scale = Math.min(1, Math.sqrt(3000000 / (source.width * source.height)))
  const width = Math.max(1, Math.round(source.width * scale)), height = Math.max(1, Math.round(source.height * scale))
  frame.image ||= document.createElement('canvas')
  if (frame.image.width !== width || frame.image.height !== height) { frame.image.width = width; frame.image.height = height }
  frame.image.getContext('2d').drawImage(source, 0, 0, width, height)
  frame.viewRevision = viewRevision
  frame.revision++
}
