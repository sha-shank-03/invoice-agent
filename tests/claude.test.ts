// The real SDK against a stand-in for the API, so the requests and every kind of answer are covered without an account.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { investigate, notSignedIn } from "../src/assistant.ts";
import { claudeReader, readAll } from "../src/reader.ts";
import { add, codes, newDesk, picture, reading } from "./helpers.ts";

type Reply = { status?: number; stop_reason?: string; content?: unknown[]; error?: string };
type Sent = Record<string, any>;

function fake(answer: (body: Sent, call: number) => Reply): { client: Anthropic; sent: { body: Sent; beta: string }[] } {
  const sent: { body: Sent; beta: string }[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown; headers?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as Sent;
    sent.push({ body, beta: new Headers(init?.headers as HeadersInit).get("anthropic-beta") ?? "" });
    const reply = answer(body, sent.length);
    if (reply.status) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: reply.error ?? "no" } }), { status: reply.status, headers: { "content-type": "application/json" } });
    const message = { id: "msg_1", type: "message", role: "assistant", model: body.model, content: reply.content ?? [], stop_reason: reply.stop_reason ?? "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (!body.stream) return new Response(JSON.stringify(message), { headers: { "content-type": "application/json" } });
    const events: Sent[] = [{ type: "message_start", message: { ...message, content: [], stop_reason: null } }];
    (message.content as Sent[]).forEach((block, index) => events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }, { type: "content_block_stop", index }));
    events.push({ type: "message_delta", delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: "message_stop" });
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  };
  return { client: new Anthropic({ apiKey: "test", fetch: fetch as never, maxRetries: 0 }), sent };
}

const says = (value: unknown): Reply => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
function deskWith(...names: string[]) {
  const desk = newDesk();
  for (const name of names) writeFileSync(join(desk.billsFolder, name), picture(name));
  return desk;
}

test("a picture is read twice, sent as a picture, with fallbacks on", async () => {
  const desk = deskWith("a.png");
  const { client, sent } = fake(() => says(reading()));
  const { results, usage } = await readAll(desk, claudeReader(desk.settings.reading, client));
  assert.deepEqual(results, [{ file: "a.png", bill: 1 }]);
  assert.deepEqual(codes(desk, 1), []);
  assert.equal(sent.length, 2);
  assert.deepEqual(usage, { input: 20, output: 10 });
  const { body, beta } = sent[0]!;
  assert.equal(body.messages[0].content[0].source.media_type, "image/png");
  assert.equal(body.fallbacks, "default");
  assert.match(beta, /server-side-fallback/);
  assert.equal(body.output_config.format.type, "json_schema");
});

test("two readings that disagree are flagged", async () => {
  const desk = deskWith("a.png");
  const { client } = fake((_b, call) => says(reading(call === 1 ? {} : { due_date: "2027-01-31" })));
  await readAll(desk, claudeReader(desk.settings.reading, client));
  assert.deepEqual(desk.bill(1).findings.map((f) => [f.code, f.level]), [["unclear", "check"]]);
});

test("an answer that can't be used is asked for once more, then the file is reported", async () => {
  const desk = deskWith("a.png");
  const cut = fake((_b, call) => (call <= 2 ? { ...says('{"document_type":'), stop_reason: "max_tokens" } : says(reading())));
  assert.equal((await readAll(desk, claudeReader(desk.settings.reading, cut.client))).results[0]!.bill, 1);
  const other = deskWith("b.png");
  const refused = fake(() => ({ stop_reason: "refusal", content: [] }));
  assert.match((await readAll(other, claudeReader(other.settings.reading, refused.client))).results[0]!.error!, /declined/);
  assert.equal(other.bills().length, 0, "nothing is guessed in its place");
  const comma = fake(() => says({ ...reading(), total: "1,200.00" }));
  assert.match((await readAll(other, claudeReader(other.settings.reading, comma.client))).results[0]!.error!, /plain number/);
});

test("one bad file doesn't stop the others, but a bad account does", async () => {
  const desk = deskWith("a.png", "b.png", "c.png");
  const { client } = fake((_b, call) => (call <= 2 ? { status: 400, error: "too large" } : says(reading({ invoice_number: `N-${call >> 1}` }))));
  const { results } = await readAll(desk, claudeReader(desk.settings.reading, client));
  assert.deepEqual(results.map((r) => Boolean(r.bill)), [false, true, true]);
  for (const status of [400, 401]) {
    const other = deskWith("a.png", "b.png");
    await assert.rejects(readAll(other, claudeReader(other.settings.reading, fake(() => ({ status, error: "no credit" })).client)), /no credit/);
    assert.equal((await other.scan()).waiting[0]!.tries, 0, "the files aren't blamed");
  }
});

test("the assistant can look and write a draft, and has no way to approve, export or send", async () => {
  const desk = newDesk();
  const id = await add(desk, { total: "170.00" });
  const { client, sent } = fake((body, call) => {
    if (call === 1) return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "get_bill", input: { bill: id } }] };
    if (call === 2) return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t2", name: "save_email", input: { subject: "Invoice A-100", body: "You owe us 999.00." } }] };
    if (call === 3) {
      assert.match(JSON.stringify(body.messages.at(-1)), /999\.00/, "the refusal goes back to Claude");
      return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t3", name: "save_email", input: { subject: "Invoice A-100", body: "The total shows GBP 170.00 but should be GBP 120.00. Please send a corrected invoice." } }] };
    }
    return says("The total is GBP 50.00 too high.");
  });
  const { summary, draft } = await investigate(desk, id, client);
  assert.match(summary, /too high/);
  assert.equal(draft!.written_by, "Claude");
  assert.equal(desk.bill(id).status, "needs_review");
  assert.deepEqual(sent[0]!.body.tools.map((t: { name: string }) => t.name), ["get_bill", "supplier_history", "save_email"]);
  assert.equal(sent.length, 4);
});

test("a missing account is recognised", async () => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith("ANTHROPIC_")) delete process.env[k];
  process.env.HOME = "/nonexistent"; process.env.XDG_CONFIG_HOME = "/nonexistent";
  try {
    const desk = deskWith("a.png");
    const client = new Anthropic({ fetch: (async () => { throw new Error("must not be reached"); }) as never, maxRetries: 0 });
    await assert.rejects(readAll(desk, claudeReader(desk.settings.reading, client)), (e) => notSignedIn(e) || assert.fail(String(e)));
  } finally { process.env = saved; }
});
