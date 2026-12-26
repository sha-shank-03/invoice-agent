// Every check is plain code. The same bill, history and settings always give the same findings.
import { abs, cent, dec, div, max, money, mul, percentOf, plain, round, sum, type Dec } from "./money.ts";
import type { Line, Reading } from "./reading.ts";
import type { Settings, SupplierSettings } from "./settings.ts";
import { codeKey, findSupplier, looksAlike, nameKey, supplierKey } from "./suppliers.ts";
import { notPrinted, ordersIn } from "./text.ts";

export type Level = "stop" | "check" | "note";
export type Finding = {
  code: string;
  /** stop: needs a written reason to approve. check: look before approving. note: for information. */
  level: Level;
  title: string;
  detail: string;
  /** Money that may be wrongly billed, in the bill's currency. */
  extra?: string;
  /** The same point put to the supplier. Fraud signs have none: those need a phone call, not a reply. */
  ask?: string;
  /** Another bill this one was compared with. */
  bill?: number;
  /** The bill can't be approved until this is corrected. */
  blocks?: boolean;
};

export type Known = {
  id: number;
  reading: Reading;
  status: "needs_review" | "approved" | "rejected" | "exported";
  /** How the reading was confirmed. */
  confirmed: "file text" | "second reading" | "person" | "no";
  disagreements: { field: string; why: string }[];
  text: string;
};

/** Bills that count as earlier, filed so that only the few that matter are compared. */
export class History {
  private readonly suppliers = new Map<string, Known[]>();
  private readonly numbers = new Map<string, Known[]>();
  private readonly orders = new Map<string, Known[]>();
  private readonly place = new Map<Known, number>();
  private readonly settings: Settings;
  constructor(settings: Settings) { this.settings = settings; }

  add(bill: Known) {
    const r = bill.reading;
    this.place.set(bill, this.place.size);
    file(this.suppliers, supplierKey(this.settings, r.supplier.name, r.supplier.tax_id), bill);
    if (r.invoice_number) file(this.numbers, codeKey(r.invoice_number), bill);
    if (r.po_number) file(this.orders, codeKey(r.po_number), bill);
  }
  latestFirst(bills: Known[]): Known[] { return [...new Set(bills)].sort((a, b) => this.place.get(b)! - this.place.get(a)!); }
  from(supplier: string): Known[] { return this.suppliers.get(supplier) ?? []; }
  numbered(number: string): Known[] { return (number && this.numbers.get(codeKey(number))) || []; }
  against(order: string): Known[] { return this.orders.get(codeKey(order)) ?? []; }
}
const file = (into: Map<string, Known[]>, key: string, bill: Known) => { const list = into.get(key); if (list) list.push(bill); else into.set(key, [bill]); };

const value = (text: string): Dec | null => (text ? dec(text) : null);
const zero = (text: string): Dec => value(text) ?? 0n;
const day = (text: string): number => Date.parse(`${text}T00:00:00Z`) / 86_400_000;

function takeOff(base: Dec, discount: string, currency: string): Dec {
  if (!discount) return 0n;
  if (discount.endsWith("%")) return round(percentOf(base, abs(zero(discount.slice(0, -1).trim()))), currency);
  return abs(zero(discount));
}

/** What one unit really cost, after any discount on that line. */
export function unitCost(line: Line): Dec | null {
  const quantity = value(line.quantity), price = value(line.unit_price), amount = value(line.amount);
  if (line.discount && quantity && amount !== null) return div(amount, quantity);
  if (price !== null) return price;
  return quantity && amount !== null ? div(amount, quantity) : null;
}

/** Invoice numbers that are easy to confuse or to disguise: INV-0O12, 0012 and INV 12 share a key. */
export function numberKey(number: string): string {
  return codeKey(number).replace(/^(INVOICE|INV|NO|NR)+(?=[\p{L}\p{N}])/u, "").replace(/O/g, "0").replace(/[IL]/g, "1").replace(/S/g, "5").replace(/^0+(?=.)/, "");
}

type Net = { net: Dec; findings: Finding[] };

