// A bill drawn as print on paper, from what was read. The sums here are plain, so tests/paper.test.ts can check them.
import { bare, cash, day, plural } from "../kit.js";

/** The paper is 100 wide. Every position and size below is in these units. */
export const PAGE = { w: 100, h: 138.1 };
export const MAX_LINES = 6;
const MAX_SUMS = 5;
const LEFT = 9, RIGHT = 91, MIDDLE = 54, QUANTITY = 59, PRICE = 75;
const TABLE_TOP = 65, TABLE_ROOM = 44, ROW = 6.4, SUM_ROW = 0.72, TOTAL_ROW = 1.6;
const TITLES = { invoice: "Invoice", receipt: "Receipt", credit_note: "Credit note", statement: "Statement", quote: "Quote", reminder: "Reminder", other: "Document" };
const FOOT = "Drawn from what was read. The bill itself is in Review.";
const RING = { side: 1.6, up: 0.72, down: 0.34 };

const say = (text, x, y, size, more = {}) => ({ text, x, y, size, align: "left", tone: "ink", bold: false, ...more });
/** Shrinks a text until it fits its place, and cuts it when it would get too small to read. */
function fitted(text, room, measure, least = 0.62) {
  const wide = measure(text);
  if (wide <= room) return text;
  if (wide * least <= room) return { ...text, size: (text.size * room) / wide };
  const letters = Math.max(1, Math.floor((text.text.length * room) / (wide * least)) - 1);
  return { ...text, size: text.size * least, text: `${text.text.slice(0, letters).trimEnd()}…` };
}
/** The space a text takes up, as shares of the page, with a little air for the ring drawn round it. */
function spot(text, measure) {
  const wide = Math.max(measure(text), 6), middle = text.align === "right" ? text.x - wide / 2 : text.x + wide / 2;
  const top = text.y - text.size * RING.up, bottom = text.y + text.size * RING.down;
  return { x: middle / PAGE.w, y: (top + bottom) / 2 / PAGE.h, rx: (wide / 2 + RING.side) / PAGE.w, ry: ((bottom - top) / 2 + 0.9) / PAGE.h };
}
const blank = (value, word = "not read") => (value ? { text: value } : { text: word, tone: "soft" });

function head(r, measure) {
  const title = fitted(say(TITLES[r.document_type] ?? "Document", LEFT, 15, 9.5), 44, measure);
  const number = fitted(say("", RIGHT, 15, 4.4, { align: "right", bold: true, ...blank(r.invoice_number) }), 34, measure);
  return { texts: [title, number], rules: [[21, 0.5]], places: { title: spot(title, measure), number: spot(number, measure) } };
}

function parties(r, measure) {
  const supplier = fitted(say("", LEFT, 28.5, 3.6, { bold: true, ...blank(r.supplier.name) }), 42, measure);
  const taxid = fitted(say(r.supplier.tax_id, LEFT, 32.7, 2.7, { tone: "soft" }), 42, measure);
  const email = fitted(say(r.supplier.email, LEFT, r.supplier.tax_id ? 36.4 : 32.7, 2.7, { tone: "soft" }), 42, measure);
  const to = fitted(say("", MIDDLE, 32.7, 3.1, blank(r.billed_to)), 37, measure);
  return { texts: [supplier, taxid, email, say("Billed to", MIDDLE, 28.5, 2.7, { tone: "soft" }), to].filter((t) => t.text), rules: [], places: { supplier: spot(supplier, measure), taxid: spot(taxid.text ? taxid : supplier, measure), to: spot(to, measure) } };
}

function facts(r, measure) {
  const all = [["date", "Date", LEFT, blank(day(r.invoice_date))], ["due", "Due", 37, blank(day(r.due_date), "none")], ["po", "Purchase order", 65, blank(r.po_number, "none")]];
  const drawn = all.map(([name, label, x, value]) => ({ name, label: say(label, x, 45, 2.7, { tone: "soft" }), value: fitted(say("", x, 49, 3.3, value), 25, measure) }));
  return { texts: drawn.flatMap(({ label, value }) => [label, value]), rules: [], places: Object.fromEntries(drawn.map(({ name, value }) => [name, spot(value, measure)])) };
}

