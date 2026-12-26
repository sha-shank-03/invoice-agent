// Everything on the desk: the envelope, its seal, the folded bill, the magnifying glass and the candle.
import * as THREE from "../vendor/three.module.min.js";
import { RoundedBoxGeometry } from "../vendor/RoundedBoxGeometry.js";
import { drawNote, drawPage, drawRing, SEEN, SHEET } from "./paper.js";
import { canvasOf, clouds, randomFrom, textureOf, wood } from "./textures.js";

export const PAPER = { w: 3.2, h: 4.42 };
const LENS = 0.56;
const SIZE = [1240, 1712], THIRD = PAPER.h / 3;
const shadowed = (m) => { m.castShadow = m.receiveShadow = true; return m; };
const paperGrain = () => textureOf(clouds(512, 23, [[60, 0.4], [200, 0.5], [512, 0.5]]), { color: false, repeat: [2, 2] });

export function makeDesk() {
  const planks = canvasOf(2048, 2048, (g) => { [0, 1, 2, 3].forEach((i) => { g.drawImage(wood(1024, 60 + i * 9, ["#160b05", "#3a2010", "#69401f"]), i * 512, 0, 512, 2048); g.fillStyle = "rgba(0,0,0,.75)"; g.fillRect(i * 512, 0, 5, 2048); }); });
  const [map, bumpMap] = [true, false].map((color) => { const t = textureOf(planks, { color, repeat: [2, 2] }); t.offset.y = 0.5; return t; }); // Moved, so the place where the picture repeats is out of sight.
  const top = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), new THREE.MeshPhysicalMaterial({ map, bumpMap, bumpScale: 1.3, roughness: 0.5, clearcoat: 0.18, clearcoatRoughness: 0.5 }));
  top.rotation.set(-Math.PI / 2, 0, 0.04);
  top.receiveShadow = true;
  return top;
}

export function makeEnvelope() {
  const W = 3.5, H = 2.05, body = new THREE.Group(), grain = paperGrain();
  const paper = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.88, bumpMap: grain, bumpScale: 1.2, side: THREE.DoubleSide });
  const fold = (points, z, color) => {
    const outline = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
    const m = shadowed(new THREE.Mesh(new THREE.ExtrudeGeometry(outline, { depth: 0.012, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.006, bevelSegments: 2 }), paper(color)));
    m.position.z = z;
    return m;
  };
  const back = fold([[-W / 2, -H / 2], [W / 2, -H / 2], [W / 2, H / 2], [-W / 2, H / 2]], 0, "#c9b48e");
  const sides = [-1, 1].map((s) => fold([[(s * W) / 2, -H / 2], [(s * W) / 2, H / 2], [s * 0.12, 0]], 0.07, "#e8d9b8"));
  const low = fold([[-W / 2, -H / 2], [W / 2, -H / 2], [0.16, 0.12], [-0.16, 0.12]], 0.092, "#f0e2c4");
  const flap = new THREE.Group();
  flap.add(fold([[-W / 2 + 0.04, 0], [W / 2 - 0.04, 0], [0.2, -1.2], [0, -1.27], [-0.2, -1.2]], 0, "#f3e6ca"));
  flap.position.set(0, H / 2, 0.118);
  body.add(back, ...sides, low, flap);
  return { body, flap };
}