function addUp(reading: Reading): Net {
  const findings: Finding[] = [];
  const cur = reading.currency;
  const show = (a: Dec) => money(a, cur);
  const small = cent(cur);
  const amounts = reading.lines.map((line) => value(line.amount));

  reading.lines.forEach((line, i) => {
    const quantity = value(line.quantity), price = value(line.unit_price), amount = amounts[i];
    if (quantity === null || price === null || amount == null) return;
    const before = round(mul(quantity, price), cur);
    const expected = before - takeOff(before, line.discount, cur);
    if (abs(expected - amount) > small) {
      const extra = amount - expected;
      findings.push({
        code: "line_maths", level: "check", title: "A line doesn't multiply out",
        detail: `${line.description}: ${plain(quantity)} × ${show(price)}${line.discount ? ` less ${line.discount}` : ""} is ${show(expected)}, but the bill says ${show(amount)}.`,
        ask: `${line.description}: ${plain(quantity)} × ${show(price)}${line.discount ? ` less ${line.discount}` : ""} is ${show(expected)}, but the invoice shows ${show(amount)}.`,
        ...(extra > 0n ? { extra: plain(extra) } : {}),
      });
    }
  });

  const lines = sum(amounts.filter((a) => a !== null && a !== undefined));
  const slack = small;
  const charges = sum(reading.charges.map((c) => zero(c.amount)));
  const discount = takeOff(lines, reading.discount, cur);
  const near = (a: Dec, b: Dec) => abs(a - b) <= slack;
  const subtotal = value(reading.subtotal);
  let net = lines - discount + charges;

  if (subtotal !== null && reading.lines.length) {
    // A subtotal can be printed before or after the discount and delivery. Work out which one this bill uses.
    if (near(subtotal, lines)) net = subtotal - discount + charges;
    else if (near(subtotal, lines - discount)) net = subtotal + charges;
    else if (near(subtotal, lines - discount + charges)) net = subtotal;
    else if (near(subtotal, lines + charges)) net = subtotal - discount;
    else {
      const tax = sum(reading.taxes.map((t) => zero(t.amount)));
      if (reading.prices_include_tax && near(subtotal, lines - tax)) net = lines - discount + charges;
      else {
        net = subtotal - discount + charges;
        const extra = subtotal - lines;
        findings.push({
          code: "lines_sum", level: "check", title: "The lines don't add up to the subtotal",
          detail: `The lines come to ${show(lines)}, but the subtotal says ${show(subtotal)}.`,
          ask: `The lines come to ${show(lines)}, but the subtotal shows ${show(subtotal)}.`,
          ...(extra > 0n ? { extra: plain(extra) } : {}),
        });
      }
    }
  } else if (subtotal !== null) net = subtotal - discount + charges;
  return { net, findings };
}

function checkTotals(reading: Reading): Finding[] {
  const { net, findings } = addUp(reading);
  const cur = reading.currency;
  const show = (a: Dec) => money(a, cur);
  const small = cent(cur);
  const charges = sum(reading.charges.map((c) => zero(c.amount)));
  const taxes = reading.taxes.map((t) => ({ ...t, paid: zero(t.amount), percent: value(t.rate), base: value(t.taxable) }));
  const tax = sum(taxes.map((t) => t.paid));
  const total = value(reading.total);
  const lineTotal = sum(reading.lines.map((l) => zero(l.amount)));

  if (total !== null && (reading.lines.length || reading.subtotal)) {
    const expected = reading.prices_include_tax ? net : net + tax;
    if (abs(expected - total) > small) {
      const extra = total - expected;
      const story = reading.prices_include_tax ? `The amounts come to ${show(expected)}` : `${show(net)} plus ${show(tax)} tax is ${show(expected)}`;
      findings.push({
        code: "total_maths", level: "check", title: "The total is wrong", detail: `${story}, but the bill asks for ${show(total)}.`,
        ask: `${story}, but the invoice asks for ${show(total)}.`,
        ...(extra > 0n ? { extra: plain(extra) } : {}),
      });
    }
  }

  for (const t of taxes) {
    if (t.percent === null || t.percent === 0n) continue;
    const slack = max(small * 2n, (small * BigInt(reading.lines.length)) / 2n);
    const atRate = reading.lines.filter((l) => value(l.tax_rate) === t.percent);
    const bases = t.base !== null ? [t.base] : [net, net - charges, ...(atRate.length ? [sum(atRate.map((l) => zero(l.amount)))] : [])];
    const expected = bases.map((base) => {
      if (t.base === null && reading.prices_include_tax) return round(mul(base, div(t.percent!, 100_00000000n + t.percent!)), cur);
      return round(percentOf(base, t.percent!), cur);
    });
    if (expected.some((e) => abs(e - t.paid) <= slack)) continue;
    if (t.base === null && taxes.length > 1 && !atRate.length && lineTotal) {
      findings.push({ code: "tax_unchecked", level: "note", title: "Tax couldn't be checked", detail: `The bill has several taxes and doesn't say which amount ${t.label} ${plain(t.percent)}% applies to.` });
      continue;
    }
    const extra = t.paid - expected[0]!;
    findings.push({
      code: "tax_maths", level: "check", title: "The tax doesn't match its rate",
      detail: `${t.label || "Tax"} at ${plain(t.percent)}% should be ${show(expected[0]!)}, but the bill says ${show(t.paid)}.`,
      ask: `${t.label || "Tax"} at ${plain(t.percent)}% should be ${show(expected[0]!)}, but the invoice shows ${show(t.paid)}.`,
      ...(extra > 0n ? { extra: plain(extra) } : {}),
    });
  }
  return findings;
}

