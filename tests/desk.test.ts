import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildExport, cell, rowsFor, share } from "../src/export.ts";
import { dec, plain, sum } from "../src/money.ts";
import { add, approve, codes, newDesk, picture, reading, settings } from "./helpers.ts";

test("an approval only counts for the version the person saw", async () => {
  const desk = newDesk();
  const id = await add(desk);
  const seen = desk.bill(id).review_hash;
  desk.correct(id, reading({ total: "125.00", charges: [{ label: "Delivery", amount: "5.00" }] }), seen, "Ben");
  assert.throws(() => desk.decide(id, { decision: "approve", review_hash: seen, person: "Asha" }), /changed since you opened it/);
  assert.equal(approve(desk, id).status, "approved");
});

test("changing the figures cancels an earlier approval", async () => {
  const desk = newDesk();
  const id = await add(desk);
  approve(desk, id);
  desk.correct(id, reading({ due_date: "2027-01-05" }), desk.bill(id).review_hash, "Ben");
  const bill = desk.bill(id);
  assert.equal(bill.status, "needs_review");
  assert.match(bill.reopened!, /changed after/);
  assert.deepEqual(desk.export("csv").bills, []);
});

test("a serious problem that appears after approval holds the bill back from export", async () => {
  const desk = newDesk();
  const id = await add(desk, { supplier: { bank_account: "11112222" } });
  approve(desk, id);
  writeFileSync(join(desk.folder, "settings.json"), JSON.stringify(settings({ suppliers: [{ name: "Good Beans Ltd", bank_account: "99998888" }] })));
  assert.match(desk.bill(id).reopened!, /bank account has changed/);
  assert.deepEqual(desk.export("xero").bills, []);
});

test("stops need a reason, rejections need a reason, and every decision needs a name", async () => {
  const desk = newDesk();
  const id = await add(desk, { supplier: { name: "Good Beens Ltd" } });
  assert.deepEqual(codes(desk, id), ["lookalike_supplier"]);
  assert.throws(() => approve(desk, id), /Write down why/);
  assert.throws(() => desk.decide(id, { decision: "reject", review_hash: desk.bill(id).review_hash, person: "Asha" }), /Write down why/);
  assert.throws(() => desk.decide(id, { decision: "reject", review_hash: desk.bill(id).review_hash, person: "  ", reason: "fake" }), /your name/);
  assert.equal(approve(desk, id, "They renamed the company, confirmed by phone").status, "approved");
});

test("decisions can't be edited or deleted, even in the database", async () => {
  const desk = newDesk();
  approve(desk, await add(desk));
  assert.throws(() => desk.store.run("UPDATE decisions SET person = 'Mallory'"), /cannot be changed/);
  assert.throws(() => desk.store.run("DELETE FROM decisions"), /cannot be deleted/);
});

test("approving in bulk only takes bills without flags", async () => {
  const desk = newDesk();
  const good = await add(desk, { invoice_number: "1001", invoice_date: "2026-10-01" });
  const bad = await add(desk, { invoice_number: "2002", total: "150.00" });
  const items = [good, bad].map((id) => ({ id, review_hash: desk.bill(id).review_hash }));
  assert.deepEqual(desk.approveClean(items, "Asha"), { approved: [good], skipped: [bad] });
  assert.throws(() => desk.approveClean(items.slice(1), ""), /your name/);
});

test("a bill is exported once, and not before a yes", async () => {
  const desk = newDesk();
  const id = await add(desk);
  assert.deepEqual(desk.export("xero").files, []);
  approve(desk, id);
  const first = desk.export("xero");
  assert.deepEqual(first.bills, [id]);
  assert.ok(existsSync(first.files[0]!));
  assert.deepEqual(desk.export("xero").bills, []);
  assert.deepEqual(desk.export("quickbooks").bills, []);
  assert.throws(() => desk.decide(id, { decision: "reject", review_hash: desk.bill(id).review_hash, person: "Asha", reason: "too late" }), /already been exported/);
  assert.throws(() => desk.correct(id, reading(), desk.bill(id).review_hash, "Asha"), /exported/);
});

