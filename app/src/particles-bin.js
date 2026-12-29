// ---------------------------------------------------------------------------
// particles.bin decoder — 14-float SHARP vertex layout (Phase 8)
//
// Binary layout (little-endian):
//   offset 0:  uint32 count
//   offset 4:  count * 14 floats:
//       0: x          1: y          2: z
//       3: f_dc_0     4: f_dc_1     5: f_dc_2     (degree-0 spherical harmonics)
//       6: opacity                            (logit, decode with sigmoid)
//       7: scale_0      8: scale_1      9: scale_2 (log-scale, exp to sigma)
//       10: rot_0(w)   11: rot_1(x)   12: rot_2(y)  13: rot_3(z)
//
// Returns a plain object of typed arrays ready for Three.js BufferAttributes.
// ---------------------------------------------------------------------------

export const FLOATS_PER_RECORD = 14
export const STRIDE_BYTES = FLOATS_PER_RECORD * 4  // 56

export function decodeParticlesBin(buf, quality = 1.0) {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < 4) throw new Error('particles.bin header is missing')
  if (!Number.isFinite(quality) || quality <= 0 || quality > 1) throw new Error('quality must be in (0, 1]')
  const dv = new DataView(buf)
  const count = dv.getUint32(0, true)
  if (count === 0) throw new Error('particles.bin contains no particles')

  if (buf.byteLength !== 4 + count * STRIDE_BYTES) {
    throw new Error(
      `particles.bin too small: got ${buf.byteLength} bytes, ` +
      `need 4 + ${count} * ${STRIDE_BYTES} = ${4 + count * STRIDE_BYTES}`
    )
  }

  const want = Math.max(1, Math.min(count, Math.round(count * quality)))

  const positions = new Float32Array(want * 3)
  const colors    = new Float32Array(want * 3)
  const opacities = new Float32Array(want)
  const scales    = new Float32Array(want * 3)
  const rotations = new Float32Array(want * 4)

  let cx = 0, cy = 0, cz = 0
  let mnX = Infinity, mxX = -Infinity
  let mnY = Infinity, mxY = -Infinity
  let mnZ = Infinity, mxZ = -Infinity
  let vi = 0

  for (; vi < want; vi++) {
    const i = Math.floor(vi * count / want)
    const off = 4 + i * STRIDE_BYTES

    const x    = dv.getFloat32(off,     true)
    const y    = dv.getFloat32(off + 4,  true)
    const z    = dv.getFloat32(off + 8,  true)
    const r    = dv.getFloat32(off + 12, true)  // f_dc_0
    const g    = dv.getFloat32(off + 16, true)  // f_dc_1
    const b    = dv.getFloat32(off + 20, true)  // f_dc_2
    const op   = dv.getFloat32(off + 24, true)  // opacity logit
    const lsx  = dv.getFloat32(off + 28, true)  // log scale_0
    const lsy  = dv.getFloat32(off + 32, true)  // log scale_1
    const lsz  = dv.getFloat32(off + 36, true)  // log scale_2
    const rw   = dv.getFloat32(off + 40, true)  // rot w
    const rx   = dv.getFloat32(off + 44, true)  // rot x
    const ry   = dv.getFloat32(off + 48, true)  // rot y
    const rz   = dv.getFloat32(off + 52, true)  // rot z

    if (![x, y, z, r, g, b, lsx, lsy, lsz, rw, rx, ry, rz].every(Number.isFinite) || Number.isNaN(op)) {
      throw new Error(`Invalid Gaussian at record ${i}`)
    }
    const sigma = [Math.exp(lsx), Math.exp(lsy), Math.exp(lsz)]
    if (sigma.some(v => !Number.isFinite(Math.fround(v)) || Math.fround(v) <= 0) || Math.hypot(rw, rx, ry, rz) < 1e-8) {
      throw new Error(`Invalid Gaussian scale or rotation at record ${i}`)
    }

    positions[vi * 3]     = x
    positions[vi * 3 + 1] = y
    positions[vi * 3 + 2] = z

    // RGB = SH0 * sqrt(1 / (4*pi)) + 0.5
    colors[vi * 3]     = Math.max(0, Math.min(1, r * 0.28209479177387814 + 0.5))
    colors[vi * 3 + 1] = Math.max(0, Math.min(1, g * 0.28209479177387814 + 0.5))
    colors[vi * 3 + 2] = Math.max(0, Math.min(1, b * 0.28209479177387814 + 0.5))

    // Sigmoid on logit opacity
    opacities[vi] = 1.0 / (1.0 + Math.exp(-op))

    // exp(log_scale) → sigma
    scales[vi * 3]     = Math.exp(lsx)
    scales[vi * 3 + 1] = Math.exp(lsy)
    scales[vi * 3 + 2] = Math.exp(lsz)

    rotations[vi * 4]     = rw
    rotations[vi * 4 + 1] = rx
    rotations[vi * 4 + 2] = ry
    rotations[vi * 4 + 3] = rz

    cx += x; cy += y; cz += z
    mnX = Math.min(mnX, x); mxX = Math.max(mxX, x)
    mnY = Math.min(mnY, y); mxY = Math.max(mxY, y)
    mnZ = Math.min(mnZ, z); mxZ = Math.max(mxZ, z)
  }

  const center = { x: cx / vi, y: cy / vi, z: cz / vi }
  const sceneScale = Math.max(1e-6, mxX - mnX, mxY - mnY, mxZ - mnZ) * 0.5

  return {
    positions,
    colors,
    opacities,
    scales,
    rotations,
    total: count,
    rendered: vi,
    center,
    sceneScale,
  }
}

// ---------------------------------------------------------------------------
// camera.json helper — derive Three.js PerspectiveCamera FOV from intrinsic
// ---------------------------------------------------------------------------
export function fovFromIntrinsic(intrinsic, image_size) {
  const fy = intrinsic[1][1]
  const H  = image_size ? image_size[1] : 768
  return 2 * Math.atan(H / 2 / fy) * (180 / Math.PI)
}