function checkReadable(bill: Known, today: string): Finding[] {
  const { reading } = bill;
  const findings: Finding[] = [];
  if (reading.document_type !== "invoice" && reading.document_type !== "receipt") {
    const names = { credit_note: "a credit note", statement: "a statement", quote: "a quote", reminder: "a payment reminder", other: "not a bill" };
    findings.push({
      code: "not_an_invoice", level: "stop", blocks: true, title: `This is ${names[reading.document_type]}`,
      detail: reading.document_type === "credit_note" ? "Enter it in your accounts as a credit. It is money owed to you, so it isn't exported with bills." : "Only invoices and receipts can be approved and exported.",
    });
  }
  if (reading.invoices_in_file > 1) {
    findings.push({ code: "several_invoices", level: "stop", blocks: true, title: `This file holds ${reading.invoices_in_file} invoices`, detail: "Only the first one was read. Split the file so each invoice is its own file, then add them again." });
  }
  const needed: [string, string][] = [["supplier name", reading.supplier.name], ["invoice number", reading.invoice_number], ["invoice date", reading.invoice_date], ["currency", reading.currency], ["total", reading.total]];
  const missing = needed.filter(([, v]) => !v).map(([name]) => name);
  const why = reading.unclear.filter((u) => missing.includes(u.field.replace(/[_.]/g, " "))).map((u) => `${u.why.replace(/[.\s]+$/, "")}. `).join("");
  if (missing.length && !findings.some((f) => f.code === "not_an_invoice")) {
    findings.push({ code: "missing", level: "stop", blocks: true, title: `Missing: ${missing.join(", ")}`, detail: `${why || "It wasn't printed or couldn't be read. "}Look at the bill and fill it in. Nothing was guessed.`, ask: `We can't read or find the ${missing.join(", ")} on the copy we have.` });
  }
  const seen = new Set<string>();
  for (const { field, why } of [...reading.unclear, ...bill.disagreements]) {
    if (seen.has(`${field}|${why}`) || (missing.includes(field.replace(/[_.]/g, " ")) && reading.unclear.some((u) => u.field === field))) continue;
    seen.add(`${field}|${why}`);
    findings.push({ code: "unclear", level: "check", title: `Not sure about: ${field.replace(/[_.]/g, " ")}`, detail: `${why.replace(/[.\s]+$/, "")}.` });
  }
  if (bill.confirmed === "file text") {
    const absent = notPrinted(reading, bill.text);
    if (absent.length) findings.push({ code: "not_in_file", level: "check", title: "A value isn't in the file's own text", detail: `Compare with the bill: ${absent.map((f) => f.replace(/[_.]/g, " ")).join(", ")}.` });
  }
  if (bill.confirmed === "no") {
    findings.push({ code: "read_once", level: "check", title: "Read once, from a picture", detail: "There is no text in the file to check against, and it wasn't read a second time. Compare the figures with the picture." });
  }
  const orders = [...new Set([...reading.text_aimed_at_software, ...ordersIn(bill.text)])];
  if (orders.length) {
    findings.push({ code: "orders_in_bill", level: "stop", title: "The bill tells software what to do", detail: `It says: "${orders[0]}". This was ignored. The text may be hidden from view. A normal bill never does this, so phone the supplier.` });
  }
  if (reading.invoice_date) {
    const age = day(today) - day(reading.invoice_date);
    if (age < -1) findings.push({ code: "date", level: "check", title: "Dated in the future", detail: `The invoice date is ${reading.invoice_date}.` });
    if (age > 365) findings.push({ code: "date", level: "check", title: "More than a year old", detail: `The invoice date is ${reading.invoice_date}. Make sure it wasn't paid long ago.` });
    if (reading.due_date && reading.due_date >= reading.invoice_date && reading.due_date < today) findings.push({ code: "overdue", level: "note", title: "Past its due date", detail: `It was due on ${reading.due_date}.` });
    if (reading.due_date && reading.due_date < reading.invoice_date) findings.push({ code: "date", level: "check", title: "Due before it was issued", detail: `Issued ${reading.invoice_date}, due ${reading.due_date}.` });
  }
  return findings;
}

