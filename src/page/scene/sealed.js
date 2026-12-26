// The desk in candle light. It follows the story in ../story.js: the seal breaks, the bill unfolds, the glass finds the clues.
import * as THREE from "../vendor/three.module.min.js";
import { calm } from "../kit.js";
import { makeBill, makeCandle, makeDesk, makeEnvelope, makeGlass, makeSeal, PAPER } from "./desk.js";
import { clamp, createStage, damp, mix, softReflections, span, track } from "./stage.js";
import { randomFrom } from "./textures.js";

/** When the bill lies open and can be read, in seconds after the seal broke. */
const READING_AT = 3.7, LONG_AGO = 99, LAMP = 420;
/** How near the glass has to be to a clue, and for how long, before the clue counts as found. */
const NEAR = 0.42, LOOK_TIME = 0.35;
const TO_NOTE = 0.06, LIFTED = 0.42, NARROW = 0.9;

const slide = track([[0, [0, 0, 0.035]], [1.35, [0, 0, 0.035]], [2.1, [0, 1.95, 0.036]], [2.35, [0, 1.8, 0.16]], [3.2, [0, 0, 0.14]], [LONG_AGO, [0, 0, 0.1]]]);
const away = track([[0, [0, 0, 0]], [2.0, [0, 0, 0]], [3.2, [-3.4, -7.5, -0.7]], [LONG_AGO, [-3.4, -7.5, -0.7]]]);
const eyeAt = track([[0, [0, 8.4, 6.4]], [1.4, [0, 8.4, 5.6]], [2.4, [0, 9, 4.2]], [READING_AT, [0, 10.1, 2.5]], [LONG_AGO, [0, 10.1, 2.5]]]);
/** The candle stands clear of the page name once the desk is seen from above. */
const candleAt = track([[0, [-3.7, 0, -2.1]], [2, [-3.7, 0, -2.1]], [READING_AT, [-4.3, 0, -0.5]], [LONG_AGO, [-4.3, 0, -0.5]]]);
const aimAt = track([[0, [0, 0, -0.95]], [2.4, [0, 0, -0.3]], [READING_AT, [0, 0, 0]], [LONG_AGO, [0, 0, 0]]]);
/** The middle of a clue and its note, on the paper in the scene. */
const onPaper = ({ at, above }) => ({ x: (at.x - 0.5) * PAPER.w, y: (0.5 - at.y) * PAPER.h + (above ? TO_NOTE : -TO_NOTE) });

function lightRoom(scene) {
  const lamp = new THREE.SpotLight("#ffd6a0", LAMP, 40, 0.42, 0.85, 1.9), moon = new THREE.DirectionalLight("#6e8cc9", 0.55), front = new THREE.DirectionalLight("#ffcf9a", 0.55);
  lamp.position.set(-4.6, 9.5, -3.2); lamp.target.position.set(0.3, 0, 0.2); moon.position.set(6, 6, -6); front.position.set(1, 5, 9);
  lamp.castShadow = true; lamp.shadow.mapSize.set(2048, 2048); lamp.shadow.radius = 5; lamp.shadow.bias = -0.0004; lamp.shadow.normalBias = 0.012; lamp.shadow.camera.near = 3; lamp.shadow.camera.far = 20;
  scene.add(lamp, lamp.target, moon, front, new THREE.HemisphereLight("#38425e", "#1c1008", 0.5));
  return lamp;
}
function makeDust() {
  const random = randomFrom(5), shape = new THREE.BufferGeometry(), specks = Array.from({ length: 170 }, () => [(random() - 0.5) * 11, random() * 5 + 0.3, (random() - 0.5) * 9]).flat();
  shape.setAttribute("position", new THREE.Float32BufferAttribute(specks, 3));
  return new THREE.Points(shape, new THREE.PointsMaterial({ color: "#ffd9a0", size: 0.022, transparent: true, opacity: 0.45, depthWrite: false }));
}
/** The two halves of the seal fly apart, turn over and land on the desk. */
function moveSeal(halves, t) {
  const shake = t > 0 && t < 0.32 ? Math.sin(t * 90) * 0.02 : 0, fly = clamp((t - 0.28) / 0.85), rise = Math.sin(fly * Math.PI) * 1.5;
  halves.forEach((half, i) => {
    const side = i ? 1 : -1;
    half.position.set(side * (span(t, 0.05, 0.3) * 0.035 + fly * (2.45 + i * 0.3)) + shake, -0.2 - fly * (0.75 + i * 0.55), 0.142 + rise - fly * 0.1);
    half.rotation.set(fly * side * 6.283, fly * 6.283 * side, fly * (i ? 0.7 : -0.5));
  });
}

