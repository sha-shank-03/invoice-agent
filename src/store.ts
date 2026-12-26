import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export type BillRow = {
  id: number; file_hash: string; reading: string; second_reading: string | null; reading_hash: string;
  read_by: string; confirmed: string; disagreements: string; created_at: string;
};
export type FileRow = { hash: string; name: string; type: string; text: string; added_at: string; error: string | null; tries: number };
export type DecisionRow = {
  id: number; bill_id: number; decision: "approve" | "reject"; reading_hash: string; review_hash: string;
  findings: string; person: string; reason: string; decided_at: string;
};
export type ExportRow = { bill_id: number; decision_id: number; batch: string; format: string; exported_at: string };
export type DraftRow = { bill_id: number; recipient: string; subject: string; body: string; written_by: string; reading_hash: string; written_at: string };
export type LogRow = { id: number; at: string; bill_id: number | null; event: string; detail: string };

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS files (
  hash TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL, error TEXT, tries INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT, file_hash TEXT NOT NULL UNIQUE REFERENCES files(hash),
  reading TEXT NOT NULL, second_reading TEXT, reading_hash TEXT NOT NULL,
  read_by TEXT NOT NULL, confirmed TEXT NOT NULL, disagreements TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
);
-- Decisions are kept for ever. The newest one counts, and only while it matches the reading it was made on.
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, bill_id INTEGER NOT NULL REFERENCES bills(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')), reading_hash TEXT NOT NULL, review_hash TEXT NOT NULL,
  findings TEXT NOT NULL, person TEXT NOT NULL CHECK (length(trim(person)) > 0), reason TEXT NOT NULL, decided_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS decisions_keep BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions cannot be changed'); END;
CREATE TRIGGER IF NOT EXISTS decisions_stay BEFORE DELETE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions cannot be deleted'); END;
-- One row per bill, so a bill can never be exported twice.
CREATE TABLE IF NOT EXISTS exports (
  bill_id INTEGER PRIMARY KEY REFERENCES bills(id), decision_id INTEGER NOT NULL REFERENCES decisions(id),
  batch TEXT NOT NULL, format TEXT NOT NULL, exported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drafts (
  bill_id INTEGER PRIMARY KEY REFERENCES bills(id), recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  written_by TEXT NOT NULL, reading_hash TEXT NOT NULL, written_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, bill_id INTEGER, event TEXT NOT NULL, detail TEXT NOT NULL);
`;

export class Store {
  readonly db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
  }
  all<T>(sql: string, ...values: SQLInputValue[]): T[] { return this.db.prepare(sql).all(...values) as T[]; }
  one<T>(sql: string, ...values: SQLInputValue[]): T | undefined { return this.db.prepare(sql).get(...values) as T | undefined; }
  run(sql: string, ...values: SQLInputValue[]) { return this.db.prepare(sql).run(...values); }
  /** All or nothing. */
  together<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  log(at: string, billId: number | null, event: string, detail = "") {
    this.run("INSERT INTO log (at, bill_id, event, detail) VALUES (?, ?, ?, ?)", at, billId, event, detail);
  }
  close() { this.db.close(); }
}
