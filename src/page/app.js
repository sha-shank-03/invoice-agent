// The bill page. Everything from a bill is shown as text, never as HTML.
import { $, arrive, badge, bare, call, cash, day, drawStates, el, fit, isLong, keepPlace, letItLand, listBack, listKeys, mark, moment, nothing, plural, readable, roll, startAtTop, tell } from "/kit.js";

const money = (amount, currency) => (amount ? cash(amount, currency) : "Not read");
const names = { invoice_number: "Invoice number", invoice_date: "Invoice date", due_date: "Due date", po_number: "Purchase order", currency: "Currency", subtotal: "Subtotal", discount: "Discount", total: "Total" };

let state = null, open = null, editing = false, busy = false, landed = null, only = "";

async function attempt(work) {
  if (busy) return;
  busy = true;
  const focused = document.activeElement?.closest?.(".item")?.dataset.id;
  document.body.setAttribute("aria-busy", "true");
  document.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try { await work(); } catch (error) { tell(error.message, true); }
  finally { busy = false; document.querySelectorAll("button").forEach((b) => { b.disabled = false; }); document.body.removeAttribute("aria-busy"); draw(); if (focused) $("items").querySelector(`[data-id="${focused}"]`)?.focus({ preventScroll: true }); }
}
const person = () => {
  const name = $("person").value.trim();
  if (!name) { $("person").focus(); throw new Error("Enter your name at the top first, so the record shows who decided."); }
  return name;
};
const currencies = () => [...new Set(state.bills.map((b) => b.currency))];
const refresh = async () => { state = await call("/api/bills"); };
const show = async (id) => { open = await call(`/api/bills/${id}`); editing = false; };
/** Most serious first, in the same order as the list. */
const urgency = (b) => (b.stops ? 0 : b.checks ? 1 : 2);
const byUrgency = (a, b) => urgency(a) - urgency(b) || a.id - b.id;
const nextBill = () => { const waiting = state.bills.filter((b) => b.status === "needs_review").sort(byUrgency); return waiting.find((b) => kindOf(b) === only) ?? waiting[0]; };
const kindOf = (b) => (b.status === "rejected" ? "no" : b.status !== "needs_review" ? "done" : b.stops ? "stop" : b.checks ? "check" : "clean");
const pick = (id) => attempt(async () => { tell(""); await show(id); $("desk").classList.add("open"); });

function drawTop() {
  const s = state.summary;
  const flagged = s.needs_review - s.clean;
  const number = flagged || s.clean;
  if (number) roll($("number"), number); else $("number").replaceChildren();
  $("headline").textContent = flagged ? ` ${flagged === 1 ? "bill needs" : "bills need"} a closer look` : s.clean ? ` ${s.clean === 1 ? "bill" : "bills"} waiting, nothing flagged` : s.bills ? "Every bill has been decided" : "No bills yet";
  $("risk").textContent = s.possible_overcharges.length ? `${readable(s.possible_overcharges.join(", "), currencies())} may be overcharged or billed twice.` : s.bills ? `${state.business}: no overcharges found.` : "Put some bills in your bills folder and read them, then reload this page.";
  $("approve-clean").hidden = !s.clean;
  $("approve-clean").textContent = `Approve ${s.clean} with no flags`;
  const kinds = state.bills.map(kindOf), count = (kind) => kinds.filter((k) => k === kind).length;
  if (only && !count(only)) only = "";
  drawStates($("states"), [["stop", count("stop"), "to stop"], ["check", count("check"), "to check"], ["clean", count("clean"), "with no flags"], ["done", count("done"), "approved"], ["no", count("no"), "rejected"]], only, (kind) => { only = kind; drawTop(); drawList(); });
  document.title = s.needs_review ? `(${s.needs_review}) Bills to review` : "Bills to review";
}

const found = (b) => { const words = $("find").value.trim().toLowerCase(); return !words || `${b.supplier} ${b.number} ${b.file} ${b.total} ${money(b.total, b.currency)} ${b.first}`.toLowerCase().includes(words); };

