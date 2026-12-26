import { abs, cent, dec, div, minorDigits, mul, plain, round, sum, type Dec } from "./money.ts";
import type { Reading } from "./reading.ts";
import type { Settings } from "./settings.ts";
import { findSupplier } from "./suppliers.ts";

export const FORMATS = ["xero", "quickbooks", "csv"] as const;
export type Format = (typeof FORMATS)[number];
export type Exportable = { id: number; reading: Reading; approvedBy: string; approvedAt: string; file: string };

/** A cell that starts with = + - or @ can run as a formula in a spreadsheet, so text cells are made safe. */
export function cell(text: string, isNumber = false): string {
  const safe = !isNumber && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

type Row = { text: string; quantity: Dec; price: Dec; amount: Dec; tax: Dec; rate: string };
const zero = (text: string): Dec => (text ? (dec(text) ?? 0n) : 0n);

/** Shares an amount out in proportion, to the last cent, so the parts always add back up. */
export function share(total: Dec, weights: Dec[], currency: string): Dec[] {
  const all = sum(weights);
  if (all === 0n) return weights.map((_, i) => (i === 0 ? total : 0n));
  const parts = weights.map((w) => round(div(mul(total, w), all), currency));
  let left = total - sum(parts);
  const step = left < 0n ? -cent(currency) : cent(currency);
  for (let i = 0; left !== 0n && i < parts.length * 4; i++) {
    const at = i % parts.length;
    if (abs(left) < cent(currency)) { parts[at]! += left; left = 0n; } else { parts[at]! += step; left -= step; }
  }
  return parts;
}

/** Tax-exclusive rows that add up to exactly the approved total. */
export function rowsFor(reading: Reading): Row[] {
  const cur = reading.currency;
  const total = zero(reading.total);
  const tax = sum(reading.taxes.map((t) => zero(t.amount)));
  const net = total - tax;
  const rates = [...new Set(reading.taxes.filter((t) => zero(t.amount) !== 0n).map((t) => t.rate).filter(Boolean).map((r) => plain(dec(r)!)))];
  const rate = rates.length === 1 ? rates[0]! : rates.length === 0 ? "0" : "";
  const lines = reading.lines.map((l) => ({ ...l, sum: zero(l.amount) }));
  const extras = reading.charges.map((c) => ({ label: c.label, sum: zero(c.amount) })).filter((c) => c.sum !== 0n);
  const splits = !reading.prices_include_tax && !reading.discount && lines.length > 0 && extras.every((e) => e.sum > 0n)
    && lines.every((l) => l.sum >= 0n) && sum([...lines, ...extras].map((l) => l.sum)) === net;
  if (!splits) {
    // Discounts, tax-inclusive prices and bills approved despite wrong sums go in as one line for the approved amount.
    const text = lines.length === 1 ? lines[0]!.description : `${lines.length || "All"} items, see the bill`;
    return [{ text, quantity: dec("1")!, price: net, amount: net, tax, rate }];
  }
  const parts = [...lines.map((l) => ({ text: l.description, sum: l.sum, quantity: l.quantity, price: l.unit_price, rate: l.tax_rate })),
    ...extras.map((e) => ({ text: e.label, sum: e.sum, quantity: "", price: "", rate: "" }))];
  const known = reading.taxes.length === 1 || !lines.every((l) => l.tax_rate);
  const weights = known && !lines.some((l) => l.tax_rate) ? parts.map((p) => p.sum) : parts.map((p) => mul(p.sum, zero(p.rate)));
  const taxes = share(tax, weights.some((w) => w !== 0n) ? weights : parts.map((p) => p.sum), cur);
  return parts.map((p, i) => {
    const quantity = p.quantity ? dec(p.quantity) : null, price = p.price ? dec(p.price) : null;
    const exact = quantity && price !== null && mul(quantity, price) === p.sum;
    return { text: p.text, quantity: exact ? quantity : dec("1")!, price: exact ? price : p.sum, amount: p.sum, tax: taxes[i]!, rate: p.rate ? plain(dec(p.rate)!) : rate };
  });
}

function dateText(iso: string, format: Settings["export"]["date_format"]): string {
  if (!iso || format === "YYYY-MM-DD") return iso;
  const [y, m, d] = iso.split("-");
  return format === "DD/MM/YYYY" ? `${d}/${m}/${y}` : `${m}/${d}/${y}`;
}

const XERO = "*ContactName,EmailAddress,POAddressLine1,POAddressLine2,POAddressLine3,POAddressLine4,POCity,PORegion,POPostalCode,POCountry,*InvoiceNumber,*InvoiceDate,*DueDate,Total,InventoryItemCode,Description,*Quantity,*UnitAmount,*AccountCode,*TaxType,TaxAmount,TrackingName1,TrackingOption1,TrackingName2,TrackingOption2,Currency".split(",");
const QUICKBOOKS = ["Bill no.", "Supplier", "Bill Date", "Due Date", "Memo", "Account", "Line Description", "Line Amount", "Line Tax Code", "Line Tax Amount", "Currency"];
const PLAIN = ["bill", "supplier", "invoice_number", "invoice_date", "due_date", "po_number", "currency", "account", "description", "quantity", "unit_price", "net", "tax_rate", "tax", "approved_by", "approved_at", "file"];

const MOST_BILLS: Record<Format, number> = { xero: 100, quickbooks: 100, csv: Number.MAX_SAFE_INTEGER };
const MOST_ROWS: Record<Format, number> = { xero: 500, quickbooks: 999, csv: Number.MAX_SAFE_INTEGER };

/**
 * One or more files. Both programs join rows that share an invoice number into one bill, and Xero does it
 * even when the suppliers differ, so bills with the same number always go into different files.
 */
export function buildExport(bills: Exportable[], format: Format, settings: Settings): { files: string[]; warnings: string[]; bills: number[][] } {
  const warnings = new Set<string>();
  const files: { numbers: Set<string>; rows: string[]; ids: number[] }[] = [];
  for (const bill of bills) {
    const { reading } = bill;
    const { supplier } = findSupplier(settings, reading.supplier.name, reading.supplier.tax_id);
    const name = supplier?.name ?? reading.supplier.name;
    const account = supplier?.account || settings.export.default_account;
    if (!account) warnings.add(`${name}: no account set, so that column is empty. Add "account" for this supplier, or a default_account, in settings.json.`);
    const issued = dateText(reading.invoice_date, settings.export.date_format);
    // A due date is required by both programs. If the bill doesn't print one, the invoice date is used and we say so.
    const due = dateText(reading.due_date || reading.invoice_date, settings.export.date_format);
    if (!reading.due_date && format !== "csv") warnings.add(`${name} ${reading.invoice_number}: no due date on the bill, so the invoice date was used.`);
    const places = minorDigits(reading.currency);
    const rows = rowsFor(reading).map((row) => {
      const taxName = row.rate ? (settings.export.tax_names[row.rate] ?? "") : "";
      if (!taxName && format !== "csv") warnings.add(row.rate ? `Tax ${row.rate}%: no name set, so that column is empty. Add it to export.tax_names in settings.json.` : `${name} ${reading.invoice_number}: several tax rates, so choose the tax code yourself.`);
      const n = (a: Dec) => cell(plain(a, places), true);
      const t = (s: string) => cell(s);
      if (format === "xero") {
        const values: Record<string, string> = {
          "*ContactName": t(name), "*InvoiceNumber": t(reading.invoice_number), "*InvoiceDate": issued, "*DueDate": due, Description: t(row.text),
          "*Quantity": n(row.quantity), "*UnitAmount": n(row.price), "*AccountCode": t(account), "*TaxType": t(taxName), TaxAmount: n(row.tax), Currency: reading.currency,
        };
        return XERO.map((column) => values[column] ?? "").join(",");
      }
      if (format === "quickbooks") {
        return [t(reading.invoice_number), t(name), issued, due, t(reading.po_number ? `PO ${reading.po_number}` : ""), t(account), t(row.text), n(row.amount), t(taxName), n(row.tax), reading.currency].join(",");
      }
      return [String(bill.id), t(name), t(reading.invoice_number), reading.invoice_date, reading.due_date, t(reading.po_number), reading.currency, t(account), t(row.text),
        n(row.quantity), n(row.price), n(row.amount), row.rate, n(row.tax), t(bill.approvedBy), bill.approvedAt, t(bill.file)].join(",");
    });
    const number = reading.invoice_number.trim().toLowerCase();
    let file = files.find((f) => (format === "csv" || !f.numbers.has(number)) && f.ids.length < MOST_BILLS[format] && f.rows.length + rows.length <= MOST_ROWS[format]);
    if (!file) files.push((file = { numbers: new Set(), rows: [], ids: [] }));
    file.numbers.add(number);
    file.rows.push(...rows);
    file.ids.push(bill.id);
  }
  const header = (format === "xero" ? XERO : format === "quickbooks" ? QUICKBOOKS : PLAIN).join(",");
  return { files: files.map((f) => `\uFEFF${[header, ...f.rows].join("\r\n")}\r\n`), warnings: [...warnings], bills: files.map((f) => f.ids) };
}
