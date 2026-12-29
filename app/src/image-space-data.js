// The flow and its timing are presentation. Final scene depth and Gaussian
// attributes come from the selected PLY; no inference tensors are streamed.
const clamp = value => Math.max(0, Math.min(1, value))
export function depthAt(grid, columns, rows, u, v) {
  const x = clamp(u) * (columns - 1), y = clamp(v) * (rows - 1)
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(columns - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1)
  const a = grid[y0 * columns + x0] * (1 - (x - x0)) + grid[y0 * columns + x1] * (x - x0)
  const b = grid[y1 * columns + x0] * (1 - (x - x0)) + grid[y1 * columns + x1] * (x - x0)
  return a * (1 - (y - y0)) + b * (y - y0)
}

function smoothField(values, rgba, columns, rows, passes = 4) {
  for (let pass = 0; pass < passes; pass++) {
    const next = new Float32Array(values.length)
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
      const i = y * columns + x, k = i * 4
      let sum = values[i] * 2, weight = 2
      for (const j of [x ? i - 1 : -1, x + 1 < columns ? i + 1 : -1, y ? i - columns : -1, y + 1 < rows ? i + columns : -1]) {
        if (j < 0) continue
        const p = j * 4, distance = Math.abs(rgba[k] - rgba[p]) + Math.abs(rgba[k + 1] - rgba[p + 1]) + Math.abs(rgba[k + 2] - rgba[p + 2])
        const w = Math.exp(-distance / 45)
        sum += values[j] * w; weight += w
      }
      next[i] = sum / weight
    }
    values = next
  }
  return values
}

export function imageFlowField(rgba, columns, rows) {
  const rough = new Float32Array(columns * rows), edges = new Float32Array(rough.length)
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const i = y * columns + x, k = i * 4
    const light = (rgba[k] * .21 + rgba[k + 1] * .72 + rgba[k + 2] * .07) / 255
    rough[i] = .45 * y / Math.max(1, rows - 1) + .55 * (1 - light)
    const right = (y * columns + Math.min(columns - 1, x + 1)) * 4
    const below = (Math.min(rows - 1, y + 1) * columns + x) * 4
    let gradient = 0
    for (let c = 0; c < 3; c++) gradient += Math.abs(rgba[k + c] - rgba[right + c]) + Math.abs(rgba[k + c] - rgba[below + c])
    edges[i] = clamp(gradient / 180)
  }
  return { near: smoothField(rough, rgba, columns, rows), edges, columns, rows, measured: false }
}

const quantile = (sorted, q) => {
  const p = (sorted.length - 1) * q, a = Math.floor(p), b = Math.ceil(p)
  return sorted[a] + (sorted[b] - sorted[a]) * (p - a)
}

// This is a display surface reconstructed from final visible Gaussian centers.
// It is explicitly not the network's intermediate two-channel monodepth tensor.
export function sceneFlowField(samples, rgba, columns, rows) {
  const valid = samples.filter(s => Number.isFinite(s.depth) && s.depth > 0)
  if (!valid.length) throw new Error('场景没有可用深度')
  const ordered = valid.map(s => s.depth).sort((a, b) => a - b)
  const low = quantile(ordered, .02), high = quantile(ordered, .98)
  const values = new Float32Array(columns * rows), known = new Uint8Array(values.length), queue = new Uint32Array(values.length)
  let read = 0, write = 0
  for (const sample of valid) {
    const x = Math.min(columns - 1, Math.max(0, Math.floor(sample.u * columns)))
    const y = Math.min(rows - 1, Math.max(0, Math.floor(sample.v * rows))), i = y * columns + x
    const depth = Math.max(low, Math.min(high, sample.depth))
    if (!known[i]) { known[i] = 1; queue[write++] = i; values[i] = depth }
    else values[i] = Math.min(values[i], depth)
  }
  // Fill unobserved cells from spatial neighbours before smoothing. Leaving an
  // invented depth in individual holes made the old replay look perforated.
  while (read < write) {
    const i = queue[read++], x = i % columns, y = Math.floor(i / columns)
    for (const j of [x ? i - 1 : -1, x + 1 < columns ? i + 1 : -1, y ? i - columns : -1, y + 1 < rows ? i + columns : -1]) {
      if (j < 0 || known[j]) continue
      known[j] = 1; values[j] = values[i]; queue[write++] = j
    }
  }
  const depths = smoothField(values, rgba, columns, rows, 5)
  const nearDepth = quantile(ordered, .08), farDepth = quantile(ordered, .92)
  const range = Math.max(1e-6, 1 / nearDepth - 1 / farDepth)
  const near = Float32Array.from(depths, d => clamp((1 / d - 1 / farDepth) / range))
  const base = imageFlowField(rgba, columns, rows)
  return { ...base, near, depths, measured: true }
}

export function sourceRay(u, v, depth, metadata) {
  const [width, height] = metadata.image_size, K = metadata.intrinsic
  return [(u * width - K[0][2]) / K[0][0] * depth, -(v * height - K[1][2]) / K[1][1] * depth, -depth]
}