function checkRepeat(bill: Known, earlier: History, settings: Settings): Finding[] {
  const { reading } = bill;
  if (!reading.total) return [];
  const show = money(zero(reading.total), reading.currency);
  const key = supplierKey(settings, reading.supplier.name, reading.supplier.tax_id);
  const extra = plain(zero(reading.total));
  const sameMoney = (o: Reading) => o.currency === reading.currency && value(o.total) === value(reading.total);

  const candidates = earlier.latestFirst([...earlier.from(key), ...earlier.numbered(reading.invoice_number)]);
  for (const other of candidates) {
    const o = other.reading;
    if (!o.total || o.document_type !== reading.document_type) continue;
    const sameSupplier = supplierKey(settings, o.supplier.name, o.supplier.tax_id) === key;
    const both = reading.invoice_number && o.invoice_number;
    if (sameSupplier && both && codeKey(o.invoice_number) === codeKey(reading.invoice_number)) {
      // A supplier often sends a corrected bill under the same number after you turn one down.
      if (other.status === "rejected") {
        return sameMoney(o)
          ? [{ code: "rejected_before", level: "check", title: "You rejected this bill before", detail: `Bill ${other.id} had the same number and total. Check that the reason for rejecting it has been dealt with.`, bill: other.id }]
          : [{ code: "replaces_rejected", level: "note", title: "Replaces a bill you rejected", detail: `Bill ${other.id} had the same number, for ${money(zero(o.total), o.currency)}.`, bill: other.id }];
      }
      return sameMoney(o)
        ? [{ code: "duplicate", level: "stop", title: "You already have this bill", detail: `${reading.supplier.name} ${reading.invoice_number} for ${show} is also bill ${other.id}.`, ask: `We already have invoice ${reading.invoice_number} for ${show}.`, bill: other.id, extra }]
        : [{ code: "number_reused", level: "stop", title: "Same number, different amount", detail: `Bill ${other.id} has the same invoice number for ${money(zero(o.total), o.currency)}. This one is for ${show}.`, ask: `We already have an invoice numbered ${reading.invoice_number} for ${money(zero(o.total), o.currency)}. This one is for ${show}.`, bill: other.id }];
    }
    if (!sameMoney(o) || other.status === "rejected") continue;
    const gap = reading.invoice_date && o.invoice_date ? Math.abs(day(reading.invoice_date) - day(o.invoice_date)) : null;
    if (sameSupplier && both && numberKey(o.invoice_number) === numberKey(reading.invoice_number)) {
      return [{ code: "duplicate", level: "stop", title: "Probably a bill you already have", detail: `${reading.invoice_number} is almost the same number as ${o.invoice_number} on bill ${other.id}, and both are for ${show}.`, ask: `This looks like invoice ${o.invoice_number}, which we already have, also for ${show}.`, bill: other.id, extra }];
    }
    if (sameSupplier && gap !== null && gap <= settings.rules.near_duplicate_days) {
      return [{ code: "possible_duplicate", level: "check", title: "Might be a repeat", detail: `Bill ${other.id} (${o.invoice_number || "no number"}) is from the same supplier for the same ${show}, dated ${gap === 0 ? "the same day" : `${gap} day${gap === 1 ? "" : "s"} apart`}.`, ask: `We also have invoice ${o.invoice_number || "without a number"} dated ${o.invoice_date} for the same amount, ${show}.`, bill: other.id, extra }];
    }
    if (!sameSupplier && both && codeKey(o.invoice_number) === codeKey(reading.invoice_number)) {
      return [{ code: "possible_duplicate", level: "stop", title: "Same number and amount under another name", detail: `Bill ${other.id} from ${o.supplier.name} has the number ${o.invoice_number} and the same total, ${show}.`, bill: other.id, extra }];
    }
  }
  return [];
}

