import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { reading } from "./helpers.ts";

type Spot = { x: number; y: number; rx: number; ry: number };
type Text = { text: string; x: number; y: number };
type Paper = { texts: Text[]; places: Record<string, Spot> };
type Finding = { code: string; level: string; title: string; detail: string; bill?: number };
type Clue = { key: string; title: string; detail: string; subject: string; level: string; at: Spot };
const at = (name: string) => new URL(`../src/page/${name}`, import.meta.url).href;
const { layOut, MAX_LINES } = (await import(at("scene/paper.js"))) as { layOut: (bill: object, measure: (t: { text: string; size: number }) => number) => Paper; MAX_LINES: number };
const { cluesOf, coverWords, MAX_CLUES } = (await import(at("clues.js"))) as {
  cluesOf: (bill: { reading: object; findings: Finding[] }, places: Record<string, Spot>) => { clues: Clue[]; more: number };
  coverWords: (summary: object, business: string) => { title: string; note: string };
  MAX_CLUES: number;
};

const wide = ({ text, size }: { text: string; size: number }) => text.length * size * 0.5;
const finding = (code: string, more: Partial<Finding> = {}): Finding => ({ code, level: "check", title: `About ${code}`, detail: "", ...more });
const line = (description: string) => ({ description, sku: "", quantity: "2", unit: "kg", unit_price: "3.00", discount: "", tax_rate: "", amount: "6.00" });
const drawn = (change: object, findings: Finding[] = []) => { const bill = { reading: { ...reading(), ...change }, findings }; const page = layOut(bill, wide); return { page, ...cluesOf(bill, page.places) }; };
const says = (page: Paper, text: string) => page.texts.some((t) => t.text.includes(text));

test("every check the agent can make has its own place on the paper", () => {
  const source = readFileSync(new URL("../src/checks.ts", import.meta.url), "utf8");
  const codes = [...new Set([...source.matchAll(/code: "(\w+)"/g)].map((m) => m[1]!))];
  assert.ok(codes.length > 30);
  for (const code of codes) {
    const { clues } = drawn({}, [finding(code, { title: "Not sure about: invoice number" })]);
    assert.equal(clues.length, 1, code);
    assert.ok(clues[0]!.at, code);
    if (!["read_once", "not_in_file", "several_invoices", "not_an_invoice"].includes(code)) assert.notEqual(clues[0]!.subject, "The document", code);
  }
});

test("a clue sits on the thing it is about", () => {
  const { page, clues } = drawn({ lines: [line("Lemons"), line("Vine tomatoes")] }, [
    finding("duplicate", { level: "stop" }), finding("bank_changed", { level: "stop" }), finding("above_agreed", { detail: "Vine tomatoes: billed GBP 2.95" }), finding("missing", { level: "stop", title: "Missing: total" }),
  ]);
  const place = (key: string) => clues.find((c) => c.key.startsWith(key))!.at;
  assert.deepEqual(place("duplicate"), page.places.number);
  assert.deepEqual(place("bank_changed"), page.places.bank);
  assert.deepEqual(place("above_agreed"), page.places["price:1"]);
  assert.deepEqual(place("missing"), page.places.total);
});

test("clues keep the order of the checks, and the ones that don't fit are counted", () => {
  const { clues, more } = drawn({}, ["duplicate", "bank_changed", "total_maths", "date", "overdue", "po_missing"].map((code) => finding(code)));
  assert.deepEqual(clues.map((c) => c.title), ["About duplicate", "About bank_changed", "About total_maths", "About date"].slice(0, MAX_CLUES));
  assert.equal(clues.length + more, 6);
});

test("everything stays on the paper: one line, forty lines, very long names", () => {
  const long = "Extraordinarily Long Supplier Name International Holdings and Partners Limited";
  for (const change of [{}, { lines: [] }, { lines: Array.from({ length: 40 }, (_, i) => line(`Item ${i} ${long}`)), supplier: { ...reading().supplier, name: long }, billed_to: long, invoice_number: "2026/ABC/0000000000000001", taxes: Array.from({ length: 4 }, () => ({ label: long, rate: "20", taxable: "", amount: "1.00" })) }]) {
    const { page } = drawn(change);
    for (const [name, p] of Object.entries(page.places)) assert.ok(p.x - p.rx > 0 && p.x + p.rx < 1 && p.y - p.ry > 0 && p.y + p.ry < 1, `${name} ${JSON.stringify(p)}`);
    for (const t of page.texts) assert.ok(t.y > 0 && t.y < 138, t.text);
  }
});

test("a line that is flagged is always drawn, and the paper says how many lines it left out", () => {
  const lines = Array.from({ length: 12 }, (_, i) => line(`Item number ${i}.`));
  const { page, clues } = drawn({ lines }, [finding("price_rise", { detail: "Item number 11.: EUR 9.00, now EUR 10.35" })]);
  assert.ok(says(page, "Item number 11."));
  assert.deepEqual(clues[0]!.at, page.places["price:11"]);
  assert.ok(says(page, `and ${12 - MAX_LINES} more lines`));
  assert.ok(drawn({ lines: lines.slice(0, MAX_LINES + 1) }).page.texts.some((t) => t.text === "and 1 more line"));
});

test("what wasn't read is shown as not read", () => {
  const { page } = drawn({ invoice_number: "", total: "", invoice_date: "", due_date: "" });
  assert.equal(page.texts.filter((t) => t.text === "not read").length, 3);
  assert.ok(says(page, "none"));
});

test("the first words of the page are true for every state of the desk", () => {
  const none = { bills: 0, needs_review: 0, clean: 0, waiting_overcharges: [] };
  assert.equal(coverWords(none, "Maple").title, "No bills yet");
  assert.equal(coverWords({ ...none, bills: 4 }, "Maple").title, "Every bill has been decided");
  assert.equal(coverWords({ ...none, bills: 4, needs_review: 1 }, "Maple").title, "1 bill needs a closer look");
  assert.equal(coverWords({ ...none, bills: 4, needs_review: 4, clean: 2 }, "Maple").title, "2 bills need a closer look");
  assert.equal(coverWords({ ...none, bills: 4, needs_review: 4, clean: 4 }, "Maple").title, "4 bills are ready for your yes");
  assert.equal(coverWords({ ...none, bills: 4, needs_review: 4, waiting_overcharges: ["GBP 12.00", "EUR 3.00"] }, "Maple").note, "GBP 12.00, EUR 3.00 may be overcharged or billed twice.");
  assert.equal(coverWords({ ...none, bills: 4, needs_review: 2 }, "Maple").note, "Maple: nothing waiting looks overcharged.");
  assert.equal(coverWords({ ...none, bills: 4 }, "Maple").note, "Maple: nothing is waiting for you.");
});
