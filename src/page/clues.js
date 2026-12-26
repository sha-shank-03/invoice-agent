// What the checks found, put where it belongs on the paper, and the first words of the page.
import { plural } from "./kit.js";

export const MAX_CLUES = 4;
/** For every check: what it is about on the bill, and the note written beside it. The names are the codes in src/checks.ts. */
const ABOUT = {
  line_maths: ["amount", "doesn't multiply out"], lines_sum: ["subtotal", "lines don't add up"], total_maths: ["total", "doesn't add up"], tax_unchecked: ["tax", "not checked"], tax_maths: ["tax", "doesn't match the rate"],
  not_an_invoice: ["title", "not an invoice"], several_invoices: ["title", "more than one here"], unclear: ["field", "not sure"], missing: ["field", "can't read it"], not_in_file: ["title", "one value differs"], read_once: ["title", "read only once"],
  orders_in_bill: ["hidden", "written for an AI"], date: ["date", "odd date"], overdue: ["due", "past its date"],
  rejected_before: ["number", "you said no before"], replaces_rejected: ["number", "replaces another"], duplicate: ["number", "seen this before"], number_reused: ["number", "number used before"], possible_duplicate: ["number", "a repeat?"],
  lookalike_supplier: ["supplier", "not the usual name"], new_supplier: ["supplier", "who is this?"], tax_id_changed: ["taxid", "not the usual one"], bank_changed: ["bank", "not the usual one"], wrong_business: ["to", "not your name"],
  currency: ["total", "unusual currency"], tax_rate: ["tax", "unusual rate"], unusual_total: ["total", "much more than usual"], over_limit: ["total", "over your limit"], split_bill: ["total", "one bill in two?"],
  price_unchecked: ["price", "not compared"], above_agreed: ["price", "more than agreed"], price_rise: ["price", "it went up"], po_missing: ["po", "should have one"], po_unknown: ["po", "not one of yours"], over_order: ["po", "more than ordered"],
};
const SUBJECTS = {
  title: "The document", number: "The bill number", date: "The date", due: "The due date", po: "The purchase order", supplier: "The supplier", taxid: "The tax number", to: "Who it is billed to",
  price: "A price", amount: "A line", subtotal: "The subtotal", tax: "The tax", total: "The total", bank: "The bank account", hidden: "Something in the small print",
};
/** The words the checks use for a field that is missing or unclear, and where that field is on the paper. */
const FIELDS = [[/bank|account/, "bank"], [/order|\bpo\b/, "po"], [/due/, "due"], [/date/, "date"], [/subtotal/, "subtotal"], [/total|currency|amount due/, "total"], [/tax id|tax number/, "taxid"], [/tax/, "tax"], [/supplier/, "supplier"], [/billed to/, "to"], [/price/, "price"], [/line|quantity|description|amount/, "amount"], [/number/, "number"]];

const fieldIn = (title) => FIELDS.find(([words]) => words.test(title.toLowerCase()))?.[1] ?? "title";
/** The line a finding names, or the first one. */
const lineOf = ({ detail }, lines) => Math.max(0, lines.findIndex((l) => l.description && detail.includes(l.description)));

/** The findings as clues, in the order the checks gave them: the most serious first. `more` is how many didn't fit. */
export function cluesOf({ reading, findings }, places) {
  const clues = findings.slice(0, MAX_CLUES).map((f, i) => {
    const [about, note] = ABOUT[f.code] ?? ["title", "look at this"], part = about === "field" ? fieldIn(f.title) : about;
    const place = part === "price" || part === "amount" ? `${part}:${lineOf(f, reading.lines)}` : part;
    return { key: `${f.code}-${i}`, level: f.level, title: f.title, detail: f.detail, subject: SUBJECTS[part], note: f.bill ? `also bill ${f.bill}?` : note, at: places[place] ?? places.title, above: part === "number" || part === "total" };
  });
  return { clues, more: findings.length - clues.length };
}

/** The headline and the line under it. They count the same bills as the list in Review. */
export function coverWords(s, business) {
  const flagged = s.needs_review - s.clean, one = (n, yes, no) => (n === 1 ? yes : no);
  const title = flagged ? `${plural(flagged, "bill")} ${one(flagged, "needs", "need")} a closer look` : s.clean ? `${plural(s.clean, "bill")} ${one(s.clean, "is", "are")} ready for your yes` : s.bills ? "Every bill has been decided" : "No bills yet";
  const note = s.waiting_overcharges.length ? `${s.waiting_overcharges.join(", ")} may be overcharged or billed twice.` : s.needs_review ? `${business}: nothing waiting looks overcharged.` : s.bills ? `${business}: nothing is waiting for you.` : "Put some bills in your bills folder and read them, then reload this page.";
  return { title, note };
}
