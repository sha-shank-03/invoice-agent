// The story on the Overview: break the seal, find what came up on the most serious bill, then open it in Review.
// It never decides anything. Without 3D graphics the bill is drawn flat, and every word is still there.
import { $, calm, cash, el, has3d, mark, plural, readable } from "./kit.js";
import { cluesOf } from "./clues.js";
import { rise } from "./home.js";
import { drawNote, drawPage, drawRing, layOut, PAGE, rulerOf, SHEET } from "./scene/paper.js";

const SEALED = Object.freeze({ broken: 0, found: [], goal: null, touched: false });
const COUNT = ["Nothing was flagged", "One thing came up", "Two things came up", "Three things came up", "Four things came up"];
const UNFOLDED_MS = 3200, FIND_ANYWAY_MS = 1300, FLAT_WIDTH = 1000;
const SAID = { stop: "Stop: ", check: "Check: ", note: "For information: " };
const HIT = { x: 0.22, top: 0.32, bottom: 0.82 };

let state = SEALED, bill = null, paper = null, more = 0, stage = null, flat = false, asked = false, timers = [], currencies = [];

const classes = (names) => Object.entries(names).forEach(([name, on]) => $("sealed").classList.toggle(name, Boolean(on)));
const later = (work, ms) => { timers = [...timers, setTimeout(work, ms)]; };
const change = (patch) => { state = { ...state, ...patch }; stage?.wake(5); };
const still = () => flat || calm();

// ---------- the words beside the bill ----------

function drawCase() {
  const { found } = state, all = paper.clues.length, left = all - found.length, r = bill.reading;
  $("whose").textContent = [r.supplier.name || bill.file, r.invoice_number, r.total ? cash(r.total, r.currency) : ""].filter(Boolean).join(", ");
  $("heading").textContent = all && !left ? "Now you decide" : COUNT[all + more] ?? `${all + more} things came up`;
  $("hint").textContent = !all ? "The sums work, and it matches your settings and earlier bills." : !left ? "Nothing is approved until you say so." : found.length ? `${left} more to find.` : flat ? "Choose one to read about it." : "Move the glass over the bill, or choose one here.";
}
const clueRow = ({ key, level, title, detail, subject }) => {
  const button = el("button", { type: "button", onclick: () => choose(key) }, el("span", { textContent: subject })), row = el("li", {}, button, el("div", {}, el("p", { textContent: readable(detail, currencies) })));
  row.dataset.key = key;
  row.dataset.level = level;
  button.setAttribute("aria-expanded", "false");
  row.reveal = () => { button.replaceChildren(mark(level === "note" ? "clean" : level), el("span", { className: "sr-only", textContent: SAID[level] ?? "" }), el("span", { textContent: title })); button.setAttribute("aria-expanded", "true"); };
  return row;
};
const rowOf = (key) => [...$("clues").children].find((row) => row.dataset.key === key);
/** On a phone only one explanation is open at a time. */
const showLast = (key) => [...$("clues").children].forEach((row) => row.classList.toggle("latest", row.dataset.key === key));

function choose(key) {
  change({ goal: key });
  if (state.found.includes(key)) return showLast(key);
  if (still()) return find(key);
  later(() => find(key), FIND_ANYWAY_MS); // The glass may be out of sight on a small screen.
}
function find(key) {
  if (state.found.includes(key) || !rowOf(key)) return;
  change({ found: [...state.found, key] });
  showLast(key);
  rowOf(key).classList.add("found");
  rowOf(key).reveal();
  drawCase();
  if (flat) drawFlat();
}

// ---------- the bill ----------

