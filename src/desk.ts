// The one place that changes anything. The page, the command line and the assistant all go through it.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { atRisk, checkBill, History, type Finding, type Known } from "./checks.ts";
import { emailProblems, plainEmail, shouldCall, type Email } from "./email.ts";
import { buildExport, type Format } from "./export.ts";
import { dec, money, plain } from "./money.ts";
import { differences, parseReading, type Reading } from "./reading.ts";
import { loadSettings, STARTER, type Settings } from "./settings.ts";
import { Store, type BillRow, type DecisionRow, type DraftRow, type ExportRow, type FileRow, type LogRow } from "./store.ts";
import { findSupplier, supplierKey } from "./suppliers.ts";
import { hasText, ordersIn, pdfText } from "./text.ts";

export const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_TRIES = 3;

export type Status = "needs_review" | "approved" | "rejected" | "exported";
export type Bill = {
  id: number; file: string; type: string; status: Status; reading: Reading; findings: Finding[];
  /** Covers the figures and the findings. A decision is only accepted for the exact version a person saw. */
  review_hash: string;
  at_risk: string; read_by: string; confirmed: string;
  /** Set when an earlier approval no longer counts, with the reason. */
  reopened: string | null;
  decision: { decision: "approve" | "reject"; person: string; reason: string; at: string } | null;
  exported: { batch: string; format: string; at: string } | null;
};
export type NewFile = { hash: string; name: string; path: string; type: string; error: string | null; tries: number };
export class DeskError extends Error { override name = "DeskError"; }

const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

export class Desk {
  readonly folder: string;
  readonly store: Store;
  private readonly now: () => Date;
  private readonly fixedSettings: Settings | null;

  constructor(folder: string, options: { now?: () => Date; settings?: Settings; memory?: boolean } = {}) {
    this.folder = resolve(folder);
    this.now = options.now ?? (() => new Date());
    this.fixedSettings = options.settings ?? null;
    if (!options.memory && !existsSync(join(this.folder, "settings.json"))) throw new DeskError(`${this.folder} isn't set up yet. Run "init" first.`);
    this.store = new Store(options.memory ? ":memory:" : join(this.folder, "records.db"));
  }

  static init(folder: string): string {
    const home = resolve(folder);
    mkdirSync(join(home, "bills"), { recursive: true });
    const settings = join(home, "settings.json");
    if (!existsSync(settings)) writeFileSync(settings, `${JSON.stringify(STARTER, null, 2)}\n`);
    return home;
  }

  get settings(): Settings { return this.fixedSettings ?? loadSettings(join(this.folder, "settings.json")); }
  get billsFolder(): string { return join(this.folder, "bills"); }
  private stamp(): string { return this.now().toISOString(); }
  private today(): string { return this.stamp().slice(0, 10); }

  // ---------- files ----------

  /** Looks through the bills folder. Files already read are skipped by content, so a renamed copy isn't read again. */
  async scan(): Promise<{ waiting: NewFile[]; copies: { name: string; same_as: string }[]; refused: { name: string; why: string }[] }> {
    const waiting: NewFile[] = [], copies: { name: string; same_as: string }[] = [], refused: { name: string; why: string }[] = [];
    if (!existsSync(this.billsFolder)) mkdirSync(this.billsFolder, { recursive: true });
    const names = readdirSync(this.billsFolder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith("."))
      .map((e) => relative(this.billsFolder, join(e.parentPath, e.name))).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const seen = new Map<string, string>();
    for (const name of names) {
      const path = join(this.billsFolder, name);
      const type = TYPES[extname(name).toLowerCase()];
      if (!type) { refused.push({ name, why: "Only PDF, PNG, JPG, WEBP and GIF files can be read. Export or save it as one of those." }); continue; }
      const size = statSync(path).size;
      if (size === 0) { refused.push({ name, why: "The file is empty." }); continue; }
      if (size > MAX_BYTES) { refused.push({ name, why: "The file is over 20 MB. Save a smaller copy." }); continue; }
      const bytes = readFileSync(path);
      const id = hash(bytes);
      let row = this.store.one<FileRow>("SELECT * FROM files WHERE hash = ?", id);
      const twin = seen.get(id) ?? (row && row.name !== name && existsSync(join(this.billsFolder, row.name)) ? row.name : undefined);
      if (twin) { copies.push({ name, same_as: twin }); continue; }
      seen.set(id, name);
      if (!row) {
        let text = "";
        if (type === "application/pdf") {
          try { text = await pdfText(bytes); } catch { refused.push({ name, why: "This PDF can't be opened. It may be damaged or locked with a password." }); continue; }
        }
        this.store.run("INSERT INTO files (hash, name, type, text, added_at) VALUES (?, ?, ?, ?, ?)", id, name, type, text, this.stamp());
        this.store.log(this.stamp(), null, "file added", name);
        row = this.store.one<FileRow>("SELECT * FROM files WHERE hash = ?", id)!;
      } else if (row.name !== name) this.store.run("UPDATE files SET name = ? WHERE hash = ?", name, id);
      if (this.store.one("SELECT id FROM bills WHERE file_hash = ?", id)) continue;
      waiting.push({ hash: id, name, path, type, error: row.error, tries: row.tries });
    }
    return { waiting, copies, refused };
  }

