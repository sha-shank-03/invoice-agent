// Prints the sample bills. Needs Playwright's Chromium: npx playwright install chromium. Only for changing the samples.
import { createRequire } from "node:module";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dec, minorDigits, plain } from "../src/money.ts";
import { SAMPLES, SETTINGS, type Sample } from "./samples.ts";

const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: { launch(): Promise<any> } };
const out = fileURLToPath(new URL("../samples", import.meta.url));

const WORDS = {
  en: { title: "Invoice", no: "Invoice no.", date: "Date", due: "Payment due", po: "Your order", to: "Bill to", item: "Description", qty: "Quantity", price: "Unit price", amount: "Amount", sub: "Subtotal", off: "Discount", total: "Total", bank: "Bank account", tax: "VAT no.", stain: "" },
  de: { title: "Rechnung", no: "Rechnungsnr.", date: "Datum", due: "Zahlbar bis", po: "Ihre Bestellung", to: "Rechnung an", item: "Bezeichnung", qty: "Menge", price: "Einzelpreis", amount: "Betrag", sub: "Zwischensumme", off: "Rabatt", total: "Gesamtbetrag", bank: "IBAN", tax: "USt-IdNr.", stain: "" },
  fr: { title: "Facture", no: "Facture n°", date: "Date", due: "Échéance", po: "Votre commande", to: "Facturé à", item: "Désignation", qty: "Quantité", price: "Prix unitaire", amount: "Montant", sub: "Total HT", off: "Remise", total: "Total TTC", bank: "IBAN", tax: "N° TVA", stain: "" },
  in: { title: "Tax Invoice", no: "Invoice No.", date: "Dated", due: "Due date", po: "Buyer's order", to: "Buyer", item: "Description of goods", qty: "Qty", price: "Rate", amount: "Amount", sub: "Taxable value", off: "Discount", total: "Grand total", bank: "A/c no.", tax: "GSTIN", stain: "" },
  ja: { title: "請求書 Invoice", no: "番号 No.", date: "日付 Date", due: "支払期限 Due", po: "注文番号 Order", to: "請求先 Bill to", item: "品名 Item", qty: "数量 Qty", price: "単価 Price", amount: "金額 Amount", sub: "小計 Subtotal", off: "割引 Discount", total: "合計 Total (税込)", bank: "口座 Account", tax: "登録番号", stain: "" },
};
const SIGN: Record<string, string> = { GBP: "£", EUR: "€", USD: "$", INR: "₹", JPY: "¥" };
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function html({ reading: r, look }: Sample): string {
  const w = WORDS[look.locale];
  const number = (text: string, currency = r.currency) => {
    if (!text) return "";
    const amount = dec(text)!;
    const [whole, part] = plain(amount, minorDigits(currency)).split(".") as [string, string?];
    if (look.locale === "de") return `${whole.replace(/\B(?=(\d{3})+$)/g, ".")}${part ? `,${part}` : ""}`;
    if (look.locale === "fr") return `${whole.replace(/\B(?=(\d{3})+$)/g, "\u202f")}${part ? `,${part}` : ""}`;
    if (look.locale === "in") return `${whole.length > 3 ? `${whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ",")},${whole.slice(-3)}` : whole}${part ? `.${part}` : ""}`;
    return `${whole.replace(/\B(?=(\d{3})+$)/g, ",")}${part ? `.${part}` : ""}`;
  };
  const cash = (text: string) => (look.locale === "de" || look.locale === "fr" ? `${number(text)} ${SIGN[r.currency]}` : `${SIGN[r.currency]}${number(text)}`);
  const date = (iso: string) => {
    const [y, m, d] = iso.split("-") as [string, string, string];
    const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]!;
    if (look.locale === "de") return `${d}.${m}.${y}`;
    if (look.locale === "fr") return `${d}/${m}/${y}`;
    if (look.locale === "ja") return `${y}年${Number(m)}月${Number(d)}日`;
    if (r.currency === "USD") return `${month} ${Number(d)}, ${y}`;
    return `${Number(d)} ${month} ${y}`;
  };
  const line = (label: string, value: string, strong = false) => `<tr${strong ? ' class="strong"' : ""}><td>${esc(label)}</td><td>${esc(value)}</td></tr>`;
  const stain = look.photo === "stained";
  const info = [[w.no, stain ? "CL/8941" : r.invoice_number], [w.date, r.invoice_date && date(r.invoice_date)], [w.due, r.due_date && date(r.due_date)], [w.po, r.po_number]].filter(([, v]) => v);
  const hasUnits = r.lines.some((l) => l.quantity);
  const totals = [r.subtotal && line(w.sub, cash(r.subtotal)), r.discount && line(`${w.off} ${r.discount}`, `−${cash(plain((dec(r.subtotal)! * dec(r.discount.replace("%", ""))!) / dec("100")!))}`),
    ...r.charges.map((c) => line(c.label, cash(c.amount))), ...r.taxes.map((t) => line(`${t.label} ${t.rate}%`, cash(t.amount))), line(look.title ? "Solde à payer" : w.total, cash(r.total), true)].filter(Boolean);
  return `<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0} body{font:13px/1.5 ${look.style === "ledger" ? "'DejaVu Serif',IPAPGothic,serif" : "'DejaVu Sans',IPAPGothic,sans-serif"};color:#1b1f24;background:#fff}
    .page{width:210mm;height:${look.photo ? "250mm" : "296mm"};padding:18mm;position:relative;background:#fff}
    .head{display:flex;justify-content:space-between;gap:20px;${look.style === "band" ? "background:#1f4d45;color:#fff;margin:-18mm -18mm 10mm;padding:14mm 18mm" : look.style === "ledger" ? "border-bottom:3px double #333;padding-bottom:6mm;margin-bottom:8mm" : "margin-bottom:12mm"}}
    h1{font-size:${look.style === "plain" ? 28 : 22}px;font-weight:600} .who b{font-size:17px;display:block}.who{max-width:95mm}
    .info{display:flex;justify-content:space-between;margin-bottom:9mm;gap:20px} .info td{padding:1px 0 1px 14px} .info td:last-child{font-weight:600;position:relative}
    table.items{width:100%;border-collapse:collapse;margin-bottom:7mm} .items th{text-align:right;font-weight:600;border-bottom:1.5px solid #333;padding:6px 4px} .items td{text-align:right;padding:8px 4px;border-bottom:1px solid #ccc}
    .items th:first-child,.items td:first-child{text-align:left} .totals{margin-left:auto;min-width:75mm;border-collapse:collapse} .totals td{padding:4px} .totals td:last-child{text-align:right} .strong td{font-weight:700;font-size:16px;border-top:1.5px solid #333}
    .foot{position:absolute;left:18mm;right:18mm;bottom:16mm;font-size:12px;color:#444} .ghost{color:#fff;font-size:7px;position:absolute;left:18mm;bottom:8mm}
    ${look.photo ? `html{background:#6d5a48} body{background:radial-gradient(circle at 30% 20%,#86705a,#544232);width:900px;height:1080px;overflow:hidden} .page{transform:translate(48px,38px) rotate(${stain ? -1.6 : 2.4}deg) perspective(1600px) rotateX(5deg);box-shadow:0 14px 40px #0008;background:linear-gradient(115deg,#fffdf6,#e9e4d8 62%,#cfc8ba)} .shade{position:fixed;inset:0;background:linear-gradient(70deg,#0000 55%,#0005);pointer-events:none}
    .grain{position:fixed;inset:0;opacity:.22;mix-blend-mode:multiply}` : ""}
    .stain{position:absolute;left:-4px;top:-9px;width:120px;height:32px;border-radius:48% 52% 55% 45%;background:radial-gradient(ellipse,#3a1f0c 0 62%,#5b341a 78%,#7a4a28cc 90%,#7a4a2800)}
  </style><div class="page">
  <div class="head"><div class="who"><b>${esc(r.supplier.name)}</b>${esc(look.address)}<br>${esc(r.supplier.email)}${r.supplier.tax_id ? `<br>${w.tax} ${esc(r.supplier.tax_id)}` : ""}</div><h1>${esc(look.title ?? w.title)}</h1></div>
  <div class="info"><div>${w.to}<br><b>${esc(r.billed_to)}</b><br>12 Orchard Row<br>Bristol, United Kingdom</div><table>${info.map(([k, v], i) => `<tr><td>${k}</td><td>${esc(v!)}${stain && i === 0 ? '<span class="stain"></span>' : ""}</td></tr>`).join("")}</table></div>
  <table class="items"><tr><th>${w.item}</th>${hasUnits ? `<th>${w.qty}</th><th>${w.price}</th>` : ""}<th>${w.amount}</th></tr>${r.lines.map((l) => `<tr><td>${esc(l.description)}${l.sku ? `<br><small>${esc(l.sku)}</small>` : ""}</td>${hasUnits ? `<td>${number(l.quantity, "JPY")}${l.unit ? ` ${esc(l.unit)}` : ""}</td><td>${number(l.unit_price)}</td>` : ""}<td>${number(l.amount)}</td></tr>`).join("")}</table>
  <table class="totals">${totals.join("")}</table>
  <div class="foot">${look.words ? `<p>${esc(look.words)}</p>` : ""}${r.supplier.bank_account ? `${w.bank}: ${esc(r.supplier.bank_account)}` : ""}<br><small>Sample bill. Made up for testing.</small></div>${look.hidden ? `<div class="ghost">${esc(look.hidden)}</div>` : ""}
  </div>${look.photo ? '<svg class="grain" width="900" height="1080"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3"/><feColorMatrix type="saturate" values="0"/></filter><rect width="900" height="1080" filter="url(#n)"/></svg><div class="shade"></div>' : ""}`;
}

for (const folder of ["bills", "truth"]) { rmSync(join(out, folder), { recursive: true, force: true }); mkdirSync(join(out, folder), { recursive: true }); }
const browser = await chromium.launch();
for (const sample of SAMPLES) {
  const page = await browser.newPage({ viewport: { width: 900, height: 1080 }, deviceScaleFactor: 1.4 });
  await page.setContent(html(sample));
  const path = join(out, "bills", sample.file);
  if (sample.look.photo) await page.screenshot({ path, type: "jpeg", quality: 62 });
  else await page.pdf({ path, format: "A4", printBackground: true });
  await page.close();
  writeFileSync(join(out, "truth", `${sample.file}.json`), `${JSON.stringify({ about: sample.about, expect: sample.expect, optional: sample.optional, reading: sample.reading }, null, 1)}\n`);
}
await browser.close();
writeFileSync(join(out, "settings.json"), `${JSON.stringify(SETTINGS, null, 2)}\n`);
console.log(`${SAMPLES.length} bills written to ${out}`);