function drawList() {
  const waiting = (b) => b.status === "needs_review";
  const groups = [["Stop", (b) => waiting(b) && b.stops], ["Check", (b) => waiting(b) && !b.stops && b.checks], ["No flags", (b) => waiting(b) && !b.stops && !b.checks], ["Approved, not exported", (b) => b.status === "approved"], ["Exported", (b) => b.status === "exported"], ["Rejected", (b) => b.status === "rejected"]];
  const shown = state.bills.filter((b) => found(b) && (!only || kindOf(b) === only));
  const rows = groups.flatMap(([title, belongs]) => {
    const bills = shown.filter(belongs).sort(byUrgency);
    if (!bills.length) return [];
    return [el("h2", {}, title, el("span", { textContent: bills.length })), ...bills.map((b) => {
      const more = b.stops + b.checks - 1;
      const sum = money(b.total, b.currency);
      const item = el("button", { className: `item${isLong(sum) ? " long" : ""}`, onclick: () => pick(b.id) }, mark(kindOf(b)),
        el("strong", { textContent: b.supplier || b.file }), el("span", { className: "sum", textContent: sum }),
        el("span", { className: "why", textContent: waiting(b) && !b.clean ? `${b.first}${more > 0 ? `, and ${more} more` : ""}` : [b.number, day(b.date)].filter(Boolean).join(", ") }));
      item.dataset.id = b.id;
      item.setAttribute("aria-current", String(open?.id === b.id));
      return item;
    })];
  });
  keepPlace($("list"), () => $("items").replaceChildren(...(rows.length ? rows : [nothing(state.bills.length ? `No bill ${only ? "in this group " : ""}matches that.` : "Bills you read will be listed here.", only, () => { only = ""; drawTop(); drawList(); })])));
}

function drawPaper() {
  const paper = $("paper");
  if (!open) { delete paper.dataset.bill; return paper.replaceChildren(state.bills.length ? el("p", { className: "empty", textContent: "Choose a bill to see it here." }) : el("p", { className: "empty" }, el("b", { textContent: "No bills yet" }), "Put PDFs or photos in your bills folder, read them, then reload this page.")); }
  if (paper.dataset.bill !== String(open.id)) {
    paper.dataset.bill = open.id;
    const src = `/api/bills/${open.id}/file`, pdf = open.type === "application/pdf";
    paper.replaceChildren(el("div", { className: `page arrive${pdf ? "" : " photo"}` }, pdf ? el("iframe", { src: `${src}#toolbar=0&navpanes=0&view=FitH`, title: open.file }) : el("img", { src, alt: `Picture of ${open.file}` })));
  }
  const d = open.status === "needs_review" ? null : open.decision;
  paper.querySelector(".badge")?.remove();
  if (d) paper.append(badge(d.decision === "approve" ? "Approved" : "Rejected", d.person, d.at, { no: d.decision !== "approve", fresh: landed === open.id }));
  landed = null;
}

function details() {
  const r = open.reading;
  const row = (name, value, className = "") => (value ? [el("dt", { textContent: name }), el("dd", { textContent: value, className })] : []);
  const plain = (v) => (v ? bare(v, r.currency) : "");
  return [
    el("h3", { textContent: "What was read" }),
    r.lines.length ? el("div", { className: "scroll" }, el("table", {}, el("thead", {}, el("tr", {}, ...["Item", "Qty", "Price", "Amount"].map((t) => el("th", { textContent: t })))),
      el("tbody", {}, ...r.lines.map((l) => el("tr", {}, el("td", { textContent: l.description }), el("td", { textContent: [l.quantity, l.unit].filter(Boolean).join(" ") }), el("td", { textContent: plain(l.unit_price) }), el("td", { textContent: plain(l.amount) + (l.discount ? ` (less ${l.discount})` : "") })))))) : null,
    el("dl", {}, ...row("Subtotal", plain(r.subtotal)), ...row("Discount", r.discount), ...r.charges.flatMap((c) => row(c.label, plain(c.amount))), ...r.taxes.flatMap((t) => row(`${t.label}${t.rate ? ` ${t.rate}%` : ""}`, plain(t.amount))), ...row("Total", money(r.total, r.currency), "sum"),
      ...row("Due", day(r.due_date)), ...row("Purchase order", r.po_number), ...row("Billed to", r.billed_to), ...row("Pay into", r.supplier.bank_account)),
  ];
}

