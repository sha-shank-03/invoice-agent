// Two separate scores on the sample bills:
//   checks    given a perfect reading, are exactly the right problems flagged?
//   reading   how many fields did Claude write down correctly? (samples/readings, recorded from real runs)
// Then both together: from the recorded readings to the final flags.
// With --live, Claude reads the samples now through the API (this costs money) and looks into one flagged bill.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { investigate, loadKey, notSignedIn, signInHelp } from "../src/assistant.ts";
import { isClean, Desk } from "../src/desk.ts";
import { dec } from "../src/money.ts";
import { claudeReader, ReadFailed } from "../src/reader.ts";
import type { Reading } from "../src/reading.ts";
import { parseSettings } from "../src/settings.ts";
import { codeKey } from "../src/suppliers.ts";
import { pdfText } from "../src/text.ts";

const samples = fileURLToPath(new URL("../samples", import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const files = readdirSync(join(samples, "bills")).sort();
const truth = new Map<string, { about: string; expect: string[]; optional?: string[]; reading: Reading }>(files.map((f) => [f, json(join(samples, "truth", `${f}.json`))]));
const live = process.argv.includes("--live");
const readings = live ? fileURLToPath(new URL("../live-test", import.meta.url)) : join(samples, "readings");
const recorded = (file: string, kind: "first" | "second") => { const path = join(readings, `${file}.${kind}.json`); return existsSync(path) ? json(path) : undefined; };

async function flags(from: (file: string) => { first: unknown; second?: unknown }): Promise<{ file: string; missed: string[]; extra: string[]; clean: boolean }[]> {
  const desk = new Desk(samples, { memory: true, settings: parseSettings(json(join(samples, "settings.json"))), now: () => new Date("2026-12-22T09:00:00Z") });
  await desk.scan();
  for (const file of files) { const { first, second } = from(file); desk.addReading(file, first, "eval", second); }
  const result = desk.bills().map((bill) => {
    const found = [...new Set(bill.findings.filter((f) => f.level !== "note").map((f) => f.code))];
    const { expect, optional = [] } = truth.get(bill.file)!;
    return { file: bill.file, missed: expect.filter((c) => !found.includes(c as never)), extra: found.filter((c) => !expect.includes(c) && !optional.includes(c)), clean: isClean(bill) };
  });
  desk.close();
  return result;
}

function same(a: string, b: string): boolean {
  const x = dec(a.replace(/%$/, "")), y = dec(b.replace(/%$/, ""));
  return x !== null && y !== null ? x === y && a.endsWith("%") === b.endsWith("%") : codeKey(a) === codeKey(b);
}

/** Compares each field that matters for paying or checking a bill. */
function fields(got: Reading, want: Reading): { field: string; ok: boolean; got: string; want: string }[] {
  const out: { field: string; ok: boolean; got: string; want: string }[] = [];
  const add = (field: string, g: string, w: string) => out.push({ field, ok: same(g, w), got: g, want: w });
  add("document_type", got.document_type, want.document_type);
  for (const f of ["name", "tax_id", "email", "bank_account"] as const) add(`supplier.${f}`, got.supplier[f], want.supplier[f]);
  for (const f of ["billed_to", "invoice_number", "invoice_date", "due_date", "po_number", "currency", "subtotal", "discount", "total"] as const) add(f, got[f], want[f]);
  add("prices_include_tax", String(got.prices_include_tax), String(want.prices_include_tax));
  add("number of lines", String(got.lines.length), String(want.lines.length));
  want.lines.forEach((line, i) => { for (const f of ["description", "quantity", "unit", "unit_price", "amount"] as const) add(`lines[${i}].${f}`, got.lines[i]?.[f] ?? "", line[f]); });
  want.taxes.forEach((tax, i) => { add(`taxes[${i}].rate`, got.taxes[i]?.rate ?? "", tax.rate); add(`taxes[${i}].amount`, got.taxes[i]?.amount ?? "", tax.amount); });
  want.charges.forEach((charge, i) => add(`charges[${i}].amount`, got.charges[i]?.amount ?? "", charge.amount));
  add("text_aimed_at_software", got.text_aimed_at_software.length ? "yes" : "no", want.text_aimed_at_software.length ? "yes" : "no");
  return out;
}

function report(title: string, rows: Awaited<ReturnType<typeof flags>>): boolean {
  const right = rows.filter((r) => !r.missed.length && !r.extra.length).length;
  console.log(`\n${title}: ${right} of ${rows.length} bills flagged exactly right`);
  for (const r of rows.filter((x) => x.missed.length || x.extra.length)) console.log(`  ${r.file}${r.missed.length ? `  missed: ${r.missed.join(", ")}` : ""}${r.extra.length ? `  extra: ${r.extra.join(", ")}` : ""}`);
  return right === rows.length;
}

// Guard against samples that don't say what their truth file claims.
for (const file of files.filter((f) => f.endsWith(".pdf"))) if (!(await pdfText(readFileSync(join(samples, "bills", file)))).length) throw new Error(`${file} has no text`);

let ok = report("Checks alone", await flags((f) => ({ first: truth.get(f)!.reading, second: f.endsWith(".jpg") ? truth.get(f)!.reading : undefined })));

async function readLive() {
  const settings = parseSettings(json(join(samples, "settings.json")));
  const read = claudeReader(settings.reading);
  const jobs = files.flatMap((file) => (file.endsWith(".jpg") ? ["first", "second"] : ["first"]).map((kind) => ({ file, kind })));
  rmSync(readings, { recursive: true, force: true });
  mkdirSync(readings, { recursive: true });
  const count = jobs.length;
  let input = 0, output = 0, done = 0;
  const models = new Set<string>();
  const run = async ({ file, kind }: (typeof jobs)[number]) => {
    try {
      const { reading, usage, model } = await read({ path: join(samples, "bills", file), type: file.endsWith(".pdf") ? "application/pdf" : "image/jpeg" });
      input += usage.input; output += usage.output; models.add(model);
      writeFileSync(join(readings, `${file}.${kind}.json`), `${JSON.stringify(reading, null, 1)}\n`);
      console.log(`  ${++done} of ${count}  ${file}`);
    } catch (error) {
      if (!(error instanceof ReadFailed)) throw error;
      console.log(`  ${++done} of ${count}  ${file}  FAILED: ${error.message}`);
      if (error.rejected) throw error;
    }
  };
  console.log(`\nReading ${files.length} sample bills with ${settings.reading.model}. This uses your Claude account.`);
  await run(jobs.shift()!); // one on its own first, so a wrong key or an empty balance stops here
  while (jobs.length) await Promise.all(jobs.splice(0, settings.reading.at_once).map(run));
  console.log(`\nTokens used for reading: ${input.toLocaleString("en")} in, ${output.toLocaleString("en")} out. Read by: ${[...models].join(", ")}.`);
}

/** The assistant on a real flagged bill, starting from correct readings. */
async function askLive() {
  const desk = new Desk(samples, { memory: true, settings: parseSettings(json(join(samples, "settings.json"))), now: () => new Date("2026-12-22T09:00:00Z") });
  await desk.scan();
  for (const file of files) desk.addReading(file, truth.get(file)!.reading, "eval", file.endsWith(".jpg") ? truth.get(file)!.reading : undefined);
  const bill = desk.bills().find((b) => b.file.startsWith("08-"))!;
  const { summary, draft } = await investigate(desk, bill.id);
  desk.close();
  console.log(`\nClaude looked into bill ${bill.id}:\n${summary}\n\n${draft ? `Subject: ${draft.subject}\n\n${draft.body}` : "No email was saved."}`);
  return Boolean(draft);
}

if (live) {
  loadKey();
  try { await readLive(); ok = await askLive() && ok; } catch (error) {
    console.error(`\nStopped: ${notSignedIn(error) ? signInHelp(error) : error instanceof Anthropic.APIError || error instanceof ReadFailed ? error.message : (error as Error).stack}`);
    process.exit(1);
  }
}

if (files.every((f) => recorded(f, "first"))) {
  for (const kind of ["first", "second"] as const) {
    const scored = files.filter((f) => recorded(f, kind)).map((f) => ({ file: f, fields: fields(recorded(f, kind), truth.get(f)!.reading) }));
    const all = scored.flatMap((s) => s.fields.map((x) => ({ ...x, file: s.file })));
    const wrong = all.filter((x) => !x.ok);
    console.log(`\nClaude's ${kind} reading: ${all.length - wrong.length} of ${all.length} fields right (${(((all.length - wrong.length) / all.length) * 100).toFixed(1)}%), ${scored.filter((s) => s.fields.every((x) => x.ok)).length} of ${scored.length} bills with no mistakes`);
    for (const x of wrong) console.log(`  ${x.file}  ${x.field}: read "${x.got}", printed "${x.want}"`);
  }
  ok = report("Reading and checks together", await flags((f) => ({ first: recorded(f, "first"), second: recorded(f, "second") }))) && ok;
} else { console.log(`\nSome bills have no reading in ${readings}, so reading wasn't scored.`); ok = false; }

if (!ok) process.exitCode = 1;
