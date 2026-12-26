// Emails to suppliers. Nothing here sends anything: a person copies the draft or opens it in their mail program.
import { dec, money, plain } from "./money.ts";
import type { Finding } from "./checks.ts";
import type { Reading } from "./reading.ts";
import { numbersIn } from "./text.ts";

export type Email = { subject: string; body: string };

const CORRECTED = "Please send a corrected invoice.";
const REQUESTS: Record<string, string> = {
  missing: "Please send a clear copy of the full invoice.",
  above_agreed: "Please send a credit note or a corrected invoice at the agreed price.",
  line_maths: CORRECTED, lines_sum: CORRECTED, total_maths: CORRECTED, tax_maths: CORRECTED,
  tax_rate: "Please confirm which tax rate applies.", price_rise: "Please confirm when this price changed.",
  duplicate: "Please confirm that only one of them is payable.", possible_duplicate: "Please confirm whether these are two separate orders.", number_reused: "Please confirm which one is correct.",
  po_missing: "Please send us the order number.", po_unknown: "Please confirm the order number.", over_order: "Please explain the difference or send a corrected invoice.",
  wrong_business: "Please confirm who this invoice is for.", currency: "Please confirm the currency.",
};

/** Signs of fraud. Writing back could reach the fraudster, so a person phones the supplier instead. */
export const CALL_FIRST = ["bank_changed", "lookalike_supplier", "orders_in_bill", "tax_id_changed"];

export const shouldCall = (findings: Finding[]) => findings.some((f) => CALL_FIRST.includes(f.code));

export function plainEmail(reading: Reading, findings: Finding[], business: string): Email | null {
  const asked = findings.filter((f) => f.ask);
  if (!asked.length || shouldCall(findings)) return null;
  const about = reading.invoice_number ? `invoice ${reading.invoice_number}` : "your invoice";
  const requests = [...new Set(asked.map((f) => REQUESTS[f.code]).filter(Boolean))];
  return {
    subject: `Query on ${about}`,
    body: [
      "Hello,",
      `We're checking ${about}${reading.invoice_date ? ` dated ${reading.invoice_date}` : ""}${reading.total ? ` for ${money(dec(reading.total)!, reading.currency)}` : ""} and have a question before we can approve it.`,
      asked.map((f) => `- ${f.ask}`).join("\n"), requests.join(" "), `Thank you,\n${business}`,
    ].join("\n\n"),
  };
}

/** Problems that stop a drafted email from being saved. Every figure must come from the bill or from a check. */
export function emailProblems(email: Email, facts: string): string[] {
  const problems: string[] = [];
  if (!email.subject.trim() || !email.body.trim()) problems.push("The subject and the message are both needed.");
  if (email.subject.length > 150 || /[\r\n]/.test(email.subject)) problems.push("The subject must be one line of up to 150 characters.");
  if (email.body.length > 3000) problems.push("The message must be under 3,000 characters.");
  if (/https?:\/\/|www\./i.test(`${email.subject} ${email.body}`)) problems.push("Don't include links.");
  const known = numbersIn(facts);
  const unknown = [...new Set(`${email.subject}\n${email.body}`.match(/\d(?:[\d.,'’]*\d)?/g) ?? [])].filter((figure) => {
    const amount = dec(figure.replace(/[,'’]/g, ""));
    return !facts.includes(figure) && (amount === null || !known.has(plain(amount)));
  });
  if (unknown.length) problems.push(`These figures aren't on the bill or in the checks: ${unknown.join(", ")}. Use only figures you were given.`);
  return problems;
}