/** Without 3D graphics: the same paper, drawn flat. */
function drawFlat() {
  const canvas = Object.assign($("flat"), { width: FLAT_WIDTH, height: Math.round((FLAT_WIDTH * PAGE.h) / PAGE.w) }), g = canvas.getContext("2d");
  g.fillStyle = SHEET;
  g.fillRect(0, 0, canvas.width, canvas.height);
  drawPage(g, FLAT_WIDTH, paper.page);
  paper.clues.filter(({ key }) => state.found.includes(key)).forEach((clue) => { drawRing(g, FLAT_WIDTH, clue); drawNote(g, FLAT_WIDTH, clue); });
}
function print() {
  const page = layOut(bill, rulerOf(document.createElement("canvas").getContext("2d"))), { clues, more: rest } = cluesOf(bill, page.places);
  paper = { page, clues };
  more = rest;
  $("clues").replaceChildren(...clues.map(clueRow), ...(more ? [el("li", { className: "rest", textContent: `and ${plural(more, "more thing")} in Review` })] : []));
  drawCase();
  if (flat) drawFlat();
}
const showFlat = () => { $("flat").hidden = !(flat && state.broken); };
/** Puts everything back in the envelope. */
function seal() {
  timers.forEach(clearTimeout);
  timers = [];
  state = SEALED;
  classes({ opened: false, reading: false, hot: false });
  $("cover").inert = false;
  $("case").inert = true;
  if (bill) print();
  showFlat();
  stage?.wake();
}
function breakSeal() {
  if (state.broken || !bill) return;
  change({ broken: performance.now() / 1000 });
  classes({ hot: false, opened: true });
  $("cover").inert = true;
  showFlat();
  later(() => { classes({ reading: true }); $("case").inert = false; $("heading").focus({ preventScroll: true }); }, still() ? 0 : UNFOLDED_MS);
}

// ---------- starting it ----------

async function raise() {
  if (asked) return;
  asked = true;
  try {
    if (!has3d()) throw new Error("This browser has no 3D graphics, so the bill is drawn flat.");
    const { startSealed } = await import("./scene/sealed.js");
    stage = await startSealed($("scene"), { now: () => state, paper: () => paper, find });
    classes({ ready: true });
    showPause();
  } catch (error) {
    console.info(error.message);
    flat = true;
    classes({ "no-3d": true });
    $("break").textContent = "See the first one";
    if (bill) { drawCase(); drawFlat(); }
  }
}
const isPaused = () => localStorage.getItem("movement") === "off";
function showPause() {
  if (calm()) return; // Nothing moves by itself then.
  const button = $("pause"), draw = () => { button.replaceChildren(el("span", { className: isPaused() ? "go" : "wait" })); button.setAttribute("aria-label", isPaused() ? "Start the movement" : "Stop the movement"); stage.pause(isPaused()); };
  button.hidden = false;
  button.onclick = () => { localStorage.setItem("movement", isPaused() ? "on" : "off"); draw(); };
  draw();
}

/** The envelope and the bill can be touched too. */
function followHand() {
  const canvas = $("scene"), steer = () => { if ($("sealed").classList.contains("reading")) change({ touched: true, goal: null }); };
  const onEnvelope = (e) => { const box = canvas.getBoundingClientRect(), x = (e.clientX - box.left) / box.width - 0.5, y = (e.clientY - box.top) / box.height; return Boolean(bill) && Math.abs(x) < HIT.x && y > HIT.top && y < HIT.bottom; };
  canvas.addEventListener("click", (e) => { if (onEnvelope(e)) breakSeal(); });
  canvas.addEventListener("pointerdown", steer);
  canvas.addEventListener("pointermove", (e) => { if (state.broken) steer(); else classes({ hot: onEnvelope(e) }); });
}
export function startStory({ openBill }) {
  $("break").onclick = breakSeal;
  $("open-bill").onclick = () => openBill(bill.id);
  followHand();
}
/** Tells the Overview what to say. A new bill, or a new visit, finds the envelope sealed again. */
export function tellStory({ title, note, next, any, money }) {
  bill = next;
  currencies = money;
  rise($("title"), title);
  $("risk").textContent = readable(note, currencies);
  $("break").hidden = !bill;
  $("start").hidden = !any;
  if (!bill) paper = null;
  classes({ any: bill });
  seal();
  raise();
}
