import logoUrl from './assets/scene-weaver-mark-inverse.svg'
import { createIntroTextMotion } from './intro-text-motion.js'

const rippleCount = 4
const rippleLifetime = 1.2
const wakeCount = 16
const wakeLifetime = 2.4

// This entry is deliberately independent of Three/Spark and the model workflow.
// Only its completion opens the workbench and starts project restoration.
const vertexSource = `
precision mediump float;
attribute vec3 aTarget;
attribute vec3 aNormal;
attribute vec4 aSeed;
attribute float aKind;
uniform float uTime;
uniform float uAspect;
uniform float uRatio;
uniform float uHeight;
uniform float uGlow;
uniform vec2 uPointer;
uniform vec2 uPointerVelocity;
uniform float uPointerStrength;
uniform float uPointerTurn;
uniform vec4 uRipples[${rippleCount}];
uniform vec4 uWakeSegments[${wakeCount}];
uniform vec4 uWakeStates[${wakeCount}];
varying vec3 vColor;
varying float vAlpha;

float ease(float start, float end, float value) {
  float x = clamp((value - start) / (end - start), 0.0, 1.0);
  return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}

// Five spatial arrangements share the same particles and crossfade over two seconds.
vec3 flowShape(float style, float t, vec4 seed) {
  float angle = seed.x * 6.283185;
  float strand = seed.y * 6.283185;
  float x = (seed.x - 0.5) * 12.0;
  if (style < 0.5) {
    return vec3(x + sin(t * 0.24 + strand) * 0.5,
      sin(x * 0.63 - t * 0.34 + strand * 0.14) * (0.32 + seed.z * 0.20)
        + sin(x * 1.5 + strand - t * 0.4) * 0.12,
      cos(x * 0.55 + strand) * 0.8);
  }
  if (style < 1.5) {
    float orbit = angle + t * 0.22;
    float radius = 1.85 + seed.z * 0.65;
    return vec3(cos(orbit) * radius, sin(orbit) * radius * 0.44,
      sin(orbit) * radius * 0.56 + sin(strand) * 0.08);
  }
  if (style < 2.5) {
    float coil = x * 1.24 - t * 0.55 + step(0.5, seed.y) * 3.14159;
    float radius = 0.43 + seed.z * 0.16;
    return vec3(x * 0.72, sin(coil) * radius, cos(coil) * radius);
  }
  if (style < 3.5) {
    return vec3(x * 0.9,
      sin(x * 0.68 + t * 0.3) * 0.62 + (seed.y - 0.5) * 0.6
        + sin(x * 1.7 - t * 0.45 + strand) * 0.12,
      cos(x * 0.47 + t * 0.2 + strand * 0.16) * 0.65);
  }
  float radius = 2.15 + seed.z * 1.3 + sin(t * 0.30 + strand) * 0.25;
  angle += t * 0.08 + radius * 0.12;
  return vec3(cos(angle) * radius, sin(angle) * radius * 0.6, sin(strand + t * 0.2) * 0.5);
}

vec3 logoShape(float style, vec3 target, vec4 seed, float t, float pulse) {
  float angle = seed.x * 6.283185;
  float strand = seed.y * 6.283185;
  float x = (seed.x - 0.5) * 6.4;
  vec3 cloud;
  if (style < 0.5) {
    cloud = vec3(x + sin(t * 0.35 + strand) * 0.35,
      sin(x * 1.1 - t * 0.6) * 0.72 + sin(strand) * 0.30,
      cos(x * 0.8 - t * 0.4) * 0.90 + cos(strand) * 0.34);
  } else if (style < 1.5) {
    float orbit = angle + t * 0.48;
    float radius = 1.92 + cos(strand) * (0.18 + seed.z * 0.08);
    cloud = vec3(cos(orbit) * radius,
      sin(orbit) * radius * 0.60 + sin(strand) * 0.18,
      sin(orbit) * radius * 0.65 - sin(strand) * 0.14);
  } else if (style < 2.5) {
    float coil = x * 1.7 - t * 0.65 + step(0.5, seed.y) * 3.14159;
    float radius = 0.62 + seed.z * 0.20;
    cloud = vec3(x * 0.9, sin(coil) * radius, cos(coil) * radius * 1.40);
  } else if (style < 3.5) {
    cloud = vec3(x,
      sin(x * 0.9 + t * 0.5 + strand * 0.12) * 0.88 + (seed.y - 0.5) * 0.45,
      cos(x * 0.7 - t * 0.3 + strand * 0.2) * 1.05 + (seed.z - 0.5) * 0.24);
  } else {
    float orbit = angle + t * 0.16;
    float radius = (0.28 + pow(seed.z, 0.70) * 2.7)
      * (0.86 + 0.14 * cos(orbit * 6.0 - t * 0.2));
    cloud = vec3(cos(orbit) * radius, sin(orbit) * radius * 0.56,
      cos(strand + t * 0.35) * sqrt(max(0.0, 1.0 - pow(seed.z, 1.4))) * 1.05);
  }
  // Every logo particle leaves its silhouette, then returns to its sampled pixel.
  // Stagger the journey slightly so the outline dissolves and rebuilds organically.
  float release = ease(0.10, 0.94, pulse + (seed.w - 0.5) * 0.12);
  return mix(target, cloud, release);
}

vec3 shapeNormal(float style, float t, vec4 seed, vec3 p, float kind) {
  float strand = seed.y * 6.283185;
  if (style < 0.5) return normalize(vec3(sin(p.x * 0.8 - t * 0.4) * 0.35, sin(strand), cos(strand)));
  if (style < 1.5) {
    float orbit = seed.x * 6.283185 + t * (kind < 0.5 ? 0.48 : 0.22);
    return normalize(vec3(cos(orbit) * cos(strand),
      sin(orbit) * cos(strand) * 0.60 + sin(strand) * 0.80,
      sin(orbit) * cos(strand) * 0.65 - sin(strand) * 0.60));
  }
  if (style < 2.5) {
    float x = (seed.x - 0.5) * (kind < 0.5 ? 6.4 : 12.0);
    float coil = x * (kind < 0.5 ? 1.7 : 1.24) - t * (kind < 0.5 ? 0.65 : 0.55)
      + step(0.5, seed.y) * 3.14159;
    return normalize(vec3(-0.18, sin(coil), cos(coil)));
  }
  if (style < 3.5) return normalize(vec3(sin(p.x * 0.7 - t * 0.3 + strand * 0.2) * 0.65, -0.12, 1.0));
  return normalize(vec3(p.x * 0.16, p.y * 0.38, p.z + 0.001));
}

void main() {
  float t = uTime;
  float forming = ease(0.0, 4.2, t);
  float cycle = mod(max(0.0, t - 4.0), 60.0);
  float style = floor(cycle / 12.0);
  float local = mod(cycle, 12.0);
  float nextStyle = mod(style + 1.0, 5.0);
  float transition = ease(9.5, 12.0, local);
  float sweep = ease(1.4, 4.8, local) * (1.0 - ease(6.5, 10.2, local));
  vec3 p = aTarget;
  vec3 normal = aNormal;
  float size = 1.2 + aSeed.z * 1.4;
  vAlpha = 0.5;
  vColor = mix(vec3(0.30, 0.58, 0.86), vec3(0.76, 0.90, 1.0), aSeed.w);
  if (aKind < 0.5) {
    float gather = ease(0.25 + aSeed.z * 0.7, 3.65 + aSeed.w * 0.55, t);
    float incoming = aSeed.x * 6.283185 + (1.0 - gather) * (0.5 + aSeed.z * 0.8 + t * 0.12);
    float radius = 2.7 + aSeed.y * 2.6;
    vec3 scattered = vec3(cos(incoming) * radius, sin(incoming) * radius * 0.48,
      sin(aSeed.y * 6.283185 + t * 0.2) * 1.2);
    p = mix(logoShape(style, aTarget, aSeed, t, sweep),
      logoShape(nextStyle, aTarget, aSeed, t, sweep), transition);
    vec3 cloudNormal = normalize(mix(shapeNormal(style, t, aSeed, p, aKind),
      shapeNormal(nextStyle, t, aSeed, p, aKind), transition) + vec3(0.0, 0.0, 0.001));
    float release = ease(0.10, 0.94, sweep + (aSeed.w - 0.5) * 0.12);
    normal = normalize(mix(aNormal, cloudNormal, release) + vec3(0.0, 0.0, 0.001));
    normal = normalize(mix(normalize(scattered), normal, gather) + vec3(0.0, 0.0, 0.001));
    p = mix(scattered, p, gather);
    float wave = sin(p.x * 1.15 + p.y * 0.8 - t * 0.46);
    float fluidity = 0.035 + sweep * 0.075;
    p.z += wave * 0.14 * forming;
    p.xy += vec2(sin(p.y * 1.6 + t * 0.38), sin(p.x * 1.4 - t * 0.42) * 0.7) * fluidity;
    p.xy += vec2(sin(t * 0.18), cos(t * 0.21)) * 0.025;
    p *= 1.0 + sin(t * 0.42) * 0.038;
    vAlpha = mix(0.10, 0.78, forming) * mix(1.0, 0.72, sweep);
    float shimmer = pow(max(0.0, sin(p.y * 1.7 + p.x * 1.4 - t * 0.6)), 6.0);
    vColor = mix(vColor, vec3(0.91, 0.97, 1.0), shimmer * 0.25);
    if (aSeed.w > 0.92) vColor = vec3(0.88, 0.96, 1.0);
  } else if (aKind < 1.5) {
    p = mix(flowShape(style, t, aSeed), flowShape(nextStyle, t, aSeed), transition);
    normal = normalize(mix(shapeNormal(style, t, aSeed, p, aKind),
      shapeNormal(nextStyle, t, aSeed, p, aKind), transition) + vec3(0.0, 0.0, 0.001));
    float envelope = 0.25 + 0.75 * pow(max(0.0, sin(aSeed.x * 3.14159)), 1.5);
    vAlpha = envelope * (0.14 + sweep * 0.19) * (0.35 + forming * 0.65);
    vColor = aSeed.w > 0.94 ? vec3(0.75, 0.94, 1.0) : mix(vec3(0.18, 0.40, 0.70), vec3(0.48, 0.72, 0.90), aSeed.z);
    size = 1.35;
  } else {
    p = vec3((aSeed.x - 0.5) * 14.0, (aSeed.y - 0.5) * 8.5, -2.0);
    p.x += sin(t * 0.13 + aSeed.z * 6.28) * 0.18;
    p.y += t * (0.005 + aSeed.w * 0.012);
    p.y = mod(p.y + 4.25, 8.5) - 4.25;
    vAlpha = 0.08 + 0.09 * sin(t * 0.6 + aSeed.z * 6.28);
    vColor = mix(vec3(0.24, 0.48, 0.88), vec3(0.78, 0.90, 1.0), aSeed.w);
    size = 0.7 + aSeed.z * 0.8;
  }
  if (aKind < 1.5) {
    float yaw = 0.26 + sin(t * 0.23) * 0.18;
    float pitch = -0.10 + sin(t * 0.17) * 0.09;
    p = vec3(cos(yaw) * p.x + sin(yaw) * p.z, p.y, -sin(yaw) * p.x + cos(yaw) * p.z);
    normal = vec3(cos(yaw) * normal.x + sin(yaw) * normal.z, normal.y,
      -sin(yaw) * normal.x + cos(yaw) * normal.z);
    p = vec3(p.x, cos(pitch) * p.y - sin(pitch) * p.z, sin(pitch) * p.y + cos(pitch) * p.z);
    normal = vec3(normal.x, cos(pitch) * normal.y - sin(pitch) * normal.z,
      sin(pitch) * normal.y + cos(pitch) * normal.z);
    float lighting = 0.50 + 0.50 * max(0.0, dot(normal, normalize(vec3(-0.45, 0.65, 1.0))))
      + 0.12 * max(0.0, dot(normal, normalize(vec3(0.80, -0.15, 0.30))));
    float near = smoothstep(-1.6, 1.5, p.z);
    float rim = pow(max(0.0, 1.0 - abs(normal.z)), 2.5);
    vColor *= lighting * mix(0.72, 1.18, near);
    vColor += vec3(0.18, 0.38, 0.58) * rim * 0.22;
    vAlpha *= mix(0.80, 1.18, near);
    size *= mix(0.78, 1.18, near);
  }
  float fit = min(1.0, uAspect * 1.1);
  float depth = 5.8 - p.z;
  vec2 projected = vec2(p.x / uAspect, p.y) * 2.24 * fit / depth;
  projected.y += 0.22;
  // CSS pixels keep the local interaction the same size on every screen.
  vec2 screenScale = vec2(uAspect, 1.0) * uHeight * 0.5;
  vec2 offset = (projected - uPointer) * screenScale;
  float distance = length(offset);
  float influence = 1.0 - smoothstep(0.0, 40.0, distance);
  float energy = influence * uPointerStrength;
  float speed = length(uPointerVelocity);
  float response = aKind < 0.5 ? 1.0 : aKind < 1.5 ? 0.85 : 0.30;
  vec2 follow = -offset * 0.32;
  vec2 drag = uPointerVelocity / max(speed, 0.001) * 44.0;
  vec2 displacement = (follow + drag) * energy * response;
  // The user's turn rotates nearby particles along an arc, then relaxes back to zero.
  float turn = uPointerTurn * energy * response * 2.2;
  vec2 rotatedOffset = vec2(cos(turn) * offset.x - sin(turn) * offset.y,
    sin(turn) * offset.x + cos(turn) * offset.y);
  displacement += rotatedOffset - offset;
  float rippleLight = 0.0;
  for (int i = 0; i < ${rippleCount}; i++) {
    vec4 ripple = uRipples[i];
    if (ripple.z >= 0.0 && ripple.w > 0.0) {
      vec2 fromRipple = (projected - ripple.xy) * screenScale;
      float radius = length(fromRipple);
      if (radius < 42.0) {
        vec2 outward = fromRipple / max(radius, 1.0);
        float front = 4.0 + ripple.z * 20.0;
        float width = 8.0 + ripple.z * 2.5;
        float phase = (radius - front) / width;
        float envelope = smoothstep(0.0, 0.20, ripple.z)
          * (1.0 - smoothstep(0.25, ${rippleLifetime.toFixed(1)}, ripple.z))
          * (1.0 - smoothstep(28.0, 42.0, radius));
        float alignment = dot(outward, uPointerVelocity / max(speed, 0.001));
        float wake = 0.45 + 0.55 * alignment * alignment;
        // The wave pushes and releases particles on either side of its travelling crest.
        float crest = sin(phase * 1.8) * exp(-phase * phase * 0.65)
          * envelope * ripple.w * wake;
        displacement += outward * crest * 2.8 * response;
        rippleLight += abs(crest) * 0.010;
      }
    }
  }
  // Remember the carried strip, so the silhouette stays disturbed after the cursor passes.
  vec2 carried = vec2(0.0);
  float carriedWeight = 0.0;
  for (int i = 0; i < ${wakeCount}; i++) {
    vec4 state = uWakeStates[i];
    if (state.w > 0.0) {
      vec4 segment = uWakeSegments[i];
      vec2 span = (segment.zw - segment.xy) * screenScale;
      vec2 fromStart = (projected - segment.xy) * screenScale;
      float progress = clamp(dot(fromStart, span) / max(dot(span, span), 0.01), 0.0, 1.0);
      vec2 fromPath = fromStart - span * progress;
      float radius = length(fromPath);
      if (radius < 40.0) {
        float age = state.x + state.y * (1.0 - progress);
        float phase = (radius - 3.0 - age * 12.0) / 7.5;
        float envelope = smoothstep(0.0, 0.12, state.x)
          * (1.0 - smoothstep(0.25, ${wakeLifetime.toFixed(1)}, age))
          * (1.0 - smoothstep(26.0, 40.0, radius));
        float grip = ease(0.0, 0.12, state.x) * (1.0 - ease(0.30, ${wakeLifetime.toFixed(1)}, age))
          * (1.0 - smoothstep(0.0, 40.0, radius));
        vec2 direction = span / max(length(span), 1.0);
        carried += (direction * 34.0 + fromPath * 0.20) * grip * state.z * response;
        carriedWeight += grip;
        float crest = sin(phase * 1.9) * exp(-phase * phase * 0.7) * envelope * state.z;
        displacement += fromPath / max(radius, 1.0) * crest * 3.5 * response;
        rippleLight += abs(crest) * 0.006;
      }
    }
  }
  // Blend crossing strokes instead of piling their pull into a solid knot of particles.
  displacement += carried / max(1.0, carriedWeight);
  // A soft limit lets overlapping waves blend without a sudden change in their strength.
  displacement *= 34.0 / sqrt(1156.0 + dot(displacement, displacement));
  projected += displacement / screenScale;
  vColor = mix(vColor, vec3(0.85, 0.96, 1.0), min(0.06, energy * 0.035 + rippleLight));
  // Keep the copy and entry hint clear even during the outward starburst.
  if (aKind < 0.5) vAlpha *= smoothstep(-0.49, -0.39, projected.y) * (1.0 - smoothstep(0.88, 1.04, projected.y));
  else vAlpha *= smoothstep(-0.40, -0.22, projected.y) * (1.0 - smoothstep(0.78, 1.05, projected.y));
  // Perspective depth lets foreground points hide rear surfaces and the far side of loops.
  float projectedDepth = (15.0 + 0.5) / (15.0 - 0.5) - (2.0 * 15.0 * 0.5) / ((15.0 - 0.5) * depth);
  gl_Position = vec4(projected, projectedDepth, 1.0);
  gl_PointSize = size * uRatio * 5.8 / depth * mix(1.0, 3.4, uGlow);
  vAlpha *= mix(1.0, 0.055, uGlow);
}`