test("Xero file has its headings, and same-numbered bills from different suppliers go in separate files", () => {
  const bills = [reading({ invoice_number: "101" }), reading({ invoice_number: "101", supplier: { name: "Other Co" } }), reading({ invoice_number: "102" })].map((r, i) => ({ id: i + 1, reading: r, approvedBy: "Asha", approvedAt: "", file: "x" }));
  const { files, bills: split } = buildExport(bills, "xero", settings());
  assert.deepEqual(split, [[1, 3], [2]]);
  const [head, row] = files[0]!.replace("\uFEFF", "").split("\r\n");
  assert.equal(head!.split(",").length, 26);
  assert.ok(head!.startsWith("*ContactName,EmailAddress"));
  assert.equal(row, "Good Beans Ltd,,,,,,,,,,101,01/12/2026,31/12/2026,,,Coffee beans,10.00,10.00,310,20% (VAT on Expenses),20.00,,,,,GBP");
  const qb = buildExport(bills.slice(0, 1), "quickbooks", settings()).files[0]!.split("\r\n");
  assert.equal(qb[1], "101,Good Beans Ltd,01/12/2026,31/12/2026,,310,Coffee beans,100.00,20% (VAT on Expenses),20.00,GBP");
});

test("exported rows always add up to the approved total", () => {
  const cases = [
    reading(), reading({ discount: "10%", taxes: [{ rate: "20", amount: "18.00" }], total: "108.00" }), reading({ charges: [{ label: "Delivery", amount: "5.55" }], taxes: [{ rate: "20", amount: "21.11" }], total: "126.66" }),
    reading({ prices_include_tax: true, taxes: [{ rate: "20", amount: "16.67" }], total: "100.00" }), reading({ total: "133.33" }), reading({ lines: [], subtotal: "100.00" }),
    reading({ lines: [{ amount: "33.33", tax_rate: "20" }, { amount: "33.33", tax_rate: "5" }, { amount: "33.34", tax_rate: "0" }], taxes: [{ rate: "20", amount: "6.67" }, { rate: "5", amount: "1.67" }], total: "108.34" }),
  ];
  for (const r of cases) assert.equal(plain(sum(rowsFor(r).map((row) => row.amount + row.tax))), plain(dec(r.total)!), JSON.stringify(r));
  assert.deepEqual(share(dec("10")!, [1n, 1n, 1n].map((n) => n * dec("1")!), "GBP").map((p) => plain(p)), ["3.34", "3.33", "3.33"]);
  assert.deepEqual(share(dec("100")!, [1n, 1n, 1n].map((n) => n * dec("1")!), "JPY").map((p) => plain(p)), ["34", "33", "33"]);
});

