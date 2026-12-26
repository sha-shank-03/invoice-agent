// One file per business: who they buy from, what they agreed to pay, and when a person must look twice.
import { readFileSync } from "node:fs";
import { z } from "zod";

const amount = z.string().regex(/^\d{1,15}(\.\d{1,8})?$/, 'write amounts in quotes as plain numbers, such as "1234.50"');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "write dates as YYYY-MM-DD");
const code = z.string().regex(/^[A-Z]{3}$/, "use a three-letter currency code such as USD");

const AgreedPrice = z.strictObject({
  item: z.string().min(1),
  /** Other words the supplier uses for the same item, or its product code. */
  also: z.array(z.string().min(1)).default([]),
  price: amount,
  unit: z.string().default(""),
  from: day.optional(),
  until: day.optional(),
});

const Supplier = z.strictObject({
  name: z.string().min(1),
  also_known_as: z.array(z.string().min(1)).default([]),
  tax_id: z.string().default(""),
  bank_account: z.string().default(""),
  /** Emails are only ever addressed to this, never to an address printed on a bill. */
  email: z.string().default(""),
  currency: code.optional(),
  tax_rates: z.array(amount).default([]),
  account: z.string().default(""),
  needs_po: z.boolean().default(false),
  agreed_prices: z.array(AgreedPrice).default([]),
});

export const SettingsSchema = z.strictObject({
  business: z.strictObject({ name: z.string().min(1), also_known_as: z.array(z.string().min(1)).default([]) }),
  /** Bills above this need a written reason to approve. One amount per currency. */
  approval_limits: z.record(code, amount).default({}),
  suppliers: z.array(Supplier).default([]),
  purchase_orders: z.array(z.strictObject({ number: z.string().min(1), supplier: z.string().min(1), total: amount, currency: code })).default([]),
  rules: z.strictObject({
    price_tolerance_percent: amount.default("0.5"),
    price_rise_percent: amount.default("2"),
    unusual_total_times: amount.default("2"),
    near_duplicate_days: z.number().int().min(0).max(60).default(7),
  }).prefault({}),
  reading: z.strictObject({
    model: z.string().default("claude-opus-5-6"),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
    /** Pictures have no text to check against, so they are read a second time and compared. */
    read_pictures_twice: z.boolean().default(true),
    at_once: z.number().int().min(1).max(10).default(4),
  }).prefault({}),
  export: z.strictObject({
    default_account: z.string().default(""),
    /** Tax rate to the name your accounting software uses, such as "20": "20% (VAT on Expenses)". */
    tax_names: z.record(z.string(), z.string()).default({}),
    date_format: z.enum(["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]).default("DD/MM/YYYY"),
  }).prefault({}),
});

export type Settings = z.infer<typeof SettingsSchema>;
export type SupplierSettings = Settings["suppliers"][number];

export function parseSettings(input: unknown): Settings {
  const result = SettingsSchema.safeParse(input);
  if (!result.success) {
    const list = result.error.issues.map((issue) => `- ${issue.path.join(".") || "file"}: ${issue.message}`);
    throw new Error(`settings.json needs fixing:\n${list.join("\n")}`);
  }
  return result.data;
}

export function loadSettings(path: string): Settings {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new Error(`No settings file at ${path}. Run "init" first.`);
  }
  try {
    return parseSettings(JSON.parse(raw));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`settings.json is not valid JSON: ${error.message}`);
    throw error;
  }
}

export const STARTER = {
  business: { name: "Your Business Name", also_known_as: [] },
  approval_limits: { USD: "1000" },
  suppliers: [],
  purchase_orders: [],
};