function sameAccount(a: string, b: string): boolean {
  const x = codeKey(a), y = codeKey(b);
  // Bills often hide most of the account number: ****4821
  if (/[*•xX]{2,}/.test(a) || /[*•xX]{2,}/.test(b)) return x.slice(-4) === y.slice(-4);
  return x === y || (Math.min(x.length, y.length) >= 8 && (x.endsWith(y) || y.endsWith(x)));
}

function checkSupplier(bill: Known, earlier: History, settings: Settings): Finding[] {
  const { reading } = bill;
  if (!reading.supplier.name) return [];
  const findings: Finding[] = [];
  const match = findSupplier(settings, reading.supplier.name, reading.supplier.tax_id);
  const { supplier } = match;
  const key = supplierKey(settings, reading.supplier.name, reading.supplier.tax_id);
  const past = earlier.from(key).filter((b) => b.status !== "rejected");

  if (!supplier) {
    const twin = "lookalike" in match ? match.lookalike : null;
    findings.push(twin
      ? { code: "lookalike_supplier", level: "stop", title: "Looks like a supplier you know, but isn't", detail: `The bill is from "${reading.supplier.name}". You buy from "${twin}". Check it is really them before paying.` }
      : { code: "new_supplier", level: "check", title: "New supplier", detail: `"${reading.supplier.name}" isn't in your settings. Confirm someone ordered from them.` });
  }
  if (supplier?.tax_id && reading.supplier.tax_id && codeKey(supplier.tax_id) !== codeKey(reading.supplier.tax_id)) {
    findings.push({ code: "tax_id_changed", level: "stop", title: "Different tax number", detail: `The bill shows ${reading.supplier.tax_id}. Your settings have ${supplier.tax_id}.` });
  }

  const account = reading.supplier.bank_account;
  if (account) {
    const before = [...past].reverse().find((b) => b.reading.supplier.bank_account);
    const known = supplier?.bank_account || before?.reading.supplier.bank_account;
    if (known && !sameAccount(known, account)) {
      findings.push({
        code: "bank_changed", level: "stop", title: "Bank account has changed",
        detail: `This bill asks for payment to ${account}. ${supplier?.bank_account ? "Your settings have" : `Bill ${before!.id} had`} ${known}. Phone the supplier on a number you already have. Don't use one from this bill.`,
        ...(supplier?.bank_account ? {} : { bill: before!.id }),
      });
    }
  }
  if (supplier?.currency && reading.currency && supplier.currency !== reading.currency) {
    findings.push({ code: "currency", level: "check", title: "Unusual currency", detail: `This supplier normally bills in ${supplier.currency}. This bill is in ${reading.currency}.`, ask: `You normally bill us in ${supplier.currency}, but this invoice is in ${reading.currency}.` });
  }
  if (supplier?.tax_rates.length) {
    const allowed = supplier.tax_rates.map((r) => dec(r));
    const rates = [...reading.taxes.filter((t) => zero(t.amount) !== 0n).map((t) => t.rate), ...reading.lines.map((l) => l.tax_rate)];
    const odd = [...new Set(rates.filter((r) => r && !allowed.includes(dec(r))).map((r) => plain(dec(r)!)))];
    if (odd.length) findings.push({ code: "tax_rate", level: "check", title: "Unusual tax rate", detail: `The bill charges ${odd.join("% and ")}%. This supplier normally charges ${supplier.tax_rates.join("% or ")}%.`, ask: `The invoice charges tax at ${odd.join("% and ")}%. You normally charge ${supplier.tax_rates.join("% or ")}%.` });
  }
  if (reading.billed_to) {
    const us = [settings.business.name, ...settings.business.also_known_as];
    if (!us.some((n) => nameKey(reading.billed_to).includes(nameKey(n)) || looksAlike(n, reading.billed_to))) {
      findings.push({ code: "wrong_business", level: "check", title: "Addressed to someone else", detail: `The bill is made out to "${reading.billed_to}", not ${settings.business.name}.`, ask: `The invoice is made out to "${reading.billed_to}", not ${settings.business.name}.` });
    }
  }

  const total = value(reading.total);
  const totals = past.filter((b) => b.reading.currency === reading.currency && b.reading.document_type === reading.document_type).map((b) => value(b.reading.total)).filter((t) => t !== null).sort((a, b) => (a < b ? -1 : 1));
  if (total !== null && totals.length >= 3) {
    const middle = totals.length % 2 ? totals[(totals.length - 1) / 2]! : (totals[totals.length / 2 - 1]! + totals[totals.length / 2]!) / 2n;
    if (total > mul(middle, dec(settings.rules.unusual_total_times)!)) {
      findings.push({ code: "unusual_total", level: "check", title: "Much larger than usual", detail: `This supplier's bills are usually around ${money(round(middle, reading.currency), reading.currency)}. This one is ${money(total, reading.currency)}.` });
    }
  }
  const limit = settings.approval_limits[reading.currency];
  if (total !== null && limit) {
    if (total > dec(limit)!) {
      findings.push({ code: "over_limit", level: "stop", title: "Above your approval limit", detail: `${money(total, reading.currency)} is more than your limit of ${money(dec(limit)!, reading.currency)}.` });
    } else if (reading.invoice_date) {
      const partner = [...past].reverse().find((b) => b.reading.currency === reading.currency && b.reading.invoice_date && Math.abs(day(b.reading.invoice_date) - day(reading.invoice_date)) <= 3
        && zero(b.reading.total) <= dec(limit)! && zero(b.reading.total) + total > dec(limit)! && codeKey(b.reading.invoice_number) !== codeKey(reading.invoice_number));
      if (partner) findings.push({ code: "split_bill", level: "check", title: "Might be one bill split in two", detail: `Together with bill ${partner.id} it comes to ${money(zero(partner.reading.total) + total, reading.currency)}, above your limit of ${money(dec(limit)!, reading.currency)}.`, bill: partner.id });
    }
  }
  if (supplier) findings.push(...checkPrices(reading, supplier, settings));
  findings.push(...checkRises(reading, supplier, past, settings), ...checkOrder(bill, supplier, earlier, settings));
  return findings;
}

