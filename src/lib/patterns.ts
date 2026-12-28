/**
 * A group with a quantifier inside that is itself quantified, such as `(a+)+` or
 * `(\w*\s?)*`: the shape that makes a backtracking engine take exponential time. A
 * pattern a caller or a model writes is tested against it before it runs on Node's
 * engine (`grep` in `knowledge.ts`, a proposed rule in `rule-proposal.ts`).
 */
export const NESTED_QUANTIFIER =
  /\((?:[^()\\]|\\.)*[+*}?](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/;