/** The uneven rim of a wax seal, and the jagged crack that splits it. */
function sealOutline() {
  const random = randomFrom(14), R = 0.4, steps = 48;
  const edge = Array.from({ length: steps * 2 }, (_, i) => { const a = Math.PI / 2 + (i / (steps * 2)) * Math.PI * 2, r = R * (1 + Math.sin(a * 3 + 1) * 0.045 + Math.sin(a * 7) * 0.03 + random() * 0.012); return new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r); });
  const crack = Array.from({ length: 9 }, (_, i) => new THREE.Vector2(i === 0 || i === 8 ? 0 : (random() - 0.5) * 0.13, edge[steps].y + (edge[0].y - edge[steps].y) * (i / 8))).slice(1, -1);
  return [[...edge.slice(0, steps + 1), ...crack], [...edge.slice(steps), edge[0], ...crack.toReversed()]];
}
/** A wax seal in two halves that fit along the crack. */
export function makeSeal() {
  const wax = new THREE.MeshPhysicalMaterial({ color: "#0d5a3c", roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.25 }), tick = [[-0.115, -0.045, 0.702, 0.2], [0.05, 0.02, -0.745, 0.37]];
  return sealOutline().map((outline, i) => {
    const half = new THREE.Group(), ring = shadowed(new THREE.Mesh(new THREE.TorusGeometry(0.275, 0.02, 14, 50, Math.PI - 0.16), wax));
    ring.position.z = 0.088; ring.rotation.z = (i ? -1 : 1) * (Math.PI / 2) + 0.08;
    const [x, y, turn, long] = tick[i], stroke = shadowed(new THREE.Mesh(new RoundedBoxGeometry(0.055, long, 0.045, 4, 0.02), wax));
    stroke.position.set(x, y, 0.095); stroke.rotation.z = turn;
    half.add(shadowed(new THREE.Mesh(new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth: 0.05, bevelEnabled: true, bevelSize: 0.026, bevelThickness: 0.034, bevelSegments: 6, bevelOffset: -0.026 }), wax)), ring, stroke);
    return half;
  });
}

/** Paints the bill on a canvas, with a little age on the paper. */
function printOn(canvas, page, tones) {
  const g = canvas.getContext("2d"), [w, h] = SIZE;
  g.fillStyle = SHEET; g.fillRect(0, 0, w, h);
  drawPage(g, w, page, tones);
  g.save(); g.globalCompositeOperation = "multiply"; g.globalAlpha = 0.2;
  g.drawImage(clouds(300, 41, [[8, 0.5], [30, 0.5], [120, 0.4], [300, 0.4]]), 0, 0, w, h);
  g.restore();
  return g;
}
/** The bill, folded in three. `paint` prints another one, and `mark` draws the rings on the clues already found. */
export function makeBill() {
  const [clean, shown, seen] = [0, 1, 2].map(() => canvasOf(...SIZE, () => {})), map = textureOf(shown), notes = textureOf(seen);
  const front = new THREE.MeshStandardMaterial({ map, roughness: 0.9, bumpMap: paperGrain(), bumpScale: 0.8 }), rear = new THREE.MeshStandardMaterial({ color: "#d9c8a4", roughness: 0.95, side: THREE.BackSide });
  const panel = (n, shift) => {
    const shape = new THREE.PlaneGeometry(PAPER.w, THIRD).translate(0, shift, 0), uv = shape.attributes.uv, group = new THREE.Group();
    for (let i = 0; i < uv.count; i++) uv.setY(i, (uv.getY(i) + n) / 3);
    group.add(shadowed(new THREE.Mesh(shape, front)), new THREE.Mesh(shape, rear));
    return group;
  };
  const sheet = new THREE.Group(), top = panel(2, THIRD / 2), foot = panel(0, -THIRD / 2);
  top.position.y = THIRD / 2; foot.position.y = -THIRD / 2;
  sheet.add(panel(1, 0), top, foot);
  const mark = (clues) => { const g = shown.getContext("2d"); g.drawImage(clean, 0, 0); clues.forEach((clue) => drawRing(g, SIZE[0], clue)); map.needsUpdate = true; };
  return {
    sheet, notes, map, mark,
    paint({ page, clues }) { printOn(clean, page); const g = printOn(seen, page, SEEN); clues.forEach((clue) => { drawRing(g, SIZE[0], clue); drawNote(g, SIZE[0], clue); }); notes.needsUpdate = true; mark([]); },
    unfold(t, b) { top.rotation.x = Math.PI * (1 - t) + 0.05 * t; foot.rotation.x = -Math.PI * (1 - b) - 0.045 * b; top.position.z = 0.01 * (1 - t); foot.position.z = 0.02 * (1 - b); },
  };
}

