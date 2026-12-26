// Everything from a bill is shown as text, never as HTML.
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const money = (amount, currency) => {
  if (!amount) return "Not read";
  const [whole, part] = amount.split(".");
  let digits = 2;
  try { digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits; } catch { /* unknown currency */ }
  const decimals = (part ?? "").padEnd(digits, "0");
  return `${currency} ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${decimals ? `.${decimals}` : ""}`.trim();
};
const names = { invoice_number: "Invoice number", invoice_date: "Invoice date", due_date: "Due date", po_number: "Purchase order", currency: "Currency", subtotal: "Subtotal", discount: "Discount", total: "Total" };

let state = null, open = null, editing = false, busy = false;

async function call(path, data) {
  const response = await fetch(path, data === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}
function tell(text, bad = false) {
  const box = $("message");
  box.textContent = text;
  box.className = `message${bad ? " bad" : ""}`;
  box.hidden = !text;
}
async function attempt(work) {
  if (busy) return;
  busy = true;
  document.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try { await work(); } catch (error) { tell(error.message, true); window.scrollTo(0, 0); }
  finally { busy = false; document.querySelectorAll("button").forEach((b) => { b.disabled = false; }); draw(); }
}
const person = () => {
  const name = $("person").value.trim();
  if (!name) { $("person").focus(); throw new Error("Enter your name first, so the record shows who decided."); }
  return name;
};
const refresh = async () => { state = await call("/api/bills"); };
const show = async (id) => { open = await call(`/api/bills/${id}`); editing = false; };
/** Most serious first, in the same order as the list. */
const urgency = (b) => (b.stops ? 0 : b.checks ? 1 : 2);
const byUrgency = (a, b) => urgency(a) - urgency(b) || a.id - b.id;
const nextBill = () => state.bills.filter((b) => b.status === "needs_review").sort(byUrgency)[0];
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function drawTop() {
  const s = state.summary;
  const flagged = s.needs_review - s.clean;
  $("headline").textContent = flagged ? `${plural(flagged, "bill")} ${flagged === 1 ? "needs" : "need"} a closer look` : s.clean ? `${plural(s.clean, "bill")} waiting, nothing flagged` : s.bills ? "Every bill has been decided" : "No bills yet";
  $("risk").textContent = s.possible_overcharges.length ? `Possible overcharges and repeats: ${s.possible_overcharges.join(" · ")}` : s.bills ? `${state.business}: no overcharges found` : "Read some bills first, then reload this page.";
  $("approve-clean").hidden = !s.clean;
  $("approve-clean").textContent = `Approve ${s.clean} with no flags`;
  document.title = s.needs_review ? `(${s.needs_review}) Bills to review` : "Bills to review";
}

function drawList() {
  const groups = [["Needs a closer look", (b) => b.status === "needs_review" && !b.clean], ["No flags", (b) => b.status === "needs_review" && b.clean], ["Approved, not exported", (b) => b.status === "approved"], ["Exported", (b) => b.status === "exported"], ["Rejected", (b) => b.status === "rejected"]];
  $("list").replaceChildren(...groups.flatMap(([title, pick]) => {
    const bills = state.bills.filter(pick).sort(byUrgency);
    if (!bills.length) return [];
    return [el("h2", { textContent: `${title} (${bills.length})` }), ...bills.map((b) => {
      const more = b.stops + b.checks - 1;
      const waiting = b.status === "needs_review";
      const item = el("button", { className: "item", onclick: () => attempt(async () => { tell(""); await show(b.id); $("desk").classList.add("open"); }) },
        el("strong", { textContent: b.supplier || b.file }), el("span", { className: "sum", textContent: money(b.total, b.currency) }),
        el("span", { className: `why ${waiting ? (b.stops ? "stop" : b.checks ? "check" : "") : ""}`, textContent: waiting && !b.clean ? `${b.first}${more > 0 ? `, and ${more} more` : ""}` : [b.number, b.date].filter(Boolean).join(" · ") }));
      item.setAttribute("aria-current", String(open?.id === b.id));
      return item;
    })];
  }));
}

function drawPaper() {
  const paper = $("paper");
  if (!open) return paper.replaceChildren(el("p", { className: "empty", textContent: "Choose a bill to see it here." }));
  if (paper.dataset.bill === String(open.id)) return;
  paper.dataset.bill = open.id;
  const src = `/api/bills/${open.id}/file`;
  paper.replaceChildren(open.type === "application/pdf" ? el("iframe", { src: `${src}#toolbar=0&navpanes=0&view=FitH`, title: open.file }) : el("img", { src, alt: `Picture of ${open.file}` }));
}

function details() {
  const r = open.reading;
  const row = (name, value) => (value ? [el("dt", { textContent: name }), el("dd", { textContent: value })] : []);
  const plain = (v) => (v ? money(v, r.currency).replace(`${r.currency} `, "") : "");
  return [
    el("h3", { textContent: "What was read" }),
    r.lines.length ? el("div", { className: "scroll" }, el("table", {}, el("thead", {}, el("tr", {}, ...["Item", "Qty", "Price", "Amount"].map((t) => el("th", { textContent: t })))),
      el("tbody", {}, ...r.lines.map((l) => el("tr", {}, el("td", { textContent: l.description }), el("td", { textContent: [l.quantity, l.unit].filter(Boolean).join(" ") }), el("td", { textContent: plain(l.unit_price) }), el("td", { textContent: plain(l.amount) + (l.discount ? ` (less ${l.discount})` : "") })))))) : null,
    el("dl", {}, ...row("Subtotal", plain(r.subtotal)), ...row("Discount", r.discount), ...r.charges.flatMap((c) => row(c.label, plain(c.amount))), ...r.taxes.flatMap((t) => row(`${t.label}${t.rate ? ` ${t.rate}%` : ""}`, plain(t.amount))), ...row("Total", money(r.total, r.currency)),
      ...row("Due", r.due_date), ...row("Purchase order", r.po_number), ...row("Billed to", r.billed_to), ...row("Pay into", r.supplier.bank_account)),
  ];
}

function emailPart() {
  const asks = open.findings.some((f) => f.ask);
  if (open.facts.call_instead) return [el("h3", { textContent: "Contact the supplier" }), el("p", { textContent: "Phone them on a number you already have. Don't use the contact details on this bill, and don't reply to the email it came in." })];
  if (!asks) return [];
  const d = open.draft;
  const buttons = el("div", { className: "actions" });
  if (d) {
    buttons.append(el("button", { textContent: "Copy", onclick: () => attempt(async () => { await navigator.clipboard.writeText(`${d.subject}\n\n${d.body}`); tell("Copied."); }) }),
      el("a", { href: `mailto:${encodeURIComponent(d.recipient).replace("%40", "@")}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`, textContent: "Open in your email" }));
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
  if (!open) return box.replaceChildren(el("div", { className: "body sub", textContent: "The checks for each bill appear here." }));
  if (editing) { if (!box.dataset.editing) { box.replaceChildren(...editForm()); box.dataset.editing = "1"; } return; }
  delete box.dataset.editing;
  const r = open.reading, waiting = open.status === "needs_review";
  const stops = open.findings.some((f) => f.level === "stop"), blocked = open.findings.some((f) => f.blocks);
  const reason = el("textarea", { rows: 2, placeholder: stops && !blocked ? "Why is it fine to pay? Needed to approve or reject" : "Reason, needed to reject" });
  reason.setAttribute("aria-label", "Reason");
  const decide = (decision) => attempt(async () => {
    const id = open.id;
    await call(`/api/bills/${id}/decide`, { decision, review_hash: open.review_hash, person: person(), reason: reason.value });
    await refresh();
    const next = nextBill();
    tell(`Bill ${id} ${decision === "approve" ? "approved" : "rejected"}.`);
    await show(next ? next.id : id);
  });
  const how = { "file text": "Figures compared with the text inside the file.", "second reading": "Read twice from the picture and compared.", person: `Figures confirmed by ${open.read_by}.`, no: "" }[open.confirmed];
  box.replaceChildren(el("div", { className: "body" },
    el("button", { className: "back plain", textContent: "Back to all bills", onclick: () => { open = null; $("desk").classList.remove("open"); delete $("paper").dataset.bill; draw(); } }),
    el("h2", { textContent: r.supplier.name || open.file }), el("p", { className: "sub", textContent: [r.invoice_number, r.invoice_date].filter(Boolean).join(" · ") }),
    el("p", { className: "total", textContent: money(r.total, r.currency) }),
    open.at_risk !== "0" ? el("p", { textContent: `Up to ${money(open.at_risk, r.currency)} may be wrongly billed.` }) : null,
    open.reopened ? el("div", { className: "finding check", textContent: open.reopened }) : null,
    ...(open.findings.length ? open.findings.map((f) => el("div", { className: `finding ${f.level}` }, el("b", { textContent: f.title }), f.detail,
      f.bill ? el("div", {}, el("button", { className: "plain", textContent: `Open bill ${f.bill}`, onclick: () => attempt(() => show(f.bill)) })) : null)) : [el("div", { className: "finding good", textContent: "Nothing was flagged. The sums work, and it matches your settings and earlier bills." })]),
    ...details(), how ? el("p", { className: "sub how", textContent: how }) : null,
    open.status !== "exported" ? el("button", { className: "plain", textContent: "Correct the figures", onclick: () => { editing = true; draw(); } }) : null,
    ...emailPart(),
    el("h3", { textContent: "What happened" }), el("ul", { className: "log" }, ...open.log.map((l) => el("li", { textContent: `${l.at.slice(0, 16).replace("T", " ")} UTC: ${l.event} ${l.detail}` }))),
  ), waiting ? el("div", { className: "decide" }, blocked ? el("p", { className: "sub", textContent: "This can't be approved until the figures are corrected." }) : null, reason,
    el("div", { className: "row" }, el("button", { textContent: "Reject", onclick: () => decide("reject") }), blocked ? null : el("button", { className: stops ? "" : "yes", textContent: stops ? "Approve anyway" : "Approve", onclick: () => decide("approve") }))) : null);
}

function draw() { if (!state) return; drawTop(); drawList(); drawPaper(); drawReview(); }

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
  if (first && window.innerWidth >= 1000) await show(first.id);
});
