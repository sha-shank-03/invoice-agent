// Every surface is painted in code, so there are no pictures to load.
import * as THREE from "../vendor/three.module.min.js";

/** The same "random" numbers on every visit. */
export function randomFrom(seed) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const canvasOf = (w, h, paint) => { const c = Object.assign(document.createElement("canvas"), { width: w, height: h }); paint(c.getContext("2d"), w, h); return c; };
export function textureOf(canvas, { color = true, repeat } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  return t;
}
const speckle = (size, random) => canvasOf(size, size, (g) => {
  const d = g.createImageData(size, size);
  for (let i = 0; i < d.data.length; i += 4) { const v = random() * 255; d.data.set([v, v, v, 255], i); }
  g.putImageData(d, 0, 0);
});
/** Cloudy grey noise: a few layers of speckle, from very large to very fine. */
export function clouds(size, seed, layers = [[4, 0.6], [9, 0.45], [24, 0.35], [80, 0.25], [size, 0.18]]) {
  const random = randomFrom(seed);
  return canvasOf(size, size, (g) => {
    g.fillStyle = "#808080"; g.fillRect(0, 0, size, size); g.imageSmoothingQuality = "high";
    layers.forEach(([cells, alpha]) => { g.globalAlpha = alpha; g.drawImage(speckle(cells, random), 0, 0, size, size); });
  });
}
/** Straight-grained wood in the colours given, from dark to light. */
export function wood(size, seed, [dark, middle, light]) {
  const random = randomFrom(seed);
  return canvasOf(size, size, (g) => {
    g.fillStyle = middle; g.fillRect(0, 0, size, size);
    for (let i = 0; i < size * 0.9; i++) {
      const x = random() * size, sway = (random() - 0.5) * 26;
      g.strokeStyle = random() > 0.45 ? dark : light; g.globalAlpha = 0.04 + random() * 0.2; g.lineWidth = 0.5 + random() * 2.6;
      g.beginPath(); g.moveTo(x, -10); g.bezierCurveTo(x + sway, size * 0.3, x - sway, size * 0.7, x + sway * 0.4, size + 10); g.stroke();
    }
    g.globalAlpha = 0.28; g.globalCompositeOperation = "overlay"; g.drawImage(clouds(256, seed + 1), 0, 0, size, size);
  });
}