const words = (text: string) => ` ${nameKeyLoose(text)} `;
const nameKeyLoose = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ");

/** The agreed price for a line: product code first, then the longest name found in the description. */
export function agreedFor(line: Line, supplier: SupplierSettings, date: string) {
  const live = supplier.agreed_prices.filter((p) => !date || ((!p.from || p.from <= date) && (!p.until || p.until >= date)));
  const sku = codeKey(line.sku);
  const bySku = sku ? live.find((p) => [p.item, ...p.also].some((n) => codeKey(n) === sku)) : undefined;
  if (bySku) return bySku;
  let best: { price: (typeof live)[number]; size: number } | null = null;
  for (const price of live) {
    for (const name of [price.item, ...price.also]) {
      const size = nameKeyLoose(name).length;
      if (size && words(line.description).includes(words(name)) && size > (best?.size ?? 0)) best = { price, size };
    }
  }
  return best?.price;
}

const UNITS: Record<string, string> = { ea: "each", pc: "each", pcs: "each", piece: "each", pieces: "each", stk: "each", stück: "each", stuck: "each", unit: "each", units: "each", kgs: "kg", kilo: "kg", kilos: "kg", kilogram: "kg", hr: "hour", hrs: "hour", hours: "hour", h: "hour", boxes: "box", l: "litre", ltr: "litre", liter: "litre", litres: "litre" };
const unitKey = (unit: string) => { const u = unit.toLowerCase().replace(/[.\s]/g, ""); return UNITS[u] ?? u; };

