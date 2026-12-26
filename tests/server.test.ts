import assert from "node:assert/strict";
import { request } from "node:http";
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
  for (const path of ["/", "/?key=wrong", "/app.js", "/theme.css", "/fonts/archivo-latin.woff2", "/api/bills", `/api/bills/${id}/file`]) assert.equal((await fetch(base + path, { redirect: "manual" })).status, 401, path);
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

test("the page brings its own look, fonts included, and loads nothing from elsewhere", async () => {
  const { base, headers } = await open();
  const page = await fetch(`${base}/`, { headers });
  assert.match(page.headers.get("content-security-policy")!, /default-src 'none';.*font-src 'self'/);
  for (const [path, type] of [["/theme.css", "text/css"], ["/style.css", "text/css"], ["/kit.js", "text/javascript"], ["/app.js", "text/javascript"], ["/fonts/archivo-latin.woff2", "font/woff2"], ["/fonts/archivo-latin-ext.woff2", "font/woff2"]] as const) {
    const file = await fetch(base + path, { headers });
    assert.equal(file.status, 200, path);
    assert.ok(file.headers.get("content-type")!.startsWith(type), path);
    if (type !== "font/woff2") assert.doesNotMatch(await file.text(), /https?:\/\/(?!www\.w3\.org)/, path);
  }
});