const fragmentSource = `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;
uniform float uGlow;
void main() {
  float radius = length(gl_PointCoord - 0.5) * 2.0;
  if (radius > 1.0) discard;
  // The depth-writing core stays small; its translucent glow never blocks another particle.
  if (uGlow < 0.5 && (radius > 0.78 || vAlpha < 0.025)) discard;
  float halo = exp(-radius * radius * 5.0);
  float core = exp(-radius * radius * 24.0);
  vec3 color = vColor + vec3(0.40, 0.52, 0.62) * core;
  gl_FragColor = vec4(color, halo * vAlpha);
}`

function particlesForLogo(img) {
  const sample = document.createElement('canvas')
  sample.width = sample.height = 300
  const context = sample.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Logo sampling unavailable')
  context.drawImage(img, 0, 0, 300, 300)
  const { data } = context.getImageData(0, 0, 300, 300)
  const points = []
  const mask = new Uint8Array(300 * 300), distances = new Float32Array(300 * 300)
  let minX = 300, minY = 300, maxX = 0, maxY = 0
  for (let y = 1; y < 299; y++) for (let x = 1; x < 299; x++) {
    const index = (y * 300 + x) * 4
    if (data[index + 3] < 100 || data[index] + data[index + 1] + data[index + 2] < 360) continue
    mask[y * 300 + x] = 1; distances[y * 300 + x] = 300
    points.push([x, y]); minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y)
  }
  if (!points.length) throw new Error('Logo has no visible pixels')
  // Distance to the silhouette supplies a rounded bevel and outward side normals.
  for (let y = 1; y < 299; y++) for (let x = 1; x < 299; x++) {
    const i = y * 300 + x
    if (mask[i]) distances[i] = Math.min(distances[i], distances[i - 1] + 1, distances[i - 300] + 1,
      distances[i - 301] + Math.SQRT2, distances[i - 299] + Math.SQRT2)
  }
  for (let y = 298; y > 0; y--) for (let x = 298; x > 0; x--) {
    const i = y * 300 + x
    if (mask[i]) distances[i] = Math.min(distances[i], distances[i + 1] + 1, distances[i + 300] + 1,
      distances[i + 301] + Math.SQRT2, distances[i + 299] + Math.SQRT2)
  }
  const edges = points.filter(([x, y]) => distances[y * 300 + x] < 1.5)
  let seed = 42137
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
  const logoCount = matchMedia('(max-width: 650px)').matches ? 15500 : 24500
  const trailCount = 10500, starCount = 650, total = logoCount + trailCount + starCount
  const targets = new Float32Array(total * 3), normals = new Float32Array(total * 3), seeds = new Float32Array(total * 4), kinds = new Float32Array(total)
  const span = Math.max(maxX - minX, maxY - minY), cx = (minX + maxX) / 2, cy = (minY + maxY) / 2
  for (let i = 0; i < total; i++) {
    if (i < logoCount) {
      const selection = random(), side = selection < 0.22
      const samples = side ? edges : points
      const fraction = side ? selection / 0.22 : (selection - 0.22) / 0.78
      const [x, y] = samples[Math.floor(fraction * samples.length)]
      targets[i * 3] = (x - cx + random() - 0.5) / span * 2.85
      targets[i * 3 + 1] = (cy - y + random() - 0.5) / span * 2.85
      const layer = random(), index = y * 300 + x
      let nx = distances[index - 1] - distances[index + 1]
      let ny = distances[index + 300] - distances[index - 300]
      if (Math.hypot(nx, ny) < 0.001) { nx = x - cx; ny = cy - y }
      const length = Math.max(0.001, Math.hypot(nx, ny))
      nx /= length; ny /= length
      if (side) {
        targets[i * 3 + 2] = (layer - 0.5) * 0.44
        normals[i * 3] = nx; normals[i * 3 + 1] = ny
      } else {
        const inset = Math.min(1, distances[index] / 8)
        const rounded = Math.sqrt(1 - (1 - inset) ** 2), face = layer < 0.24 ? -1 : 1
        targets[i * 3 + 2] = face * (0.22 + 0.12 * rounded)
        normals[i * 3] = nx * (1 - inset); normals[i * 3 + 1] = ny * (1 - inset)
        normals[i * 3 + 2] = face * rounded
      }
    }
    for (let k = 0; k < 4; k++) seeds[i * 4 + k] = random()
    kinds[i] = i < logoCount ? 0 : i < logoCount + trailCount ? 1 : 2
  }
  return { targets, normals, seeds, kinds, total }
}

