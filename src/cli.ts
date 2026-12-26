#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { investigate, loadKey, notSignedIn, signInHelp } from "./assistant.ts";
import { Desk, DeskError, isClean, type Bill } from "./desk.ts";
import { FORMATS, type Format } from "./export.ts";
import { READING_RULES } from "./instructions.ts";
import { dec, money } from "./money.ts";
import { claudeReader, readAll } from "./reader.ts";
import { ReadingSchema } from "./reading.ts";
import { startServer } from "./server.ts";

const HELP = `Checks supplier bills and waits for your yes.

  init                      Set up a folder for your bills and settings
  demo                      Try it with sample bills. No account needed
  read [--retry]            Read new bills with Claude (needs an Anthropic account)
  list                      Every bill and what was found
  show <bill>               One bill in full
  history <supplier>        Every bill from one supplier
  review [--port 4545]      Open the page where you approve or reject
  ask <bill>                Claude looks into a flagged bill and drafts an email
  export <${FORMATS.join("|")}>
                            Write approved bills to a file for your accounts

For Claude Code, which reads the bills itself:
  rules                     How to read a bill, and the form to fill in
  todo                      Files that still need reading
  save <file> <reading.json> [second.json]
                            Record what was read from a file
  email <bill> [draft.json] Save an email draft, or write a ready-made one

Options: --folder <path> (default: my-bills)   --json

There is no approve command. A person approves on the review page.`;

const print = (text: string) => process.stdout.write(`${text}\n`);
const root = fileURLToPath(new URL("..", import.meta.url));

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { folder: { type: "string" }, json: { type: "boolean", default: false }, retry: { type: "boolean", default: false }, port: { type: "string" }, help: { type: "boolean", short: "h", default: false } },
});
const [command = "help", ...args] = positionals;
const folder = resolve(values.folder ?? process.env.BILLS_FOLDER ?? "my-bills");
const say = (data: unknown, text: string) => print(values.json ? JSON.stringify(data, null, 2) : text);

const MARK = { stop: "STOP ", check: "CHECK", note: "note " } as const;
const total = (bill: Bill) => (bill.reading.total ? money(dec(bill.reading.total)!, bill.reading.currency) : "no total");

function line(bill: Bill): string {
  const state = bill.status === "needs_review" ? (isClean(bill) ? "looks fine" : bill.findings.map((f) => f.title).join("; ")) : bill.status;
  return `${String(bill.id).padStart(3)}  ${bill.reading.supplier.name.slice(0, 30).padEnd(30)}  ${bill.reading.invoice_number.slice(0, 16).padEnd(16)}  ${total(bill).padStart(16)}  ${state}`;
}

function overview(desk: Desk): string {
  const bills = desk.bills();
  const s = desk.summary(bills);
  return [...bills.map(line), "", `${s.bills} bills: ${s.needs_review} waiting for you (${s.clean} look fine), ${s.approved} approved, ${s.rejected} rejected, ${s.exported} exported.`,
    ...(s.possible_overcharges.length ? [`Possible overcharges and repeats: ${s.possible_overcharges.join(", ")}`] : [])].join("\n");
}

function number(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value)) throw new DeskError('Give the bill\'s number, as shown by "list".');
  return Number(value);
}
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as unknown;

async function openPage(desk: Desk, canAsk = true) {
  const { url } = await startServer(desk, { port: values.port ? Number(values.port) : 4545, canAsk });
  print(`Open this link to review your bills:\n\n  ${url}\n\nIt only works on this computer. Press Ctrl+C to stop.`);
}

