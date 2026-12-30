/**
 * Labels in place of personal data and secrets in text that is kept, such as a trace's
 * error (src/lib/tracing.ts): `[key]` for a known key or token shape, `[email]`,
 * `[ssn]` for a US Social Security number, `[card]` for 13 to 19 digits that pass the
 * Luhn check, and `[phone]` for a number written with a country code or separators. A
 * run of digits that fails Luhn, such as an invoice or order number, stays as written,
 * and so does a bare run of 10 digits, which is as likely an id as a phone.
 */

// Keys and tokens first, since one can hold digits or an @ that a later pattern would
// half-match: Anthropic and OpenAI (sk-), GitHub (ghp_, gho_, ghu_, ghs_, ghr_,
// github_pat_), WorkBot's own keys and sessions (wbk_, wbs_), PostHog (phx_, phc_),
// Slack (xox?-), Voyage AI (pa-), AWS access keys, and any bearer credential.
// Not \b before a prefix: `_` is a word character, so a key glued on (token_ghp_…)
// would slip past it.
const KEY =
  /(?<![A-Za-z0-9])(?:(?:(?:sk|pa)-|gh[pousr]_|github_pat_|wb[ks]_|ph[xc]_|xox[abprs]-)[\w-]{16,}|AKIA[0-9A-Z]{16}\b)/g;
// A bearer credential runs to the next space or quote, whatever it holds.
const BEARER = /\b(Bearer\s+)[^\s"'`]{8,}/gi;
const EMAIL = /[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}/gi;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD = /(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g;
const PHONE =
  /(?<![\w+])(?:\+\d{1,3}[ .-]?(?:\(\d{1,4}\)|\d{1,4})(?:[ .-]?\d{2,4}){2,3}|(?:\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4})(?!\w)/g;

/** Whether `digits` passes the Luhn check that every card number does. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

/** `text` with a label in place of each key, email, SSN, card and phone number. */
export function redact(text: string): string {
  return text
    .replace(KEY, "[key]")
    .replace(BEARER, "$1[key]")
    .replace(EMAIL, "[email]")
    .replace(SSN, "[ssn]")
    .replace(CARD, (match) =>
      luhn(match.replace(/\D/g, "")) ? "[card]" : match,
    )
    .replace(PHONE, "[phone]");
}
