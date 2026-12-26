import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { request } from "node:http";
import { extname } from "node:path";
import { after, test } from "node:test";
import { startServer } from "../src/server.ts";
import { add, newDesk, reading } from "./helpers.ts";

const servers: { close(): void }[] = [];
after(() => servers.forEach((s) => s.close()));

async function open() {
  const desk = newDesk();
  const id = await add(desk);
  const { url, server } = await startServer(desk, { port: 0 });
  servers.push(server);
  const base = new URL(url).origin;
  const cookie = (await fetch(url, { redirect: "manual" })).headers.get("set-cookie")!;
  const headers = { cookie: cookie.split(";")[0]!, origin: base, "content-type": "application/json" };
  const post = (path: string, data: unknown, change: Record<string, string> = {}) => fetch(base + path, { method: "POST", headers: { ...headers, ...change }, body: JSON.stringify(data) });
  return { desk, id, base, cookie, headers, post };
}

test("nothing is shown without the key", async () => {
  const { base, cookie, id } = await open();
  for (const path of ["/", "/?key=wrong", "/app.js", "/theme.css", "/vendor/three.module.min.js", "/api/bills", `/api/bills/${id}/file`]) assert.equal((await fetch(base + path, { redirect: "manual" })).status, 401, path);
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
});

test("requests from other sites and other host names are refused", async () => {
  const { base, headers, post, id } = await open();
  assert.equal((await post(`/api/bills/${id}/draft`, {}, { origin: "https://evil.example" })).status, 403);
  const status = await new Promise((resolve) => { const u = new URL(base); request({ host: u.hostname, port: u.port, path: "/api/bills", headers: { ...headers, host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode); }).end(); });
  assert.equal(status, 403);
});

test("approve and export through the page", async () => {
  const { base, headers, post, id, desk } = await open();
  const bill = await (await fetch(`${base}/api/bills/${id}`, { headers })).json() as { review_hash: string };
  assert.equal((await post(`/api/bills/${id}/decide`, { decision: "approve", review_hash: "old", person: "Asha" })).status, 409);
  assert.equal((await post(`/api/bills/${id}/decide`, { decision: "sure", review_hash: bill.review_hash, person: "Asha" })).status, 409);
  assert.equal(desk.bill(id).status, "needs_review");
  assert.equal((await post("/api/approve-clean", { items: [{ id, review_hash: bill.review_hash }], person: "" })).status, 409);
  assert.equal((await post(`/api/bills/${id}/decide`, { decision: "approve", review_hash: bill.review_hash, person: "Asha" })).status, 200);
  const done = await (await post("/api/export", { format: "xero" })).json() as { bills: number[] };
  assert.deepEqual(done.bills, [id]);
  assert.equal((await post(`/api/bills/${id}/correct`, { reading: reading(), review_hash: bill.review_hash, person: "Asha" })).status, 409);
});

test("bad requests get a plain answer", async () => {
  const { base, headers, post, id } = await open();
  assert.equal((await fetch(`${base}/api/bills/999`, { headers })).status, 409);
  assert.equal((await fetch(`${base}/../../etc/passwd`, { headers })).status, 404);
  assert.equal((await post(`/api/bills/${id}/correct`, { reading: { total: 1 }, review_hash: "x", person: "Asha" })).status, 409);
  const ask = await (await post(`/api/bills/${id}/ask`, {})).json() as { error: string };
  assert.match(ask.error, /isn't set up/);
});

/** Every file the page asks for, starting at "/": links and pictures, styles, fonts and scripts. `late` holds the ones a script loads only when it needs them. */
async function crawl(get: (path: string) => Promise<Response>) {
  const seen = new Map<string, { type: string; text: string }>(), late = new Set<string>(), queue = ["/"];
  for (let path = queue.shift(); path; path = queue.shift()) {
    if (seen.has(path)) continue;
    const answer = await get(path), type = (answer.headers.get("content-type") ?? "").split(";")[0]!;
    assert.equal(answer.status, 200, path);
    const text = type.startsWith("text/") ? await answer.text() : "";
    seen.set(path, { type, text });
    if (path.startsWith("/vendor/three")) continue; // It is one large file that asks for nothing.
    const here = `http://page${path}`, found = (pattern: RegExp) => [...text.matchAll(pattern)].map((m) => new URL(m[1]!, here)).filter((u) => u.host === "page").map((u) => u.pathname);
    const lateHere = found(/import\("([^"]+)"\)/g);
    lateHere.forEach((p) => late.add(p));
    queue.push(...lateHere, ...(type === "text/html" ? found(/(?:href|src)="([^"#][^"]*)"/g) : type === "text/css" ? found(/url\("([^"]+)"\)/g) : found(/(?:from |import )["']([^"']+)["']/g)));
  }
  return { seen, late };
}

test("the page brings everything it asks for, each file with its own type, and nothing comes from elsewhere", async () => {
  const { base, headers } = await open();
  const { seen } = await crawl((path) => fetch(base + path, { headers }));
  assert.equal((await fetch(`${base}/`, { headers })).headers.get("content-security-policy"), "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; frame-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
  const types: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf" };
  for (const [path, { type, text }] of seen) {
    if (path !== "/") assert.equal(type, types[extname(path)], path);
    if (!path.startsWith("/vendor/")) assert.doesNotMatch(text, /https?:\/\/(?!www\.w3\.org)/, path);
    assert.equal((await fetch(base + path)).status, 401, path);
  }
  const folder = new URL("../src/page/", import.meta.url), files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => extname(name) in types).map((name) => `/${name.replaceAll("\\", "/")}`);
  assert.deepEqual(files.filter((name) => !seen.has(name)), [], "a file that nothing asks for");
});

test("the 3D library waits until a scene asks for it, so reviewing starts fast", async () => {
  const { base, headers } = await open();
  const { seen, late } = await crawl((path) => fetch(base + path, { headers }));
  assert.ok(late.size > 0);
  const three = [...seen].filter(([path, { text }]) => path.startsWith("/scene/") && /from "[^"]*vendor/.test(text)).map(([path]) => path);
  assert.ok(three.length > 0);
  for (const [path, { text }] of seen) if (!path.startsWith("/scene/") && !path.startsWith("/vendor/")) for (const name of three) assert.doesNotMatch(text, new RegExp(`from "[^"]*${name}"`), path);
});