async function main() {
  if (values.help || command === "help") return print(HELP);
  if (command === "rules") return print(`${READING_RULES}\n\nFill in this form as one JSON object, with every field present:\n\n${JSON.stringify(z.toJSONSchema(ReadingSchema), null, 1)}`);
  if (command === "init") {
    const home = Desk.init(folder);
    return print(`Ready.\n\n1. Put your bills in ${join(home, "bills")}\n2. Add your business name, suppliers and agreed prices to ${join(home, "settings.json")}\n3. Run "read", then "review".`);
  }
  if (command === "demo") {
    const home = values.folder ? folder : resolve("demo-bills");
    if (basename(home) !== "demo-bills" && existsSync(home)) throw new DeskError(`${home} already exists. Choose a new folder for the demo.`);
    if (existsSync(home) && !existsSync(join(home, "records.db"))) throw new DeskError(`${home} wasn't made by the demo, so it was left alone. Use --folder to pick another place.`);
    rmSync(home, { recursive: true, force: true });
    Desk.init(home);
    cpSync(join(root, "samples/settings.json"), join(home, "settings.json"));
    cpSync(join(root, "samples/bills"), join(home, "bills"), { recursive: true });
    const desk = new Desk(home, { now: () => new Date("2026-12-22T09:00:00Z") });
    await desk.scan();
    for (const name of readdirSync(join(root, "samples/bills")).sort()) {
      const at = (kind: string) => join(root, "samples/readings", `${name}.${kind}.json`);
      desk.addReading(name, readJson(at("first")), "Claude (recorded)", existsSync(at("second")) ? readJson(at("second")) : undefined);
    }
    print(`${overview(desk)}\n\nThese are made-up bills. Claude's readings of them were recorded earlier, so nothing is sent anywhere.\n`);
    return openPage(desk, false);
  }

  const desk = new Desk(folder);
  switch (command) {
    case "todo": {
      const found = await desk.scan();
      const files = found.waiting.map((f) => ({ file: f.name, path: f.path, read_twice: desk.settings.reading.read_pictures_twice && desk.needsSecondReading(f.name) }));
      return say({ status: files.length ? "waiting" : "nothing_to_read", files, copies: found.copies, refused: found.refused, next: files.length ? "Read each file, then run save. Read files marked read_twice two separate times." : "Run list." },
        [files.length ? "To read:" : "Nothing new to read.", ...files.map((f) => `  ${f.file}${f.read_twice ? "  (picture: read it twice)" : ""}`), ...found.copies.map((c) => `Skipped ${c.name}: the same file as ${c.same_as}.`), ...found.refused.map((r) => `Skipped ${r.name}: ${r.why}`)].join("\n"));
    }
    case "save": {
      const [file, first, second] = args;
      if (!file || !first) throw new DeskError("Use: save <file> <reading.json> [second.json]");
      await desk.scan();
      const bill = desk.bill(desk.addReading(file, readJson(first), "Claude Code", second ? readJson(second) : undefined));
      return say({ status: "saved", bill: bill.id, findings: bill.findings }, `${line(bill)}`);
    }
    case "read": {
      const { waiting, copies, refused } = await desk.scan();
      for (const c of copies) print(`Skipped ${c.name}: the same file as ${c.same_as}.`);
      for (const r of refused) print(`Skipped ${r.name}: ${r.why}`);
      const files = values.retry ? waiting : desk.readable(waiting);
      if (waiting.length > files.length) print(`${waiting.length - files.length} files failed three times and were left alone. Use --retry to try them again.`);
      if (!files.length) return print("Nothing new to read.");
      print(`Reading ${files.length} file${files.length === 1 ? "" : "s"} with Claude...`);
      const { results, usage } = await readAll(desk, claudeReader(desk.settings.reading), { retry: values.retry, onResult: (r) => print(r.error ? `     ${r.file}: ${r.error}` : line(desk.bill(r.bill!))) });
      const failed = results.filter((r) => r.error).length;
      print(`\n${results.length - failed} read${failed ? `, ${failed} failed` : ""}. Tokens used: ${usage.input.toLocaleString("en")} in, ${usage.output.toLocaleString("en")} out.\nRun "review" to approve or reject them.`);
      if (failed) process.exitCode = 1;
      return;
    }
    case "list": return say({ summary: desk.summary(), bills: desk.bills().map(({ id, file, status, reading, findings, at_risk }) => ({ id, file, status, supplier: reading.supplier.name, invoice_number: reading.invoice_number, total: reading.total, currency: reading.currency, possible_overcharge: at_risk, findings })) }, overview(desk));
    case "show": {
      const bill = desk.bill(number(args[0]));
      const facts = desk.facts(bill.id);
      return say({ ...bill, for_an_email: facts }, [line(bill), "", ...bill.findings.map((f) => `${MARK[f.level]}  ${f.title}\n       ${f.detail}`), ...(bill.reopened ? [bill.reopened] : []), "", JSON.stringify(bill.reading, null, 2)].join("\n"));
    }
    case "history": {
      const bills = desk.history(args.join(" "));
      return say(bills.map((b) => ({ id: b.id, status: b.status, reading: b.reading })), bills.map((b) => [line(b), ...b.reading.lines.map((l) => `       ${l.description}: ${l.unit_price || l.amount}${l.unit ? ` per ${l.unit}` : ""}`)].join("\n")).join("\n") || "No bills from that supplier.");
    }
    case "email": {
      const id = number(args[0]);
      const draft = args[1] ? desk.saveDraft(id, readJson(args[1]) as { subject: string; body: string }, "Claude Code") : desk.plainDraft(id);
      return say({ status: "saved", ...draft }, `To: ${draft.recipient || "(add the supplier's email to settings.json)"}\nSubject: ${draft.subject}\n\n${draft.body}\n\nSaved as a draft. Nothing was sent.`);
    }
    case "ask": {
      const { summary, draft } = await investigate(desk, number(args[0]));
      return say({ summary, draft }, `${summary}${draft ? `\n\n--- Draft email, not sent ---\nTo: ${draft.recipient || "(add the supplier's email to settings.json)"}\nSubject: ${draft.subject}\n\n${draft.body}` : ""}`);
    }
    case "export": {
      const format = args[0] as Format;
      if (!FORMATS.includes(format)) throw new DeskError(`Choose a format: ${FORMATS.join(", ")}.`);
      const done = desk.export(format);
      return say(done, done.files.length ? [`Exported ${done.bills.length} approved bill${done.bills.length === 1 ? "" : "s"}:`, ...done.files.map((f) => `  ${relative(process.cwd(), f)}`), ...done.warnings.map((w) => `Note: ${w}`)].join("\n") : "Nothing to export. Approve some bills first.");
    }
    case "review": return openPage(desk);
    default: throw new DeskError(`Unknown command "${command}". Run "help" to see them all.`);
  }
}

loadKey();
main().catch((error: unknown) => {
  let message = (error as Error).message;
  if (notSignedIn(error)) message = `${signInHelp(error)} Or open this folder in Claude Code and ask it to check your bills.`;
  else if (error instanceof Anthropic.APIError) message = `Claude's API said: ${message}`;
  else if ((error as Error).name === "ZodError") message = `This reading is missing fields or has the wrong shape:\n${message}`;
  else if (error instanceof SyntaxError) message = `That file isn't valid JSON: ${message}`;
  if (values.json) print(JSON.stringify({ status: "error", error: message })); else process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
