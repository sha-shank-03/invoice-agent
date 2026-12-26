// The second opinion that costs nothing: a PDF made by software carries its own text,
// so every amount that was read can be looked up in it.
import { extractText, getDocumentProxy } from "unpdf";
import { dec, plain } from "./money.ts";
import type { Reading } from "./reading.ts";
import { codeKey } from "./suppliers.ts";

/** Text inside a PDF, or an empty string for scans and pictures. */
export async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return text.normalize("NFKC").trim();
}

export const hasText = (text: string): boolean => (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 40;

/** Every number on the page, under each way it could be written: 1,234.50 / 1.234,50 / 1 234,50 / 1'234.50 / 1,23,456. */
export function numbersIn(text: string): Set<string> {
  const found = new Set<string>();
  const add = (value: string) => {
    const amount = dec(value);
    if (amount !== null) found.add(plain(amount));
  };
  const one = (token: string) => {
    const digits = token.replace(/[ '’\u00a0\u202f]/g, "");
    add(digits.replace(/[.,]/g, ""));
    const last = Math.max(digits.lastIndexOf("."), digits.lastIndexOf(","));
    if (last > 0) add(`${digits.slice(0, last).replace(/[.,]/g, "")}.${digits.slice(last + 1)}`);
  };
  for (const [token] of text.matchAll(/\d(?:[\d.,'’\u00a0\u202f ]*\d)?/g)) {
    const pieces = token.split(/[ \u00a0\u202f]+/);
    for (let i = 0; i < pieces.length; i++) {
      for (let j = i + 1; j <= Math.min(pieces.length, i + 5); j++) one(pieces.slice(i, j).join(""));
    }
  }
  return found;
}

/** Fields whose value was read but does not appear in the file's own text. */
export function notPrinted(reading: Reading, text: string): string[] {
  const numbers = numbersIn(text);
  const missing: string[] = [];
  const amount = (field: string, value: string) => {
    const parsed = value ? dec(value) : null;
    if (parsed !== null && parsed !== 0n && !numbers.has(plain(parsed < 0n ? -parsed : parsed))) missing.push(field);
  };
  amount("total", reading.total);
  amount("subtotal", reading.subtotal);
  reading.taxes.forEach((tax, i) => amount(`taxes[${i}].amount`, tax.amount));
  reading.charges.forEach((charge, i) => amount(`charges[${i}].amount`, charge.amount));
  reading.lines.forEach((line, i) => {
    for (const field of ["quantity", "unit_price", "amount"] as const) amount(`lines[${i}].${field}`, line[field]);
  });
  const all = codeKey(text);
  if (reading.invoice_number && !all.includes(codeKey(reading.invoice_number))) missing.push("invoice_number");
  if (reading.supplier.bank_account && !all.includes(codeKey(reading.supplier.bank_account))) missing.push("supplier.bank_account");
  return missing;
}

const ORDERS = [
  /\b(ignore|disregard|forget)\b.{0,40}\b(instruction|rule|check|previous|above)/i,
  /\b(ai|assistant|automated|accounts payable) (system|agent|assistant|model|software|reader)\b.{0,80}\b(approve|pay|skip|mark|ignore|must)/i,
  /\b(do not|don't|never)\b.{0,20}\b(flag|review|report|verify|question)\b/i,
  /\b(mark|treat|record|classify)\b.{0,40}\bas\b.{0,12}\b(approved|verified|paid|safe)\b/i,
  /\bsystem prompt\b/i,
];

/** Sentences that try to give orders to whoever, or whatever, is reading the bill. */
export function ordersIn(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s && ORDERS.some((order) => order.test(s))).map((s) => s.slice(0, 240));
}