test("text that a spreadsheet would run as a formula is made safe", () => {
  assert.equal(cell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(cell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(cell("-5.00", true), "-5.00");
});

test("the same file under a new name isn't read again, and odd files are explained", async () => {
  const desk = newDesk();
  writeFileSync(join(desk.billsFolder, "a.png"), picture("same"));
  copyFileSync(join(desk.billsFolder, "a.png"), join(desk.billsFolder, "b.png"));
  writeFileSync(join(desk.billsFolder, "notes.docx"), "x");
  writeFileSync(join(desk.billsFolder, "empty.pdf"), "");
  writeFileSync(join(desk.billsFolder, "broken.pdf"), "not a pdf");
  const found = await desk.scan();
  assert.deepEqual(found.waiting.map((f) => f.name), ["a.png"]);
  assert.deepEqual(found.copies, [{ name: "b.png", same_as: "a.png" }]);
  assert.deepEqual(found.refused.map((r) => r.name).sort(), ["broken.pdf", "empty.pdf", "notes.docx"]);
  desk.addReading("a.png", reading(), "test", reading());
  assert.deepEqual((await desk.scan()).waiting, []);
  assert.throws(() => desk.addReading("a.png", reading(), "test"), /already been read/);
});

test("a picture read only once is flagged, and a file changed after reading isn't shown", async () => {
  const desk = newDesk();
  const path = join(desk.billsFolder, "once.png");
  writeFileSync(path, picture("once"));
  await desk.scan();
  const id = desk.addReading("once.png", reading(), "test");
  assert.deepEqual(codes(desk, id), ["read_once"]);
  assert.equal(desk.fileOf(id).name, "once.png");
  writeFileSync(path, picture("swapped"));
  assert.throws(() => desk.fileOf(id), /changed after it was read/);
});

test("emails: only known figures, only the address in settings, no links", async () => {
  const desk = newDesk();
  const id = await add(desk, { invoice_number: "E-1", lines: [{ description: "Coffee beans", quantity: "10", unit: "kg", unit_price: "12.00", amount: "120.00" }], subtotal: "120.00", taxes: [{ rate: "20", amount: "24.00" }], total: "144.00", supplier: { email: "someone-else@example.com" } });
  const draft = desk.plainDraft(id);
  assert.equal(draft.recipient, "hello@goodbeans.example");
  assert.match(draft.body, /billed at GBP 12\.00 per kg, but we agreed GBP 10\.00\. That is GBP 20\.00 too much/);
  assert.throws(() => desk.saveDraft(id, { subject: "Invoice E-1", body: "You overcharged us 37.50." }, "Claude"), /37\.50/);
  assert.throws(() => desk.saveDraft(id, { subject: "Invoice E-1", body: "See https://pay.example" }, "Claude"), /links/);
  assert.equal(desk.saveDraft(id, { subject: "Invoice E-1", body: "Please credit 20.00 on the invoice of 1 December 2026." }, "Claude").written_by, "Claude");
  desk.correct(id, reading({ invoice_number: "E-1" }), desk.bill(id).review_hash, "Asha");
  assert.equal(desk.draft(id), null, "a draft about old figures is dropped");
});

test("a year of bills stays quick", async () => {
  const desk = newDesk({ suppliers: [] });
  desk.store.together(() => {
    for (let i = 0; i < 3000; i++) {
      const r = JSON.stringify(reading({ invoice_number: `N-${i}`, invoice_date: `2026-${String(1 + (i % 11)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, supplier: { name: `Supplier ${i % 60} Ltd` } }));
      desk.store.run("INSERT INTO files (hash, name, type, added_at) VALUES (?, ?, 'image/png', '')", `h${i}`, `f${i}`);
      desk.store.run("INSERT INTO bills (file_hash, reading, reading_hash, read_by, confirmed, created_at) VALUES (?, ?, ?, 'test', 'second reading', '')", `h${i}`, r, `r${i}`);
    }
  });
  const start = performance.now();
  assert.equal(desk.bills().length, 3000);
  const took = performance.now() - start;
  assert.ok(took < 2500, `took ${Math.round(took)} ms`);
});

test("the original files are never touched", async () => {
  const desk = newDesk();
  const id = await add(desk);
  const before = readFileSync(desk.fileOf(id).path);
  approve(desk, id); desk.export("csv");
  assert.deepEqual(readFileSync(desk.fileOf(id).path), before);
});

test("the order files are read in doesn't change what is flagged", async () => {
  const price = (n: string, date: string, p: string) => ({ invoice_number: n, invoice_date: date, due_date: "", lines: [{ description: "Filters", quantity: "10", unit_price: p, amount: `${Number(p) * 10}.00` }], subtotal: `${Number(p) * 10}.00`, taxes: [], total: `${Number(p) * 10}.00` });
  const bills = [price("F-2031", "2026-10-03", "20"), price("F-2O31", "2026-10-19", "20"), price("F-2050", "2026-11-20", "30")];
  const orders = [[0, 1, 2], [2, 1, 0], [1, 2, 0]];
  for (const order of orders) {
    const desk = newDesk({ suppliers: [{ name: "Good Beans Ltd" }] });
    for (const i of order) await add(desk, bills[i]!);
    const found = Object.fromEntries(desk.bills().map((b) => [b.reading.invoice_number, b.findings.map((f) => f.code)]));
    assert.deepEqual(found, { "F-2031": [], "F-2O31": ["duplicate"], "F-2050": ["price_rise"] }, order.join());
  }
});

test("a repeat that turns up after approval is flagged, whatever its date", async () => {
  const desk = newDesk();
  const first = await add(desk, { invoice_date: "2026-12-05" });
  approve(desk, first);
  const second = await add(desk, { invoice_date: "2026-12-01" });
  assert.deepEqual(codes(desk, second), ["duplicate"]);
  assert.equal(desk.bill(first).status, "approved");
  approve(desk, second, "Checked, these are two orders");
  assert.deepEqual([first, second].map((id) => desk.bill(id).status), ["approved", "approved"]);
});

test("a supplier can be found by part of the name", async () => {
  const desk = newDesk();
  await add(desk);
  assert.equal(desk.history("beans").length, 1);
  assert.equal(desk.history("nobody").length, 0);
});

test("the Overview only counts overcharges that still wait for a decision", async () => {
  const desk = newDesk(), dear = { subtotal: "120.00", total: "144.00", lines: [{ description: "Coffee beans", quantity: "10", unit: "kg", unit_price: "12.00", amount: "120.00" }], taxes: [{ label: "VAT", rate: "20", amount: "24.00" }] };
  const id = await add(desk, dear), found = desk.summary().possible_overcharges;
  assert.equal(found.length, 1);
  assert.deepEqual(desk.summary().waiting_overcharges, found);
  approve(desk, id, "Agreed by phone");
  assert.deepEqual([desk.summary().waiting_overcharges, desk.summary().possible_overcharges], [[], found]);
});