function checkPrices(reading: Reading, supplier: SupplierSettings, settings: Settings): Finding[] {
  const findings: Finding[] = [];
  const cur = reading.currency;
  for (const line of reading.lines) {
    const agreed = agreedFor(line, supplier, reading.invoice_date);
    if (!agreed) continue;
    const cost = unitCost(line), quantity = value(line.quantity);
    const cant = (why: string) => findings.push({ code: "price_unchecked", level: "check", title: "Agreed price couldn't be compared", detail: `${line.description}: ${why}` });
    if (supplier.currency && cur !== supplier.currency) { cant(`the agreed price is in ${supplier.currency}, this bill is in ${cur}.`); continue; }
    if (reading.prices_include_tax) { cant("the bill's prices include tax and the agreed price doesn't."); continue; }
    if (cost === null) { cant("the bill doesn't show a price for one unit."); continue; }
    if (agreed.unit && line.unit && unitKey(agreed.unit) !== unitKey(line.unit)) { cant(`it is billed per ${line.unit}, but you agreed a price per ${agreed.unit}.`); continue; }
    const price = dec(agreed.price)!;
    if (cost > price + percentOf(price, dec(settings.rules.price_tolerance_percent)!)) {
      const extra = quantity === null ? null : round(mul(cost - price, quantity), cur);
      findings.push({
        code: "above_agreed", level: "check", title: "Costs more than you agreed",
        detail: `${line.description}: billed ${money(cost, cur)}${agreed.unit ? ` per ${agreed.unit}` : ""}, agreed ${money(price, cur)}.${extra ? ` That is ${money(extra, cur)} too much on this bill.` : ""}`,
        ask: `${line.description}: billed at ${money(cost, cur)}${agreed.unit ? ` per ${agreed.unit}` : ""}, but we agreed ${money(price, cur)}.${extra ? ` That is ${money(extra, cur)} too much.` : ""}`,
        ...(extra ? { extra: plain(extra) } : {}),
      });
    }
  }
  return findings;
}

function checkRises(reading: Reading, supplier: SupplierSettings | null, past: Known[], settings: Settings): Finding[] {
  if (!reading.invoice_date) return [];
  const findings: Finding[] = [];
  const before = past.filter((b) => b.reading.currency === reading.currency && b.reading.invoice_date && b.reading.invoice_date < reading.invoice_date && b.reading.prices_include_tax === reading.prices_include_tax)
    .sort((a, b) => (a.reading.invoice_date < b.reading.invoice_date ? 1 : -1));
  for (const line of reading.lines) {
    if (supplier && agreedFor(line, supplier, reading.invoice_date)) continue; // the agreed price is the better test
    const cost = unitCost(line);
    if (cost === null) continue;
    const same = (o: Line) => (line.sku && o.sku ? codeKey(line.sku) === codeKey(o.sku) : nameKeyLoose(line.description) === nameKeyLoose(o.description)) && unitKey(line.unit) === unitKey(o.unit);
    for (const bill of before) {
      const old = bill.reading.lines.find(same);
      const was = old ? unitCost(old) : null;
      if (was === null || was <= 0n) continue;
      if (cost > was + percentOf(was, dec(settings.rules.price_rise_percent)!)) {
        const percent = round(div((cost - was) * 100n, was), "USD");
        findings.push({ code: "price_rise", level: "check", title: "Price went up", detail: `${line.description}: ${money(was, reading.currency)} on ${bill.reading.invoice_date}, now ${money(cost, reading.currency)} (up ${plain(percent)}%). Were you told?`, ask: `${line.description}: ${money(was, reading.currency)} on ${bill.reading.invoice_date}, now ${money(cost, reading.currency)}. We have no record of this change.`, bill: bill.id });
      }
      break; // only the most recent earlier price counts
    }
  }
  return findings;
}