const LENS_SHADER = `varying vec2 p; uniform sampler2D map, notes; uniform vec2 at, page; uniform float on;
  void main() {
    float r = length(p) / ${LENS.toFixed(2)}, bend = mix(.52, .74, r * r * r);
    vec2 uv = at + p * bend / page; float inside = step(0., uv.x) * step(uv.x, 1.) * step(0., uv.y) * step(uv.y, 1.);
    vec3 c = mix(texture2D(map, uv).rgb, texture2D(notes, uv).rgb, on);
    c = mix(vec3(.035, .018, .009), c * vec3(1.12, .99, .79), inside);
    c *= 1. - pow(r, 7.) * .55; c += smoothstep(.17, 0., length(p - vec2(-.24, .3))) * .16; gl_FragColor = vec4(c, 1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;
/** A magnifying glass that shows the bill larger, with notes that the bare eye can't see. */
export function makeGlass({ map, notes }) {
  const glass = new THREE.Group(), arm = new THREE.Group(), brass = new THREE.MeshStandardMaterial({ color: "#dba550", metalness: 1, roughness: 0.22 }), walnut = new THREE.MeshPhysicalMaterial({ color: "#4b2412", roughness: 0.35, clearcoat: 0.6 });
  const view = new THREE.ShaderMaterial({
    transparent: true, uniforms: { map: { value: map }, notes: { value: notes }, at: { value: new THREE.Vector2(0.5, 0.5) }, page: { value: new THREE.Vector2(PAPER.w, PAPER.h) }, on: { value: 0 } },
    vertexShader: "varying vec2 p; void main() { p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }", fragmentShader: LENS_SHADER,
  });
  const rim = shadowed(new THREE.Mesh(new THREE.TorusGeometry(LENS + 0.03, 0.055, 24, 100), brass)), neck = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 0.22, 24), brass)), handle = shadowed(new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 1.05, 10, 28), walnut));
  neck.position.y = -LENS - 0.16; handle.position.y = -LENS - 0.88; arm.add(neck, handle); arm.rotation.z = 0.72;
  glass.add(new THREE.Mesh(new THREE.CircleGeometry(LENS, 80), view), rim, arm);
  return { glass, view };
}

const DISH = [[0, 0], [0.55, 0], [0.68, 0.09], [0.72, 0.1], [0.66, 0.06], [0.5, 0.04], [0.22, 0.05], [0.22, 0.24], [0.17, 0.24]];
const GLOW = [[0, "rgba(255,214,140,.95)"], [0.12, "rgba(255,166,74,.55)"], [0.45, "rgba(255,120,40,.13)"], [1, "rgba(255,110,30,0)"]];
export function makeCandle() {
  const group = new THREE.Group(), wax = new THREE.MeshPhysicalMaterial({ color: "#efe0c0", roughness: 0.5, emissive: "#ff9a3d", emissiveIntensity: 0.16 }), brass = new THREE.MeshStandardMaterial({ color: "#b98235", metalness: 1, roughness: 0.32 });
  const dish = shadowed(new THREE.Mesh(new THREE.LatheGeometry(DISH.map(([x, y]) => new THREE.Vector2(x, y)), 70), brass)), stick = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.17, 1.0, 40), wax);
  stick.position.y = 0.62; stick.receiveShadow = true;
  const glow = textureOf(canvasOf(256, 256, (g) => { const f = g.createRadialGradient(128, 128, 0, 128, 128, 128); GLOW.forEach(([at, color]) => f.addColorStop(at, color)); g.fillStyle = f; g.fillRect(0, 0, 256, 256); }));
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })), flame = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 20), new THREE.MeshBasicMaterial({ color: "#fff0c4", toneMapped: false })), light = new THREE.PointLight("#ff9a45", 18, 12, 1.8);
  halo.position.y = 1.36; flame.position.y = 1.33; light.position.y = 1.7;
  group.add(dish, stick, halo, flame, light);
  return { group, flicker(t) { const n = Math.sin(t * 9.1) * 0.5 + Math.sin(t * 14.7 + 1) * 0.3 + Math.sin(t * 3.3) * 0.4; light.intensity = 18 + n * 2.4; halo.scale.setScalar(3.2 + n * 0.12); flame.scale.set(1 - n * 0.05, 2.3 + n * 0.22, 1); flame.rotation.z = Math.sin(t * 2.7) * 0.06; } };
}