function emailPart() {
  const asks = open.findings.some((f) => f.ask);
  if (open.facts.call_instead) return [el("h3", { textContent: "Phone the supplier" }), el("p", { textContent: "Call on a number you already have. Don't use the contact details on this bill, and don't reply to the email it came in." })];
  if (!asks) return [];
  const d = open.draft;
  const buttons = el("div", { className: "actions" });
  if (d) {
    buttons.append(el("button", { textContent: "Copy", onclick: () => attempt(async () => { await navigator.clipboard.writeText(`${d.subject}\n\n${d.body}`); tell("Copied."); }) }),
      el("a", { className: "button", href: `mailto:${encodeURIComponent(d.recipient).replace("%40", "@")}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`, textContent: "Open in your email" }));
  } else buttons.append(el("button", { textContent: "Write an email", onclick: () => attempt(async () => { await call(`/api/bills/${open.id}/draft`, {}); await show(open.id); }) }));
  if (open.can_ask) buttons.append(el("button", { textContent: "Ask Claude to look into it", onclick: () => attempt(async () => { tell("Claude is looking into it. This can take a minute."); const a = await call(`/api/bills/${open.id}/ask`, {}); await show(open.id); tell(a.summary); }) }));
  return [el("h3", { textContent: "Ask the supplier" }), d ? el("div", { className: "email" }, el("div", { className: "sub", textContent: d.recipient ? `To ${d.recipient}` : "No email address for this supplier in your settings" }), el("strong", { textContent: d.subject }), el("pre", { textContent: d.body }), buttons) : buttons];
}

function editForm() {
  const copy = structuredClone(open.reading);
  const field = (label, get, set) => { const input = el("input", { value: get() }); input.oninput = () => set(input.value.trim()); return el("label", { textContent: label }, input); };
  const top = (key) => field(names[key], () => copy[key], (v) => { copy[key] = v; });
  const lines = el("div", { className: "edit" });
  const drawLines = () => lines.replaceChildren(...copy.lines.map((l, i) => el("div", { className: "line" },
    field(`Line ${i + 1}`, () => l.description, (v) => { l.description = v; }),
    el("div", { className: "trio" }, field("Quantity", () => l.quantity, (v) => { l.quantity = v; }), field("Price", () => l.unit_price, (v) => { l.unit_price = v; }), field("Amount", () => l.amount, (v) => { l.amount = v; })),
    el("div", {}, el("button", { className: "plain", type: "button", textContent: "Remove line", onclick: () => { copy.lines.splice(i, 1); drawLines(); } })))),
    el("div", {}, el("button", { type: "button", textContent: "Add a line", onclick: () => { copy.lines.push({ description: "", sku: "", quantity: "", unit: "", unit_price: "", discount: "", tax_rate: "", amount: "" }); drawLines(); } })));
  drawLines();
  return [el("div", { className: "body" }, el("h2", { textContent: "Correct the figures" }), el("p", { className: "sub", textContent: "Type what is printed on the bill. Write amounts like 1234.50 and dates like 2026-12-31." }),
    el("div", { className: "edit" }, field("Supplier", () => copy.supplier.name, (v) => { copy.supplier.name = v; }), top("invoice_number"),
      el("div", { className: "pair" }, top("invoice_date"), top("due_date")), el("div", { className: "pair" }, top("currency"), top("po_number")), lines,
      el("div", { className: "pair" }, top("subtotal"), top("discount")), ...copy.charges.map((c) => field(c.label || "Charge", () => c.amount, (v) => { c.amount = v; })),
      ...copy.taxes.map((t) => field(`${t.label || "Tax"} ${t.rate}%`, () => t.amount, (v) => { t.amount = v; })), top("total"),
      el("label", { textContent: "Type of document" }, (() => { const s = el("select", { onchange: () => { copy.document_type = s.value; } }, ...["invoice", "receipt", "credit_note", "statement", "quote", "reminder", "other"].map((v) => el("option", { value: v, textContent: v.replace("_", " "), selected: v === copy.document_type }))); return s; })()))),
  el("div", { className: "decide" }, el("div", { className: "row" }, el("button", { textContent: "Cancel", onclick: () => { editing = false; draw(); } }),
    el("button", { className: "yes", textContent: "Save and check again", onclick: () => attempt(async () => { await call(`/api/bills/${open.id}/correct`, { reading: copy, review_hash: open.review_hash, person: person() }); await refresh(); await show(open.id); tell("Saved. The checks ran again on your figures."); }) })))];
}