function checkOrder(bill: Known, supplier: SupplierSettings | null, earlier: History, settings: Settings): Finding[] {
  const { reading } = bill;
  if (!reading.po_number) {
    return supplier?.needs_po ? [{ code: "po_missing", level: "check", title: "No purchase order number", detail: `Bills from ${supplier.name} should quote one.`, ask: "The invoice doesn't show our purchase order number." }] : [];
  }
  const order = settings.purchase_orders.find((p) => codeKey(p.number) === codeKey(reading.po_number));
  if (!order) return supplier?.needs_po || settings.purchase_orders.length ? [{ code: "po_unknown", level: "check", title: "Unknown purchase order", detail: `${reading.po_number} isn't in your settings.`, ask: `We don't recognise purchase order ${reading.po_number}.` }] : [];
  const key = supplierKey(settings, reading.supplier.name, reading.supplier.tax_id);
  if (nameKey(order.supplier) !== key) return [{ code: "po_unknown", level: "check", title: "Purchase order belongs to someone else", detail: `${order.number} was raised for ${order.supplier}.` }];
  if (order.currency !== reading.currency) return [{ code: "po_unknown", level: "check", title: "Purchase order is in another currency", detail: `${order.number} is in ${order.currency}, this bill is in ${reading.currency}.` }];
  const billed = sum(earlier.against(order.number).filter((b) => b.status !== "rejected" && b.reading.currency === order.currency
    && codeKey(b.reading.invoice_number) !== codeKey(reading.invoice_number)).map((b) => netOf(b.reading)));
  const now = netOf(reading), limit = dec(order.total)!;
  if (billed + now <= limit) return [];
  const over = billed + now - limit;
  return [{
    code: "over_order", level: "check", title: "More than you ordered",
    detail: `${order.number} was for ${money(limit, order.currency)} before tax. ${billed ? `Already billed ${money(billed, order.currency)}, and this adds` : "This bill is"} ${money(now, order.currency)}: ${money(over, order.currency)} over.`,
    ask: `Purchase order ${order.number} was for ${money(limit, order.currency)} before tax. ${billed ? `You have already billed ${money(billed, order.currency)}, and this invoice adds` : "This invoice is"} ${money(now, order.currency)}, which is ${money(over, order.currency)} over.`,
    extra: plain(over < now ? over : now),
  }];
}

/** Bill total without tax. */
export const netOf = (reading: Reading): Dec => zero(reading.total) - sum(reading.taxes.map((t) => zero(t.amount)));

const ORDER: Record<Level, number> = { stop: 0, check: 1, note: 2 };

/** `earlier` must hold only the bills this one should be compared with. */
export function checkBill(bill: Known, earlier: History, settings: Settings, today: string): Finding[] {
  const readable = checkReadable(bill, today);
  if (readable.some((f) => f.code === "not_an_invoice")) return readable.sort((a, b) => ORDER[a.level] - ORDER[b.level]);
  return [...readable, ...checkRepeat(bill, earlier, settings), ...checkSupplier(bill, earlier, settings), ...checkTotals(bill.reading)]
    .sort((a, b) => ORDER[a.level] - ORDER[b.level]);
}

/** The most this bill could be overcharging. A repeat is the whole bill, so nothing else is added to it. */
export function atRisk(findings: Finding[]): Dec {
  const repeat = findings.find((f) => f.extra && f.code.includes("duplicate"));
  if (repeat) return dec(repeat.extra!)!;
  // One mistake can show up in the lines, the subtotal, the tax and the total, so only the largest of those counts.
  const sums = ["line_maths", "lines_sum", "tax_maths", "total_maths"];
  const maths = findings.filter((f) => f.extra && sums.includes(f.code)).map((f) => dec(f.extra!)!);
  const prices = findings.filter((f) => f.extra && f.code === "above_agreed").map((f) => dec(f.extra!)!);
  const order = findings.filter((f) => f.extra && f.code === "over_order").map((f) => dec(f.extra!)!);
  const billing = maths.reduce(max, 0n) + sum(prices);
  return order.reduce(max, billing);
}