/** The glass rests beside the envelope, follows the hand over the open bill, and goes to a clue that was chosen in the list. */
function guideGlass({ glass, view }, camera, story) {
  const lens = { x: 3.4, y: -1.2, z: 0.12, on: 0 }, ray = new THREE.Raycaster(), over = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.4), hit = new THREE.Vector3();
  let held = 0;
  const goalOf = (state, reading, narrow, time, pointer) => {
    if (!reading) return { x: narrow ? 1.5 : 3.05, y: narrow ? -2.7 : 1.1, z: 0.09 };
    const chosen = story.paper()?.clues.find(({ key }) => key === state.goal);
    if (chosen) return { ...onPaper(chosen), z: LIFTED };
    if (!state.touched) return { x: 0.45 + Math.sin(time * 0.7) * 0.25, y: 0.1 + Math.sin(time * 1.1) * 0.3, z: LIFTED };
    ray.setFromCamera({ x: pointer.goalX, y: -pointer.goalY }, camera);
    return ray.ray.intersectPlane(over, hit) ? { x: clamp(hit.x, -2.6, 2.6), y: clamp(-hit.z, -2.9, 2.9), z: LIFTED } : lens;
  };
  const look = (state, dt) => {
    const near = story.paper()?.clues.find((clue) => { const at = onPaper(clue); return !state.found.includes(clue.key) && Math.hypot(at.x - lens.x, at.y - lens.y) < NEAR; });
    held = near ? held + dt : 0;
    if (near && held > LOOK_TIME) { held = 0; story.find(near.key); }
  };
  return ({ state, t, dt, time, pointer, narrow, still }) => {
    const reading = t > READING_AT - 0.4, goal = goalOf(state, reading, narrow, time, pointer);
    ["x", "y", "z"].forEach((k) => { lens[k] = damp(lens[k], goal[k], still ? 60 : 8, dt); });
    lens.on = damp(lens.on, +(t > 3.2), 5, dt);
    glass.position.set(lens.x, lens.y, lens.z);
    glass.rotation.z = clamp((goal.x - lens.x) * -0.12, -0.3, 0.3);
    view.uniforms.at.value.set(lens.x / PAPER.w + 0.5, lens.y / PAPER.h + 0.5); view.uniforms.on.value = lens.on;
    if (reading && (state.touched || state.goal)) look(state, dt); // A glass that nobody moves finds nothing.
  };
}

function setTable(scene) {
  const flat = new THREE.Group(), home = new THREE.Group(), { body, flap } = makeEnvelope(), halves = makeSeal(), bill = makeBill(), candle = makeCandle(), dust = makeDust(), glass = makeGlass(bill);
  flat.rotation.x = -Math.PI / 2; body.rotation.z = 0.05;
  home.add(body, ...halves); flat.add(home, bill.sheet, glass.glass);
  scene.add(makeDesk(), flat, candle.group, dust);
  return { home, flap, halves, bill, candle, dust, glass };
}

/** Moves the envelope and the bill to where they are `t` seconds after the seal broke. */
function unpack({ home, flap, halves, bill }, t, any) {
  const [ex, ey, turn] = away(t);
  moveSeal(halves, t);
  flap.rotation.x = -span(t, 0.6, 1.5) * Math.PI; flap.position.z = mix(0.118, 0.02, span(t, 0.9, 1.4));
  home.position.set(ex, ey, 0); home.rotation.z = turn; home.visible = any && t < 3.3;
  bill.sheet.position.set(...slide(t)); bill.sheet.rotation.z = 0.05 * (1 - span(t, 2.2, 3.2)); bill.sheet.visible = t > 0.55;
  bill.unfold(span(t, 2.75, 3.6), span(t, 2.45, 3.25));
}

/** `story` says what happened so far: `now()`, the `paper()` to print, and `find(key)` when the glass finds a clue. */
export async function startSealed(canvas, story) {
  const stage = createStage(canvas, { fov: 30 }), { scene, camera } = stage, still = calm();
  softReflections(stage, 0.12);
  await Promise.all(['40px "Crimson Pro"', '700 40px "Crimson Pro"', "40px Hand"].map((font) => document.fonts.load(font)));
  const lamp = lightRoom(scene), table = setTable(scene), moveGlass = guideGlass(table.glass, camera, story);
  let narrow = false, printed = null, marked = "";
  const print = (state) => {
    const paper = story.paper(), found = state.found.join();
    if (paper !== printed) { printed = paper; marked = ""; if (paper) table.bill.paint(paper); }
    if (paper && found !== marked) { marked = found; table.bill.mark(paper.clues.filter(({ key }) => state.found.includes(key))); }
  };
  const watch = (t, pointer) => {
    const [x, y, z] = eyeAt(t), [ax, ay, az] = aimAt(t), far = narrow ? mix(1.45, 1.56, span(t, 2, READING_AT)) : 1, sway = still ? 0 : 1 - span(t, 2.4, READING_AT) * 0.75, lean = span(t, 2.6, READING_AT), [w, h] = stage.size();
    camera.position.set(ax + x * far + pointer.x * 0.5 * sway, ay + (y - ay) * far, az + (z - az) * far + pointer.y * 0.3 * sway);
    camera.lookAt(ax, ay, az);
    camera.setViewOffset(w, h, narrow ? 0 : lean * 0.17 * w, lean * h * (narrow ? 0.158 : -0.02), w, h); // The bill makes room for the words.
  };
  stage.start(({ dt, time, pointer }) => {
    const state = story.now(), t = state.broken ? (still ? LONG_AGO : performance.now() / 1000 - state.broken) : 0;
    print(state);
    unpack(table, t, Boolean(printed));
    moveGlass({ state, t, dt, time, pointer, narrow, still });
    table.candle.group.position.set(...candleAt(t)); table.candle.flicker(time); table.dust.rotation.y = time * 0.012; table.dust.position.y = Math.sin(time * 0.2) * 0.2; lamp.intensity = LAMP + Math.sin(time * 11) * 3;
    watch(t, pointer);
  }, { size: (w, h) => { narrow = w / h < NARROW; } });
  return stage;
}
