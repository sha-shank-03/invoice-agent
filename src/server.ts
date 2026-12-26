// The review page. It listens on this computer only and needs the key from the link that "review" prints.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ReadingProblem } from "./reading.ts";
import { DeskError, isClean, type Bill, type Desk } from "./desk.ts";
import { FORMATS, type Format } from "./export.ts";
import { investigate, notSignedIn, signInHelp } from "./assistant.ts";

const page = (name: string) => readFileSync(new URL(`./page/${name}`, import.meta.url));
const SCRIPTS = ["app", "kit", "home", "filter", "story", "clues", "scene/paper", "scene/stage", "scene/textures", "scene/desk", "scene/sealed", "vendor/three.module.min", "vendor/RoundedBoxGeometry", "vendor/RoomEnvironment"];
const STYLES = ["theme", "home", "style"], FONTS = ["CrimsonPro-Regular", "CrimsonPro-Italic", "CrimsonPro-Bold", "NothingYouCouldDo-Regular"];
const files = (names: string[], ending: string, type: string): [string, [string, string]][] => names.map((name) => [`/${name}${ending}`, [`${name}${ending}`, type]]);
/** Everything the page may ask for, by name, so no other file can be reached. */
const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  ...Object.fromEntries([...files(SCRIPTS, ".js", "text/javascript; charset=utf-8"), ...files(STYLES, ".css", "text/css; charset=utf-8"), ...files(FONTS.map((name) => `fonts/${name}`), ".ttf", "font/ttf")]),
};
const SAFE = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; frame-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store",
};
const MAX_BODY = 1024 * 1024;

const short = (bill: Bill) => ({
  id: bill.id, file: bill.file, status: bill.status, review_hash: bill.review_hash, clean: isClean(bill), supplier: bill.reading.supplier.name, number: bill.reading.invoice_number,
  date: bill.reading.invoice_date, currency: bill.reading.currency, total: bill.reading.total, at_risk: bill.at_risk, reopened: bill.reopened,
  stops: bill.findings.filter((f) => f.level === "stop").length, checks: bill.findings.filter((f) => f.level === "check").length, first: bill.findings[0]?.title ?? "",
});

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new DeskError("Send JSON.");
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MAX_BODY) throw new DeskError("That is too large.");
    parts.push(part as Buffer);
  }
  const value: unknown = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DeskError("Send a JSON object.");
  return value as Record<string, unknown>;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function startServer(desk: Desk, options: { port?: number; key?: string; canAsk?: boolean } = {}): Promise<{ url: string; server: Server }> {
  const key = options.key ?? randomBytes(24).toString("base64url");
  const allowed = (given: string) => { const a = Buffer.from(given), b = Buffer.from(key); return a.length === b.length && timingSafeEqual(a, b); };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const port = (server.address() as { port: number }).port;
    const send = (status: number, value: unknown) => { res.writeHead(status, { ...SAFE, "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(value)); };
    // Refuses requests that reach this computer through another site's name.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? "")) return send(403, { error: "Open the link that was printed in your terminal." });
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const path = url.pathname;
    const given = url.searchParams.get("key");
    if (path === "/" && given && allowed(given)) {
      res.writeHead(303, { ...SAFE, location: "/", "set-cookie": `desk_${port}=${key}; HttpOnly; SameSite=Strict; Path=/` });
      return res.end();
    }
    const cookie = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`desk_${port}=`))?.slice(`desk_${port}=`.length) ?? "";
    if (!allowed(cookie)) return send(401, { error: "Open the link that was printed in your terminal." });
    if (req.method === "POST" && req.headers.origin !== `http://${req.headers.host}`) return send(403, { error: "This request came from another site." });

    const asset = req.method === "GET" ? STATIC[path] : undefined;
    if (asset) { res.writeHead(200, { ...SAFE, "content-type": asset[1] }); return res.end(page(asset[0])); }

    if (req.method === "GET" && path === "/api/bills") {
      const bills = desk.bills();
      return send(200, { business: desk.settings.business.name, summary: desk.summary(bills), bills: bills.map(short), formats: FORMATS });
    }
    const match = /^\/api\/bills\/(\d+)(?:\/(\w+))?$/.exec(path);
    if (match) {
      const id = Number(match[1]), action = match[2];
      if (req.method === "GET" && !action) return send(200, { ...desk.bill(id), draft: desk.draft(id), log: desk.log(id), facts: desk.facts(id), can_ask: options.canAsk ?? false });
      if (req.method === "GET" && action === "file") {
        const file = desk.fileOf(id);
        res.writeHead(200, { ...SAFE, "content-security-policy": "default-src 'none'; frame-ancestors 'self'; style-src 'unsafe-inline'; img-src 'self'", "content-type": file.type, "content-disposition": "inline" });
        return res.end(readFileSync(file.path));
      }
      if (req.method === "POST") {
        const data = await body(req);
        if (action === "decide") return send(200, desk.decide(id, { decision: text(data.decision) as "approve", review_hash: text(data.review_hash), person: text(data.person), reason: text(data.reason) }));
        if (action === "correct") return send(200, desk.correct(id, data.reading, text(data.review_hash), text(data.person)));
        if (action === "draft") return send(200, desk.plainDraft(id));
        if (action === "ask") {
          if (!options.canAsk) throw new DeskError("Claude isn't set up on this computer. Use the ready-made draft.");
          return send(200, await investigate(desk, id));
        }
      }
    }
    if (req.method === "POST" && path === "/api/approve-clean") {
      const data = await body(req);
      const items = Array.isArray(data.items) ? data.items.filter((i): i is { id: number; review_hash: string } => typeof i?.id === "number" && typeof i?.review_hash === "string") : [];
      return send(200, desk.approveClean(items, text(data.person)));
    }
    if (req.method === "POST" && path === "/api/export") {
      const format = text((await body(req)).format) as Format;
      if (!FORMATS.includes(format)) throw new DeskError("Choose a format.");
      return send(200, desk.export(format));
    }
    return send(404, { error: "Not found." });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const expected = notSignedIn(error) || error instanceof DeskError || error instanceof ReadingProblem || error instanceof SyntaxError || (error as Error).name === "ZodError";
      if (!expected) console.error(error);
      const message = notSignedIn(error) ? signInHelp(error) : (error as Error).name === "ZodError" ? "Some fields are missing." : error instanceof SyntaxError ? "That wasn't valid JSON." : expected ? (error as Error).message : "Something went wrong. The details are in the terminal.";
      if (!res.headersSent) res.writeHead(expected ? 409 : 500, { ...SAFE, "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: message }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 4545, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}/?key=${key}`, server }));
  });
}