function createParticleRenderer(canvas, particles) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: true, powerPreference: 'low-power' })
  if (!gl) throw new Error('WebGL unavailable')
  const resources = []
  const program = gl.createProgram()
  const shaders = []
  let frame = 0, disposed = false, active = true, visibleTime = 0, previousTime = null, drawn = 0
  function cleanup(loseContext = false) {
    cancelAnimationFrame(frame); frame = 0
    for (const buffer of resources) gl.deleteBuffer(buffer)
    for (const shader of shaders) gl.deleteShader(shader)
    gl.deleteProgram(program)
    if (loseContext) gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
      const shader = gl.createShader(type); shaders.push(shader)
      gl.shaderSource(shader, source); gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Intro shader compilation failed')
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Intro shader linking failed')
    gl.useProgram(program)
    for (const [name, data, size] of [['aTarget', particles.targets, 3], ['aNormal', particles.normals, 3], ['aSeed', particles.seeds, 4], ['aKind', particles.kinds, 1]]) {
      const buffer = gl.createBuffer(); resources.push(buffer)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      const location = gl.getAttribLocation(program, name)
      gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0)
    }
  } catch (error) { cleanup(); throw error }
  const time = gl.getUniformLocation(program, 'uTime'), aspect = gl.getUniformLocation(program, 'uAspect'), ratio = gl.getUniformLocation(program, 'uRatio')
  const glow = gl.getUniformLocation(program, 'uGlow')
  const heightLocation = gl.getUniformLocation(program, 'uHeight')
  const pointerLocation = gl.getUniformLocation(program, 'uPointer')
  const velocityLocation = gl.getUniformLocation(program, 'uPointerVelocity')
  const strengthLocation = gl.getUniformLocation(program, 'uPointerStrength')
  const turnLocation = gl.getUniformLocation(program, 'uPointerTurn')
  const rippleLocation = gl.getUniformLocation(program, 'uRipples[0]')
  const wakeSegmentLocation = gl.getUniformLocation(program, 'uWakeSegments[0]')
  const wakeStateLocation = gl.getUniformLocation(program, 'uWakeStates[0]')
  const ripples = Array.from({ length: rippleCount }, () => ({ age: -1 }))
  const rippleData = new Float32Array(rippleCount * 4)
  const wakes = Array.from({ length: wakeCount }, () => ({ x: 0, y: 0, endX: 0, endY: 0, age: -1, duration: 0, strength: 0 }))
  const wakeSegments = new Float32Array(wakeCount * 4), wakeStates = new Float32Array(wakeCount * 4)
  let nextRipple = 0, lastRippleAt = -Infinity
  let nextWake = 0, wakeX = 0, wakeY = 0, lastWakeAt = 0, wakePrimed = false
  const pointerListeners = new AbortController()
  const pointer = { x: 0, y: 0, targetX: 0, targetY: 0, vx: 0, vy: 0, inputVX: 0, inputVY: 0,
    strength: 0, targetStrength: 0, turn: 0, targetTurn: 0, headingX: 0, headingY: 0, hasHeading: false,
    inside: false, lastMove: 0 }
  const surface = canvas.parentElement
  const textMotion = createIntroTextMotion(surface)
  function resetPointer() {
    pointer.inside = false; pointer.lastMove = 0
    pointer.vx = pointer.vy = pointer.strength = 0
    pointer.inputVX = pointer.inputVY = pointer.targetStrength = 0
    pointer.turn = pointer.targetTurn = 0; pointer.hasHeading = false
    textMotion.clear()
    for (const ripple of ripples) ripple.age = -1
    for (const wake of wakes) wake.age = -1
    nextRipple = 0; lastRippleAt = -Infinity
    nextWake = 0; wakePrimed = false
    canvas.dataset.interaction = '0.000'
    canvas.dataset.turn = '0.000'
    canvas.dataset.ripples = '0'
    canvas.dataset.wakes = '0'
  }
  surface.addEventListener('pointermove', event => {
    if (!active || disposed || document.hidden || !event.isPrimary || event.pointerType === 'touch') return
    const bounds = canvas.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    const x = (event.clientX - bounds.left) / bounds.width * 2 - 1
    const y = 1 - (event.clientY - bounds.top) / bounds.height * 2
    const now = performance.now()
    if (pointer.inside) {
      const seconds = Math.max(0.008, Math.min((now - pointer.lastMove) / 1000, 0.08))
      const vx = (x - pointer.targetX) * bounds.width / bounds.height / seconds
      const vy = (y - pointer.targetY) / seconds
      const speed = Math.hypot(vx, vy)
      if (speed > 0.001) {
        pointer.inputVX = vx / speed; pointer.inputVY = vy / speed
        const travelled = Math.hypot((x - pointer.targetX) * bounds.width / 2, (y - pointer.targetY) * bounds.height / 2)
        if (travelled >= 0.8) {
          const dot = pointer.headingX * pointer.inputVX + pointer.headingY * pointer.inputVY
          const cross = pointer.headingX * pointer.inputVY - pointer.headingY * pointer.inputVX
          // Ignore jitter and an abrupt U-turn; continuous bends supply the signed steering.
          pointer.targetTurn = pointer.hasHeading && now - pointer.lastMove < 240 && dot > -0.5
            ? Math.max(-1, Math.min(1, Math.atan2(cross, dot) / (seconds * 3))) : 0
          pointer.headingX = pointer.inputVX; pointer.headingY = pointer.inputVY; pointer.hasHeading = true
        }
        // Stagger a few gentle crests without abruptly replacing a live wave.
        if (ripples[nextRipple].age < 0 && now - lastRippleAt >= 320) {
          ripples[nextRipple].age = 0
          nextRipple = (nextRipple + 1) % rippleCount
          lastRippleAt = now
        }
      }
    } else if (pointer.strength < 0.01) {
      pointer.x = x; pointer.y = y
    }
    if (!pointer.inside) { pointer.hasHeading = false; pointer.targetTurn = 0 }
    pointer.targetX = x; pointer.targetY = y; pointer.inside = true; pointer.lastMove = now
    pointer.targetStrength = 0.85
  }, { signal: pointerListeners.signal, passive: true })
  surface.addEventListener('pointerleave', () => {
    pointer.inside = false; pointer.lastMove = 0; pointer.hasHeading = false; pointer.targetTurn = 0; wakePrimed = false
  }, { signal: pointerListeners.signal })
  surface.addEventListener('pointercancel', resetPointer, { signal: pointerListeners.signal })
  window.addEventListener('blur', resetPointer, { signal: pointerListeners.signal })
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clearDepth(1); gl.enable(gl.BLEND)
  function render(now) {
    frame = 0
    if (disposed || !active || document.hidden) return
    const delta = previousTime === null ? 0 : Math.min((now - previousTime) / 1000, 0.08)
    previousTime = now; visibleTime += delta
    const follow = 1 - Math.exp(-14 * delta)
    pointer.x += (pointer.targetX - pointer.x) * follow
    pointer.y += (pointer.targetY - pointer.y) * follow
    const motionFollow = 1 - Math.exp(-7 * delta)
    pointer.vx += (pointer.inputVX - pointer.vx) * motionFollow
    pointer.vy += (pointer.inputVY - pointer.vy) * motionFollow
    pointer.strength += (pointer.targetStrength - pointer.strength) * (1 - Math.exp(-5 * delta))
    pointer.turn += (pointer.targetTurn - pointer.turn) * (1 - Math.exp(-9 * delta))
    pointer.targetTurn *= Math.exp(-2.8 * delta)
    pointer.inputVX *= Math.exp(-0.9 * delta); pointer.inputVY *= Math.exp(-0.9 * delta)
    pointer.targetStrength *= Math.exp(-1.3 * delta)
    // Fade through zero when reversing, rather than flipping a full-size offset.
    const interaction = pointer.strength * Math.min(1, Math.hypot(pointer.vx, pointer.vy))
    let activeRipples = 0
    for (let i = 0; i < rippleCount; i++) {
      const ripple = ripples[i]
      if (ripple.age >= 0) { ripple.age += delta; if (ripple.age >= rippleLifetime) ripple.age = -1 }
      if (ripple.age >= 0) activeRipples++
      // The whole wave packet travels with the eased cursor, rather than marking its path.
      rippleData[i * 4] = pointer.x; rippleData[i * 4 + 1] = pointer.y
      rippleData[i * 4 + 2] = ripple.age; rippleData[i * 4 + 3] = ripple.age >= 0 ? 0.38 : 0
    }
    const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight), dpr = Math.min(devicePixelRatio || 1, 1.75)
    textMotion.update(pointer, interaction, delta, width, height)
    let activeWakes = 0
    for (const wake of wakes) {
      if (wake.age >= 0) { wake.age += delta; if (wake.age >= wakeLifetime) wake.age = -1 }
    }
    if (pointer.inside && interaction > 0.03) {
      if (!wakePrimed) {
        wakeX = pointer.x; wakeY = pointer.y; lastWakeAt = visibleTime; wakePrimed = true
      } else {
        const travelled = Math.hypot((pointer.x - wakeX) * width / 2, (pointer.y - wakeY) * height / 2)
        if (travelled >= 12 && visibleTime - lastWakeAt >= 0.16) {
          // Sixteen strips cover the lifetime, so a live wake never disappears abruptly.
          const wake = wakes[nextWake]
          if (wake.age < 0) {
            Object.assign(wake, { x: wakeX, y: wakeY, endX: pointer.x, endY: pointer.y,
              age: 0, duration: Math.min(0.18, visibleTime - lastWakeAt), strength: 0.72 })
            nextWake = (nextWake + 1) % wakeCount
            wakeX = pointer.x; wakeY = pointer.y; lastWakeAt = visibleTime
          }
        }
      }
    }
    for (let i = 0; i < wakeCount; i++) {
      const wake = wakes[i], index = i * 4
      wakeSegments[index] = wake.x; wakeSegments[index + 1] = wake.y
      wakeSegments[index + 2] = wake.endX; wakeSegments[index + 3] = wake.endY
      wakeStates[index] = wake.age; wakeStates[index + 1] = wake.duration
      wakeStates[index + 2] = wake.strength; wakeStates[index + 3] = wake.age >= 0 ? 1 : 0
      if (wake.age >= 0) activeWakes++
    }
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr); gl.viewport(0, 0, canvas.width, canvas.height)
    }
    gl.clearColor(0.0118, 0.0196, 0.0353, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.uniform1f(time, visibleTime); gl.uniform1f(aspect, width / height); gl.uniform1f(ratio, dpr)
    gl.uniform1f(heightLocation, height)
    gl.uniform2f(pointerLocation, pointer.x, pointer.y)
    gl.uniform2f(velocityLocation, pointer.vx, pointer.vy)
    gl.uniform1f(strengthLocation, interaction)
    gl.uniform1f(turnLocation, pointer.turn)
    gl.uniform4fv(rippleLocation, rippleData)
    gl.uniform4fv(wakeSegmentLocation, wakeSegments)
    gl.uniform4fv(wakeStateLocation, wakeStates)
    // Resolve visible cores before blending color, so rear points cannot shine through faces.
    gl.uniform1f(glow, 0); gl.colorMask(false, false, false, false); gl.depthMask(true)
    gl.drawArrays(gl.POINTS, 0, particles.total)
    gl.colorMask(true, true, true, true); gl.depthMask(false)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.drawArrays(gl.POINTS, 0, particles.total)
    gl.uniform1f(glow, 1); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); gl.drawArrays(gl.POINTS, 0, particles.total)
    gl.depthMask(true)
    if (drawn++ % 30 === 0) {
      canvas.dataset.frames = String(drawn); canvas.dataset.elapsed = visibleTime.toFixed(2)
      canvas.dataset.style = ['flow', 'orbit', 'helix', 'aurora', 'burst'][Math.floor(Math.max(0, visibleTime - 4) % 60 / 12)]
      const local = Math.max(0, visibleTime - 4) % 12
      canvas.dataset.logoPhase = visibleTime < 4.2 ? 'forming' : local < 1.4 || local >= 10.2 ? 'assembled' : local < 4.8 ? 'dispersing' : local <= 6.5 ? 'transformed' : 'rebuilding'
    }
    const interactionLabel = interaction.toFixed(3)
    if (canvas.dataset.interaction !== interactionLabel) canvas.dataset.interaction = interactionLabel
    const turnLabel = pointer.turn.toFixed(3)
    if (canvas.dataset.turn !== turnLabel) canvas.dataset.turn = turnLabel
    if (canvas.dataset.ripples !== String(activeRipples)) canvas.dataset.ripples = String(activeRipples)
    if (canvas.dataset.wakes !== String(activeWakes)) canvas.dataset.wakes = String(activeWakes)
    frame = requestAnimationFrame(render)
  }
  return {
    resume() { if (!disposed) { active = true; previousTime = null; if (!frame && !document.hidden) frame = requestAnimationFrame(render) } },
    pause() { active = false; cancelAnimationFrame(frame); frame = 0; previousTime = null; resetPointer() },
    dispose({ loseContext = true } = {}) { if (!disposed) { disposed = true; pointerListeners.abort(); resetPointer(); textMotion.dispose(); cleanup(loseContext); canvas.dataset.disposed = 'true' } },
  }
}