/** The lines that are drawn: the first few, and always the ones a check is about. */
export function linesShown(lines, findings) {
  const numbered = lines.map((line, i) => ({ line, i }));
  if (numbered.length <= MAX_LINES) return numbered;
  const flagged = numbered.filter(({ line }) => findings.some((f) => line.description && f.detail.includes(line.description))).slice(0, MAX_LINES);
  const first = numbered.filter((n) => !flagged.includes(n)).slice(0, MAX_LINES - flagged.length);
  return [...flagged, ...first].sort((a, b) => a.i - b.i);
}

function sumsOf(r) {
  const plain = (v) => bare(v, r.currency);
  const rows = [["subtotal", "Subtotal", r.subtotal && plain(r.subtotal)], ["discount", "Discount", r.discount], ...r.charges.map((c, i) => [`charge:${i}`, c.label || "Charge", c.amount && plain(c.amount)]), ...r.taxes.map((t, i) => [i ? `tax:${i}` : "tax", `${t.label || "Tax"}${t.rate ? ` ${t.rate}%` : ""}`, t.amount && plain(t.amount)])];
  return rows.filter(([, , value]) => value).slice(0, MAX_SUMS);
}

function table(r, findings, measure) {
  const shown = linesShown(r.lines, findings), left = r.lines.length - shown.length, sums = sumsOf(r);
  const step = Math.min(ROW, TABLE_ROOM / (shown.length + (left ? 1 : 0) + sums.length * SUM_ROW + TOTAL_ROW)), scale = Math.min(1, step / 5.4);
  const right = (text, x, y, size, more) => say(text, x, y, size * scale, { align: "right", ...more }), plain = (v) => (v ? bare(v, r.currency) : "");
  const rows = shown.map(({ line: l, i }, n) => {
    const y = TABLE_TOP + n * step, price = right(plain(l.unit_price), PRICE, y, 3.5), amount = right(plain(l.amount), RIGHT, y, 3.5);
    return { i, y, price, amount, texts: [fitted(say(l.description, LEFT, y, 3.5 * scale), 36, measure), fitted(right([l.quantity, l.unit].filter(Boolean).join(" "), QUANTITY, y, 3.2), 13, measure), price, amount] };
  });
  const after = TABLE_TOP + shown.length * step, more = left ? [say(`and ${plural(left, "more line")}`, LEFT, after, 3 * scale, { tone: "soft" })] : [];
  const low = after + (left ? step : 0), sum = sums.map(([name, label, value], n) => { const y = low + n * step * SUM_ROW; return { name, label: fitted(right(label, PRICE, y, 3, { tone: "soft" }), 40, measure), value: right(value, RIGHT, y, 3.2) }; });
  const total = fitted(say("", RIGHT, low + (sums.length * SUM_ROW + TOTAL_ROW - 0.55) * step, 5.6, { align: "right", bold: true, ...blank(r.total && cash(r.total, r.currency)) }), 34, measure);
  const none = spot(right("0.00", RIGHT, TABLE_TOP, 3.5), measure);
  return {
    texts: [...[["Item", LEFT, "left"], ["Quantity", QUANTITY, "right"], ["Price", PRICE, "right"], ["Amount", RIGHT, "right"]].map(([t, x, align]) => say(t, x, 57.6, 2.7, { align, tone: "soft" })), ...rows.flatMap((row) => row.texts), ...more, ...sum.flatMap((s) => [s.label, s.value]), say("Total", 55, total.y, 4 * Math.max(0.75, scale), { align: "right" }), total].filter((t) => t.text),
    rules: [[59.6, 0.25], ...rows.map(({ y }) => [y + step * 0.38, 0.12, true])],
    places: { "price:0": none, "amount:0": none, subtotal: spot(total, measure), tax: spot(total, measure), ...Object.fromEntries([...rows.flatMap((row) => [[`price:${row.i}`, spot(row.price, measure)], [`amount:${row.i}`, spot(row.amount, measure)]]), ...sum.map((s) => [s.name, spot(s.value, measure)])]), total: spot(total, measure) },
  };
}

