import type { Settings, SupplierSettings } from "./settings.ts";

/** Keeps answers for text seen before. The same names and numbers are compared thousands of times. */
function remember(work: (text: string) => string): (text: string) => string {
  const answers = new Map<string, string>();
  return (text) => {
    let answer = answers.get(text);
    if (answer === undefined) {
      if (answers.size > 50_000) answers.clear();
      answers.set(text, answer = work(text));
    }
    return answer;
  };
}

const COMPANY_FORMS = new Set(
  ("ltd limited llc llp lp inc incorporated corp corporation co company plc gmbh ag kg ug sarl sas sa sl srl spa bv nv ab as oy aps pty pte pvt private kk sdn bhd").split(" "),
);

/** "Halden Packaging GmbH & Co." and "HALDEN PACKAGING" give the same key. */
export const nameKey = remember((name: string): string => {
  const words = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/\./g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  while (words.length > 1 && (COMPANY_FORMS.has(words.at(-1)!) || words.at(-1) === "and")) words.pop();
  return words.join(" ");
});

export const codeKey = remember((code: string): string => code.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, ""));

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]!;
}

export function looksAlike(a: string, b: string): boolean {
  const x = nameKey(a), y = nameKey(b);
  if (!x || !y || x === y) return false;
  const longest = Math.max(x.length, y.length);
  return longest >= 6 && distance(x, y) <= Math.max(1, Math.floor(longest * 0.2));
}

export type Match = { supplier: SupplierSettings; by: "name" | "tax id" } | { supplier: null; lookalike: string | null };

export function findSupplier(settings: Settings, name: string, taxId: string): Match {
  const key = nameKey(name);
  const named = settings.suppliers.find((s) => [s.name, ...s.also_known_as].some((n) => nameKey(n) === key));
  if (named) return { supplier: named, by: "name" };
  const id = codeKey(taxId);
  const byId = id ? settings.suppliers.find((s) => codeKey(s.tax_id) === id) : undefined;
  if (byId) return { supplier: byId, by: "tax id" };
  const near = settings.suppliers.find((s) => [s.name, ...s.also_known_as].some((n) => looksAlike(n, name)));
  return { supplier: null, lookalike: near?.name ?? null };
}

/** The same key for every bill from one supplier, whether or not it is in the settings. */
export function supplierKey(settings: Settings, name: string, taxId: string): string {
  let answers = supplierKeys.get(settings);
  if (!answers) supplierKeys.set(settings, answers = new Map());
  const asked = JSON.stringify([name, taxId]);
  let key = answers.get(asked);
  if (key === undefined) {
    const match = findSupplier(settings, name, taxId);
    answers.set(asked, key = nameKey(match.supplier ? match.supplier.name : name));
  }
  return key;
}
const supplierKeys = new WeakMap<Settings, Map<string, string>>();