function openIntro() {
  const intro = document.getElementById('site-intro'), app = document.getElementById('app'), canvas = document.getElementById('intro-canvas')
  if (!intro || !document.documentElement.classList.contains('intro-active')) {
    if (intro) { intro.hidden = true; intro.dataset.state = 'bypassed' }
    return Promise.resolve()
  }
  intro.dataset.state = 'idle'; intro.dataset.renderer = 'static'
  app.inert = true; app.setAttribute('aria-hidden', 'true')
  const listeners = new AbortController(), reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let renderer = null, exited = false, transition = null, particles = null
  return new Promise(resolve => {
    function dispose() {
      renderer?.dispose(); renderer = null; particles = null
      clearTimeout(transition); listeners.abort()
    }
    function finish() {
      dispose(); intro.hidden = true; intro.dataset.state = 'entered'
      document.documentElement.classList.remove('intro-active', 'intro-leaving')
    }
    function enter() {
      if (exited) return
      exited = true; intro.dataset.state = 'leaving'; renderer?.pause()
      listeners.abort()
      document.documentElement.classList.add('intro-leaving')
      resolve()
      transition = setTimeout(() => { finish(); const target = document.getElementById('msg-input'); if (target && !target.disabled) target.focus({ preventScroll: true }); else document.getElementById('btn-new')?.focus({ preventScroll: true }) }, reduced.matches ? 0 : 660)
    }
    function updateMotion() {
      if (exited) return
      if (reduced.matches) { renderer?.pause(); intro.dataset.renderer = 'static'; canvas.dataset.paused = 'true' }
      else if (renderer) { intro.dataset.renderer = 'webgl'; canvas.dataset.paused = 'false'; renderer.resume() }
      else if (particles && !renderer) {
        try { renderer = createParticleRenderer(canvas, particles); intro.dataset.renderer = 'webgl'; canvas.dataset.disposed = 'false'; renderer.resume() }
        catch { intro.dataset.renderer = 'static' }
      }
    }
    const options = { signal: listeners.signal }
    intro.addEventListener('click', enter, options)
    document.addEventListener('keydown', event => {
      if (['Enter', ' ', 'Escape'].includes(event.key)) { event.preventDefault(); enter() }
      if (event.key === 'Tab') { event.preventDefault(); (intro.querySelector('.intro-enter') || intro).focus({ preventScroll: true }) }
    }, options)
    // A hidden tab pauses both drawing and animation time, avoiding a jump on return.
    document.addEventListener('visibilitychange', () => { if (!exited && !reduced.matches) document.hidden ? renderer?.pause() : renderer?.resume() }, options)
    reduced.addEventListener('change', updateMotion, options)
    canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); renderer?.pause(); intro.dataset.renderer = 'static' }, options)
    canvas.addEventListener('webglcontextrestored', () => { renderer?.dispose({ loseContext: false }); renderer = null; updateMotion() }, options)
    window.addEventListener('pagehide', event => { if (event.persisted) renderer?.pause(); else dispose() }, options)
    window.addEventListener('pageshow', () => { if (!exited && !reduced.matches) renderer?.resume() }, options)
    intro.tabIndex = 0; intro.focus({ preventScroll: true })
    if (intro.dataset.presentation === 'literary') {
      import('./literary-text-motion.js').then(({createLiteraryTextMotion})=>{
        if(!exited)createLiteraryTextMotion(intro,listeners.signal)
      }).catch(()=>{})
      intro.dataset.renderer = 'illustration'
      canvas.dataset.paused = 'true'
      import('./home-cover.js').then(({ createHomeCover }) => {
        if (!exited) createHomeCover(intro, listeners.signal)
      }).catch(() => { intro.dataset.coverState = 'fallback' })
      return
    }
    const img = new Image()
    img.onload = () => {
      if (exited) return
      try { particles = particlesForLogo(img); canvas.dataset.particles = String(particles.total); updateMotion() }
      catch { intro.dataset.renderer = 'static' }
    }
    img.src = logoUrl
  })
}

export const introFinished = openIntro()