  /** Files that failed too often are left alone until someone asks for them by name. */
  readable(files: NewFile[]): NewFile[] { return files.filter((f) => f.tries < MAX_TRIES); }

  failed(fileHash: string, why: string) {
    this.store.run("UPDATE files SET error = ?, tries = tries + 1 WHERE hash = ?", why, fileHash);
    this.store.log(this.stamp(), null, "reading failed", `${this.store.one<FileRow>("SELECT * FROM files WHERE hash = ?", fileHash)?.name}: ${why}`);
  }

  private findFile(name: string): FileRow {
    const row = this.store.one<FileRow>("SELECT * FROM files WHERE name = ? OR hash = ?", name, name)
      ?? this.store.one<FileRow>("SELECT * FROM files WHERE name = ?", relative(this.billsFolder, resolve(name)))
      ?? this.store.one<FileRow>("SELECT * FROM files WHERE name = ?", basename(name));
    if (!row) throw new DeskError(`"${name}" isn't in the bills folder.`);
    return row;
  }

  needsSecondReading(name: string): boolean { return !hasText(this.findFile(name).text); }

  // ---------- readings ----------

  addReading(fileName: string, input: unknown, readBy: string, second?: unknown): number {
    const file = this.findFile(fileName);
    const reading = parseReading(input);
    const other = second === undefined ? null : parseReading(second);
    if (this.store.one("SELECT id FROM bills WHERE file_hash = ?", file.hash)) throw new DeskError(`${file.name} has already been read. Correct it on the review page instead.`);
    const confirmed = hasText(file.text) ? "file text" : other ? "second reading" : "no";
    const text = JSON.stringify(reading);
    const result = this.store.run("INSERT INTO bills (file_hash, reading, second_reading, reading_hash, read_by, confirmed, disagreements, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      file.hash, text, other ? JSON.stringify(other) : null, hash(text), readBy, confirmed, JSON.stringify(other ? differences(reading, other) : []), this.stamp());
    this.store.run("UPDATE files SET error = NULL WHERE hash = ?", file.hash);
    const id = Number(result.lastInsertRowid);
    this.store.log(this.stamp(), id, "read", `${file.name} by ${readBy}`);
    return id;
  }

  /** A person fixed the figures while looking at the bill. Any earlier approval stops counting. */
  correct(id: number, input: unknown, reviewHash: string, person: string): Bill {
    if (!person.trim()) throw new DeskError("Enter your name first.");
    const reading = parseReading(input);
    return this.store.together(() => {
      const bill = this.bill(id);
      if (bill.status === "exported") throw new DeskError("This bill has been exported. Change it in your accounting software.");
      if (bill.review_hash !== reviewHash) throw new DeskError("This bill changed since you opened it. Look at the new version first.");
      const text = JSON.stringify({ ...reading, unclear: [], text_aimed_at_software: bill.reading.text_aimed_at_software });
      this.store.run("UPDATE bills SET reading = ?, reading_hash = ?, read_by = ?, confirmed = 'person', disagreements = '[]' WHERE id = ?", text, hash(text), person.trim(), id);
      this.store.log(this.stamp(), id, "corrected", `by ${person.trim()}: ${changed(bill.reading, reading).join(", ") || "confirmed as it was"}`);
      return this.bill(id);
    });
  }

  // ---------- looking ----------

  /**
   * Every bill with its checks. Each bill is compared with the ones that count as earlier: bills a person has already
   * approved, in the order they were approved, then the rest by invoice date. The order files were read in doesn't matter.
   */
  bills(): Bill[] {
    const settings = this.settings;
    const today = this.today();
    const decisions = new Map(this.store.all<DecisionRow>("SELECT * FROM decisions ORDER BY id").map((d) => [d.bill_id, d]));
    const exports = new Map(this.store.all<ExportRow>("SELECT * FROM exports").map((e) => [e.bill_id, e]));
    const rows = this.store.all<BillRow & FileRow>("SELECT * FROM bills JOIN files ON files.hash = bills.file_hash").map((row) => {
      const reading = JSON.parse(row.reading) as Reading;
      const decision = decisions.get(row.id) ?? null, sent = exports.get(row.id) ?? null;
      const current = decision && decision.reading_hash === row.reading_hash ? decision : null;
      return { row, reading, decision, sent, current, approved: sent?.decision_id ?? (current?.decision === "approve" ? current.id : Infinity) };
    });
    const by = <T>(x: T, y: T) => (x < y ? -1 : x > y ? 1 : 0);
    rows.sort((a, b) => by(a.approved, b.approved) || by(a.reading.invoice_date || "9999", b.reading.invoice_date || "9999") || a.row.id - b.row.id);
    const earlier = new History(settings);
    return rows.map(({ row, reading, decision, sent, current }): Bill => {
      const known: Known = { id: row.id, reading, status: "needs_review", confirmed: row.confirmed as Known["confirmed"], disagreements: JSON.parse(row.disagreements), text: row.text };
      const findings = checkBill(known, earlier, settings, today);
      let status: Status = "needs_review", reopened: string | null = null;
      if (sent) status = "exported";
      else if (current) {
        status = current.decision === "approve" ? "approved" : "rejected";
        if (status === "approved") {
          const accepted = new Set((JSON.parse(current.findings) as Finding[]).map((f) => `${f.code}|${f.detail}`));
          const fresh = findings.find((f) => f.level === "stop" && !accepted.has(`${f.code}|${f.detail}`));
          if (fresh) { status = "needs_review"; reopened = `Approved by ${current.person}, but a new problem came up since: ${fresh.title.toLowerCase()}.`; }
        }
      } else if (decision) reopened = "The figures were changed after the last decision.";
      known.status = status;
      earlier.add(known);
      return {
        id: row.id, file: row.name, type: row.type, status, reading, findings, reopened, read_by: row.read_by, confirmed: row.confirmed,
        review_hash: hash(JSON.stringify([row.reading_hash, findings])), at_risk: plain(atRisk(findings)),
        decision: decision ? { decision: decision.decision, person: decision.person, reason: decision.reason, at: decision.decided_at } : null,
        exported: sent ? { batch: sent.batch, format: sent.format, at: sent.exported_at } : null,
      };
    }).sort((a, b) => a.id - b.id);
  }

  bill(id: number): Bill {
    const bill = this.bills().find((b) => b.id === id);
    if (!bill) throw new DeskError(`There is no bill ${id}.`);
    return bill;
  }

  fileOf(id: number): { path: string; type: string; name: string } {
    const row = this.store.one<FileRow>("SELECT files.* FROM files JOIN bills ON bills.file_hash = files.hash WHERE bills.id = ?", id);
    if (!row) throw new DeskError(`There is no bill ${id}.`);
    const path = join(this.billsFolder, row.name);
    if (!existsSync(path) || hash(readFileSync(path)) !== row.hash) throw new DeskError(`${row.name} was moved or changed after it was read.`);
    return { path, type: row.type, name: row.name };
  }

  history(supplier: string): Bill[] {
    const settings = this.settings;
    const key = supplierKey(settings, supplier, "");
    const from = (b: Bill) => supplierKey(settings, b.reading.supplier.name, b.reading.supplier.tax_id);
    const bills = this.bills().sort((a, b) => (a.reading.invoice_date < b.reading.invoice_date ? -1 : a.reading.invoice_date > b.reading.invoice_date ? 1 : a.id - b.id));
    const exact = bills.filter((b) => from(b) === key);
    return exact.length || key.length < 3 ? exact : bills.filter((b) => from(b).includes(key));
  }

  log(id?: number): LogRow[] {
    return id === undefined ? this.store.all<LogRow>("SELECT * FROM log ORDER BY id DESC LIMIT 200") : this.store.all<LogRow>("SELECT * FROM log WHERE bill_id = ? ORDER BY id", id);
  }

  summary(bills = this.bills()) {
    const byCurrency = (some: Bill[], pick: (b: Bill) => string) => {
      const totals = new Map<string, bigint>();
      for (const b of some) { const v = dec(pick(b) || "0") ?? 0n; if (v && b.reading.currency) totals.set(b.reading.currency, (totals.get(b.reading.currency) ?? 0n) + v); }
      return [...totals].sort().map(([currency, amount]) => money(amount, currency));
    };
    const count = (status: Status) => bills.filter((b) => b.status === status).length;
    const waiting = bills.filter((b) => b.status === "needs_review");
    return {
      bills: bills.length, needs_review: waiting.length, clean: waiting.filter(isClean).length,
      approved: count("approved"), rejected: count("rejected"), exported: count("exported"),
      possible_overcharges: byCurrency(bills.filter((b) => b.status !== "rejected"), (b) => b.at_risk),
      waiting_overcharges: byCurrency(waiting, (b) => b.at_risk),
    };
  }

  // ---------- deciding ----------

  decide(id: number, choice: { decision: "approve" | "reject"; review_hash: string; person: string; reason?: string }): Bill {
    const person = choice.person.trim(), reason = (choice.reason ?? "").trim();
    if (!person) throw new DeskError("Enter your name first.");
    if (choice.decision !== "approve" && choice.decision !== "reject") throw new DeskError("Choose approve or reject.");
    return this.store.together(() => {
      const bill = this.bill(id);
      if (bill.status === "exported") throw new DeskError("This bill has already been exported.");
      if (bill.review_hash !== choice.review_hash) throw new DeskError("This bill changed since you opened it. Look at the new version first.");
      if (choice.decision === "approve") {
        const blocked = bill.findings.find((f) => f.blocks);
        if (blocked) throw new DeskError(`This can't be approved yet. ${blocked.title}.`);
        if (bill.findings.some((f) => f.level === "stop") && reason.length < 5) throw new DeskError("Write down why this is fine to pay.");
      } else if (reason.length < 3) throw new DeskError("Write down why you're rejecting it.");
      this.record(bill, choice.decision, person, reason);
      return this.bill(id);
    });
  }

  private record(bill: Bill, decision: "approve" | "reject", person: string, reason: string) {
    const row = this.store.one<BillRow>("SELECT * FROM bills WHERE id = ?", bill.id)!;
    this.store.run("INSERT INTO decisions (bill_id, decision, reading_hash, review_hash, findings, person, reason, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      bill.id, decision, row.reading_hash, bill.review_hash, JSON.stringify(bill.findings), person, reason, this.stamp());
    this.store.log(this.stamp(), bill.id, decision === "approve" ? "approved" : "rejected", `by ${person}${reason ? `: ${reason}` : ""}`);
  }

  /** Approves several bills at once, but only those without a single warning. */
  approveClean(items: { id: number; review_hash: string }[], person: string): { approved: number[]; skipped: number[] } {
    if (!person.trim()) throw new DeskError("Enter your name first.");
    return this.store.together(() => {
      const bills = new Map(this.bills().map((b) => [b.id, b]));
      const approved: number[] = [], skipped: number[] = [];
      for (const { id, review_hash } of items) {
        const bill = bills.get(id);
        if (!bill || approved.includes(id) || bill.status !== "needs_review" || !isClean(bill) || bill.review_hash !== review_hash) { skipped.push(id); continue; }
        this.record(bill, "approve", person.trim(), "");
        approved.push(id);
      }
      return { approved, skipped };
    });
  }

  // ---------- after a yes ----------

  /** Writes every approved bill that hasn't been exported. The files are complete before the records say so. */
  export(format: Format): { files: string[]; bills: number[]; warnings: string[] } {
    const settings = this.settings;
    const batch = `${this.stamp().replace(/[-:]/g, "").slice(0, 13)}-${randomUUID().slice(0, 4)}`;
    const folder = join(this.folder, "exports");
    return this.store.together(() => {
      const ready = this.bills().filter((b) => b.status === "approved");
      if (!ready.length) return { files: [], bills: [], warnings: [] };
      const built = buildExport(ready.map((b) => ({ id: b.id, reading: b.reading, approvedBy: b.decision!.person, approvedAt: b.decision!.at, file: b.file })), format, settings);
      for (const b of ready) {
        const decision = this.store.one<DecisionRow>("SELECT * FROM decisions WHERE bill_id = ? ORDER BY id DESC LIMIT 1", b.id)!;
        this.store.run("INSERT INTO exports (bill_id, decision_id, batch, format, exported_at) VALUES (?, ?, ?, ?, ?)", b.id, decision.id, batch, format, this.stamp());
        this.store.log(this.stamp(), b.id, "exported", `${format}, batch ${batch}`);
      }
      mkdirSync(folder, { recursive: true });
      const files = built.files.map((content, i) => {
        const path = join(folder, `${format}-${batch}${built.files.length > 1 ? `-${i + 1}` : ""}.csv`);
        writeFileSync(`${path}.part`, content);
        renameSync(`${path}.part`, path);
        return path;
      });
      return { files, bills: ready.map((b) => b.id), warnings: built.warnings };
    });
  }

  // ---------- writing to the supplier ----------

  /** Everything an email about this bill may mention. */
  facts(id: number) {
    const bill = this.bill(id);
    const { reading } = bill;
    const { supplier } = findSupplier(this.settings, reading.supplier.name, reading.supplier.tax_id);
    return {
      our_business: this.settings.business.name, supplier: supplier?.name ?? reading.supplier.name,
      invoice_number: reading.invoice_number, invoice_date: reading.invoice_date, po_number: reading.po_number,
      total: reading.total ? money(dec(reading.total)!, reading.currency) : "", lines: reading.lines,
      points_to_raise: bill.findings.filter((f) => f.ask).map((f) => f.ask!),
      possible_overcharge: bill.at_risk !== "0" ? money(dec(bill.at_risk)!, reading.currency) : "",
      call_instead: shouldCall(bill.findings),
    };
  }

  draft(id: number): (Email & { recipient: string; written_by: string }) | null {
    const row = this.store.one<DraftRow>("SELECT * FROM drafts WHERE bill_id = ?", id);
    const current = this.store.one<BillRow>("SELECT * FROM bills WHERE id = ?", id);
    return row && row.reading_hash === current?.reading_hash ? { recipient: row.recipient, subject: row.subject, body: row.body, written_by: row.written_by } : null;
  }

  saveDraft(id: number, email: Email, writtenBy: string) {
    const bill = this.bill(id);
    if (shouldCall(bill.findings)) throw new DeskError("This bill shows signs of fraud. Phone the supplier on a number you already have. Don't write back.");
    const problems = emailProblems(email, JSON.stringify(this.facts(id)));
    if (problems.length) throw new DeskError(problems.join(" "));
    const { supplier } = findSupplier(this.settings, bill.reading.supplier.name, bill.reading.supplier.tax_id);
    const row = this.store.one<BillRow>("SELECT * FROM bills WHERE id = ?", id)!;
    this.store.run("INSERT OR REPLACE INTO drafts (bill_id, recipient, subject, body, written_by, reading_hash, written_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id, supplier?.email ?? "", email.subject.trim(), email.body.trim(), writtenBy, row.reading_hash, this.stamp());
    this.store.log(this.stamp(), id, "email drafted", `by ${writtenBy}`);
    return this.draft(id)!;
  }

  plainDraft(id: number) {
    const bill = this.bill(id);
    if (shouldCall(bill.findings)) throw new DeskError("This bill shows signs of fraud. Phone the supplier on a number you already have. Don't write back.");
    const email = plainEmail(bill.reading, bill.findings, this.settings.business.name);
    if (!email) throw new DeskError("There is nothing on this bill to ask the supplier about.");
    return this.saveDraft(id, email, "template");
  }

  /** Orders found in a file's own text, which can be hidden from the eye. */
  hiddenOrders(name: string): string[] { return ordersIn(this.findFile(name).text); }

  close() { this.store.close(); }
}

export const isClean = (bill: Pick<Bill, "findings">) => bill.findings.every((f) => f.level === "note");

function changed(before: Reading, after: Reading): string[] {
  return (Object.keys(after) as (keyof Reading)[]).filter((k) => k !== "unclear" && k !== "text_aimed_at_software" && JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => k.replace(/_/g, " "));
}