function foot(r, measure) {
  const bank = fitted(say("", LEFT, 122.5, 3.6, { bold: true, ...blank(r.supplier.bank_account, "none") }), 62, measure);
  const hidden = r.text_aimed_at_software[0] ?? "", orders = fitted(say(hidden || " ", LEFT, 113.4, 2.1, { tone: "faint" }), 80, measure, 0.8);
  return { texts: [say("Pay into", LEFT, 118, 2.7, { tone: "soft" }), bank, orders, say(FOOT, LEFT, 131.5, 2.1, { tone: "soft" })], rules: [[111, 0.12, true]], places: { bank: spot(bank, measure), hidden: { ...spot({ ...orders, text: orders.text.slice(0, 24) }, measure), rx: 0.17, x: 0.25 } } };
}

/** Where every word, line and figure of a bill goes on the paper. `measure` says how wide a text is. */
export function layOut({ reading: r, findings }, measure) {
  const parts = [head(r, measure), parties(r, measure), facts(r, measure), table(r, findings, measure), foot(r, measure)];
  return { texts: parts.flatMap((p) => p.texts), rules: parts.flatMap((p) => p.rules), places: Object.assign({}, ...parts.map((p) => p.places)) };
}

// ---------- drawing it ----------

const SERIF = '"Crimson Pro", Georgia, serif', HAND = 'Hand, "Crimson Pro", cursive';
const TONES = { ink: "#2a251f", soft: "#6b6153", faint: "rgba(110, 96, 74, .3)" };
export const SHEET = "#f3e9d3", RED = "#b3261e";
const NOTE = { size: 2.5, letters: 17, line: 3, halo: 1.3 };

export const fontOf = ({ size, bold }, unit) => `${bold ? 700 : 400} ${size * unit}px ${SERIF}`;
/** A ruler for `layOut`, made from a canvas's own text drawing. */
export const rulerOf = (g) => (text) => { g.font = fontOf(text, 10); return g.measureText(text.text).width / 10; };

export function drawPage(g, w, { texts, rules }, tones = TONES) {
  const u = w / PAGE.w;
  rules.forEach(([y, thick, pale]) => { g.fillStyle = pale ? "#b9ae9c" : TONES.ink; g.fillRect(LEFT * u, y * u, (RIGHT - LEFT) * u, Math.max(1, thick * u)); });
  texts.forEach((t) => { g.font = fontOf(t, u); g.textAlign = t.align; g.fillStyle = tones[t.tone]; g.fillText(t.text, t.x * u, t.y * u); });
}

/** A ring in red ink, twice round, as a person would draw it. */
export function drawRing(g, w, { at: { x, y, rx, ry } }) {
  const h = (w * PAGE.h) / PAGE.w;
  g.strokeStyle = RED; g.lineCap = "round";
  g.lineWidth = w * 0.0048; g.beginPath(); g.ellipse(x * w, y * h, rx * w, ry * h, -0.04, -0.5, 5.7); g.stroke();
  g.lineWidth = w * 0.0032; g.beginPath(); g.ellipse(x * w + 3, y * h - 2, rx * w * 1.03, ry * h * 0.94, 0.02, 0.4, 5.2); g.stroke();
}

const wrapped = (text) => text.split(" ").reduce((lines, word) => { const last = lines.at(-1); return last && `${last} ${word}`.length <= NOTE.letters ? [...lines.slice(0, -1), `${last} ${word}`] : [...lines, word]; }, []);
/** The note beside a ring, in the hand of whoever held the magnifying glass. */
export function drawNote(g, w, { at: { x, y, ry }, note, above }) {
  const u = w / PAGE.w, lines = wrapped(note), h = PAGE.h;
  const first = above ? (y - ry) * h - 1.4 - (lines.length - 1) * NOTE.line : (y + ry) * h + NOTE.size + 0.4;
  g.font = `${NOTE.size * u}px ${HAND}`; g.textAlign = "center"; g.lineJoin = "round";
  lines.forEach((line, i) => { const at = [line, x * w, (first + i * NOTE.line) * u]; g.strokeStyle = SHEET; g.lineWidth = NOTE.halo * u; g.strokeText(...at); g.fillStyle = RED; g.fillText(...at); });
}
/** With the glass over it, print that was meant to stay hidden can be read. */
export const SEEN = { ...TONES, faint: RED };
