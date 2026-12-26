import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Desk } from "../src/desk.ts";
import type { Reading } from "../src/reading.ts";
import { parseSettings, type Settings } from "../src/settings.ts";

// The smallest PNG. Each test bill gets its own bytes added at the end, so every file is different.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
export const picture = (mark: string) => Buffer.concat([PNG, Buffer.from(mark)]);

type Rough = Partial<Omit<Reading, "supplier" | "lines" | "taxes">> & { supplier?: Partial<Reading["supplier"]>; lines?: Partial<Reading["lines"][number]>[]; taxes?: Partial<Reading["taxes"][number]>[] };

export function reading(change: Rough = {}): Reading {
  const { supplier, lines, taxes, ...rest } = change;
  return {
    document_type: "invoice", invoices_in_file: 1, billed_to: "Test Cafe Ltd", invoice_number: "A-100", invoice_date: "2026-12-01", due_date: "2026-12-31", po_number: "", currency: "GBP",
    prices_include_tax: false, subtotal: "100.00", discount: "", charges: [], total: "120.00", amount_due: "", unclear: [], text_aimed_at_software: [], ...rest,
    supplier: { name: "Good Beans Ltd", tax_id: "", email: "", bank_account: "", ...supplier },
    lines: (lines ?? [{ description: "Coffee beans", quantity: "10", unit: "kg", unit_price: "10.00", amount: "100.00" }]).map((l) => ({ description: "Item", sku: "", quantity: "", unit: "", unit_price: "", discount: "", tax_rate: "", amount: "", ...l })),
    taxes: (taxes ?? [{ label: "VAT", rate: "20", amount: "20.00" }]).map((t) => ({ label: "VAT", rate: "", taxable: "", amount: "", ...t })),
  };
}

export const settings = (change: Record<string, unknown> = {}): Settings => parseSettings({
  business: { name: "Test Cafe Ltd" }, approval_limits: { GBP: "1000" },
  suppliers: [{ name: "Good Beans Ltd", email: "hello@goodbeans.example", currency: "GBP", account: "310", agreed_prices: [{ item: "Coffee beans", price: "10.00", unit: "kg" }] }],
  export: { default_account: "400", tax_names: { "20": "20% (VAT on Expenses)", "0": "Zero Rated" } }, ...change,
});

export function newDesk(change: Record<string, unknown> = {}): Desk {
  const folder = Desk.init(mkdtempSync(join(tmpdir(), "bills-")));
  writeFileSync(join(folder, "settings.json"), JSON.stringify(settings(change)));
  return new Desk(folder, { now: () => new Date("2026-12-20T10:00:00Z") });
}

let count = 0;
/** Puts a picture in the bills folder and records both readings of it. Returns the bill number. */
export async function add(desk: Desk, change: Rough = {}): Promise<number> {
  const name = `bill-${++count}.png`;
  writeFileSync(join(desk.billsFolder, name), picture(name));
  await desk.scan();
  return desk.addReading(name, reading(change), "test", reading(change));
}

export const codes = (desk: Desk, id: number) => desk.bill(id).findings.map((f) => f.code);
export const approve = (desk: Desk, id: number, reason = "") => desk.decide(id, { decision: "approve", review_hash: desk.bill(id).review_hash, person: "Asha", reason });
