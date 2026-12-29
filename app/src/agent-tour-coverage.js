export function frameCoverage(pixels, width, height) {
  let background = 0, edges = 0, edgeBackground = 0, center = 0, centerBackground = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    const empty = Math.abs(pixels[i] - 11) + Math.abs(pixels[i + 1] - 15) + Math.abs(pixels[i + 2] - 20) <= 9
    const edge = x < width * .06 || x >= width * .94 || y < height * .06 || y >= height * .94
    const middle = x >= width * .2 && x < width * .8 && y >= height * .2 && y < height * .8
    background += Number(empty)
    if (edge) { edges++; edgeBackground += Number(empty) }
    if (middle) { center++; centerBackground += Number(empty) }
  }
  return { background_fraction: background / (width * height), edge_background_fraction: edgeBackground / Math.max(1, edges), center_background_fraction: centerBackground / Math.max(1, center) }
}