function drawReview() {
  const box = $("review");
  if (!open) return box.replaceChildren(el("div", { className: "body sub", textContent: "What was found on a bill, and your decision, appear here." }));
  if (editing) { if (!box.dataset.editing) { box.replaceChildren(...editForm()); box.dataset.editing = "1"; } return; }
  delete box.dataset.editing;
  const r = open.reading, waiting = open.status === "needs_review";
  const stops = open.findings.some((f) => f.level === "stop"), blocked = open.findings.some((f) => f.blocks);
  const reason = el("textarea", { rows: 2, placeholder: stops && !blocked ? "Why is it fine to pay? Needed to approve or reject" : "Reason, needed to reject" });
  reason.setAttribute("aria-label", "Reason");
  const decide = (decision) => attempt(async () => {
    const id = open.id;
    const bill = await call(`/api/bills/${id}/decide`, { decision, review_hash: open.review_hash, person: person(), reason: reason.value });
    await refresh();
    open = { ...open, ...bill };
    landed = id;
    drawTop(); drawPaper();
    await letItLand();
    const next = nextBill();
    tell(`${bill.reading.supplier.name || `Bill ${id}`} ${decision === "approve" ? "approved" : "rejected"}.`);
    await show(next ? next.id : id);
  });
  const how = { "file text": "Figures compared with the text inside the file.", "second reading": "Read twice from the picture and compared.", person: `Figures confirmed by ${open.read_by}.`, no: "" }[open.confirmed];
  box.replaceChildren(el("div", { className: "body" },
    el("h2", { textContent: r.supplier.name || open.file }), el("p", { className: "sub", textContent: [r.invoice_number, day(r.invoice_date)].filter(Boolean).join(", ") }),
    fit(el("p", { className: "total", textContent: money(r.total, r.currency) })),
    open.at_risk !== "0" ? el("p", { className: "risk", textContent: `Up to ${money(open.at_risk, r.currency)} may be wrongly billed.` }) : null,
    el("div", { className: "slips" }, open.reopened ? el("div", { className: "slip check", textContent: open.reopened }) : null,
      open.findings.length ? open.findings.map((f) => el("div", { className: `slip ${f.level}` }, el("b", { textContent: f.title }), readable(f.detail, currencies()),
        f.bill ? el("div", {}, el("button", { className: "plain", textContent: `Open bill ${f.bill}`, onclick: () => pick(f.bill) })) : null)) : el("div", { className: "slip good" }, el("b", { textContent: "Nothing was flagged" }), "The sums work, and it matches your settings and earlier bills.")),
    ...emailPart(),
    ...details(), how ? el("p", { className: "sub how", textContent: how }) : null,
    open.status !== "exported" ? el("button", { className: "plain", textContent: "Correct the figures", onclick: () => { editing = true; draw(); $("review").scrollTop = 0; } }) : null,
    el("h3", { textContent: "What happened" }), el("ul", { className: "log" }, ...open.log.map((l) => el("li", {}, el("time", { dateTime: l.at, textContent: moment(l.at) }), el("span", { textContent: `${l.event} ${l.detail}` })))),
  ), waiting ? el("div", { className: "decide" }, blocked ? el("p", { className: "sub", textContent: "This can't be approved until the figures are corrected." }) : null, reason,
    el("div", { className: "row" }, el("button", { textContent: "Reject", onclick: () => decide("reject") }), blocked ? null : el("button", { className: stops ? "" : "yes", textContent: stops ? "Approve anyway" : "Approve", onclick: () => decide("approve") }))) : null);
}

function draw() {
  if (!state) return;
  const opened = open && $("paper").dataset.bill !== String(open.id);
  if (opened && only && kindOf(state.bills.find((x) => x.id === open.id)) !== only) only = ""; // The list never hides what you just opened.
  drawTop(); drawList(); drawPaper(); drawReview();
  if (opened) arrive($("review").firstChild);
  startAtTop(open?.id, $("review"));
}

listKeys($("list"), () => editing);
listBack(() => { open = null; draw(); });
$("find").oninput = drawList;
$("person").value = localStorage.getItem("person") ?? "";
$("person").onchange = () => localStorage.setItem("person", $("person").value.trim());
$("approve-clean").onclick = () => attempt(async () => {
  const items = state.bills.filter((b) => b.status === "needs_review" && b.clean).map(({ id, review_hash }) => ({ id, review_hash }));
  const done = await call("/api/approve-clean", { items, person: person() });
  await refresh();
  if (open) await show(open.id);
  tell(`${plural(done.approved.length, "bill")} approved.${done.skipped.length ? ` ${done.skipped.length} changed since you loaded the page, so they were left for you.` : ""}`);
});
$("export").onclick = () => attempt(async () => {
  const done = await call("/api/export", { format: $("format").value });
  await refresh();
  if (open) await show(open.id);
  tell(done.files.length ? [`Exported ${plural(done.bills.length, "bill")} to:`, ...done.files, ...done.warnings].join("\n") : "Nothing to export yet. Approve some bills first.");
});

attempt(async () => {
  await refresh();
  const first = nextBill();
  if (first && window.innerWidth >= 1040) await show(first.id);
});
