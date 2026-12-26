import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { notSignedIn } from "./assistant.ts";
import type { Desk, NewFile } from "./desk.ts";
import { READING_RULES } from "./instructions.ts";
import { parseReading, ReadingProblem, ReadingSchema, type Reading } from "./reading.ts";
import type { Settings } from "./settings.ts";

export type Usage = { input: number; output: number };
export type ReadBill = (file: { path: string; type: string }) => Promise<{ reading: Reading; usage: Usage; model: string }>;

/** A problem with this one file. Anything else, such as a refused key, stops the whole run. */
export class ReadFailed extends Error {
  override name = "ReadFailed";
  /** The API turned the request down. If that happens to every file, the cause is the account or the settings. */
  readonly rejected: boolean;
  constructor(message: string, rejected = false) { super(message); this.rejected = rejected; }
}

const FALLBACK = "server-side-fallback-2026-07-01";

export function claudeReader(settings: Settings["reading"], client = new Anthropic()): ReadBill {
  // The page is sent as a file, never pasted into the instructions.
  const ask = async (path: string, type: string) => {
    const data = readFileSync(path).toString("base64");
    const page: Anthropic.Beta.BetaContentBlockParam = type === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
      : { type: "image", source: { type: "base64", media_type: type as "image/png" | "image/jpeg" | "image/webp" | "image/gif", data } };
    return client.beta.messages.stream({
      model: settings.model,
      max_tokens: 32000,
      betas: [FALLBACK],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: settings.effort, format: zodOutputFormat(ReadingSchema) },
      system: [{ type: "text", text: READING_RULES, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: [page, { type: "text", text: "Write down what is printed on this bill." }] }],
    }).finalMessage();
  };

  return async ({ path, type }) => {
    const usage: Usage = { input: 0, output: 0 };
    let last = "";
    // The SDK already retries network and rate-limit errors. This second go is for answers that can't be used.
    for (let attempt = 0; attempt < 2; attempt++) {
      let message: Anthropic.Beta.BetaMessage;
      try {
        message = await ask(path, type);
      } catch (error) {
        if (error instanceof Anthropic.BadRequestError) throw new ReadFailed(`Claude couldn't accept this file: ${error.message}`, true);
        // What is left is the SDK failing to parse a broken-off reply. Anything else isn't this file's fault.
        if (error instanceof Anthropic.APIError || !(error instanceof Anthropic.AnthropicError) || notSignedIn(error)) throw error;
        last = "The answer was cut short.";
        continue;
      }
      usage.input += message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
      usage.output += message.usage.output_tokens;
      if (message.stop_reason === "refusal") throw new ReadFailed("Claude declined to read this file. Enter it by hand.");
      if (message.stop_reason !== "end_turn") { last = message.stop_reason === "max_tokens" ? "The bill is too long to read in one go." : `The answer wasn't usable (${message.stop_reason}).`; continue; }
      const text = message.content.findLast((b) => b.type === "text");
      try {
        return { reading: parseReading(JSON.parse(text?.type === "text" ? text.text : "")), usage, model: message.model };
      } catch (error) {
        if (!(error instanceof ReadingProblem) && !(error instanceof SyntaxError) && (error as Error).name !== "ZodError") throw error;
        last = (error as Error).message;
      }
    }
    throw new ReadFailed(last);
  };
}

export type ReadResult = { file: string; bill?: number; error?: string };

/** Reads every waiting file, a few at a time. Bills are saved in file order, so checks don't depend on which finished first. */
export async function readAll(desk: Desk, read: ReadBill, options: { retry?: boolean; onResult?: (result: ReadResult) => void } = {}): Promise<{ results: ReadResult[]; usage: Usage }> {
  const { waiting } = await desk.scan();
  const files = options.retry ? waiting : desk.readable(waiting);
  const { at_once, read_pictures_twice } = desk.settings.reading;
  const usage: Usage = { input: 0, output: 0 };
  const results: ReadResult[] = [];
  const count = (u: Usage) => { usage.input += u.input; usage.output += u.output; };

  const readOne = async (file: NewFile) => {
    const twice = read_pictures_twice && desk.needsSecondReading(file.name);
    const [first, second] = await Promise.all([read(file), twice ? read(file) : null]);
    count(first.usage);
    if (second) count(second.usage);
    return { first, second };
  };

  for (let i = 0; i < files.length; i += at_once) {
    const group = files.slice(i, i + at_once);
    const outcomes = await Promise.allSettled(group.map(readOne));
    const rejected = outcomes.filter((o) => o.status === "rejected" && o.reason instanceof ReadFailed && o.reason.rejected);
    let fatal: unknown = !results.length && rejected.length === group.length ? (rejected[0] as PromiseRejectedResult).reason : undefined;
    if (fatal) throw fatal;
    outcomes.forEach((outcome, n) => {
      const file = group[n]!;
      let result: ReadResult;
      if (outcome.status === "fulfilled") {
        const { first, second } = outcome.value;
        result = { file: file.name, bill: desk.addReading(file.name, first.reading, first.model, second?.reading) };
      } else if (outcome.reason instanceof ReadFailed) {
        desk.failed(file.hash, outcome.reason.message);
        result = { file: file.name, error: outcome.reason.message };
      } else { fatal ??= outcome.reason; return; }
      results.push(result);
      options.onResult?.(result);
    });
    if (fatal) throw fatal;
  }
  return { results, usage };
}
