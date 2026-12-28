/**
 * A group with a quantifier or an alternation inside it that is itself quantified, such
 * as `(a+)+`, `(\w*\s?)*` or `(a|aa)+`: the shapes that make a backtracking engine take
 * exponential time.
 */
const RISKY_GROUP =
  /\((?:[^()\\]|\\.)*[+*}?|](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/;

/**
 * An escape, or a character class, which matches one character: a parenthesis or a `|`
 * inside its brackets opens, closes or splits no group.
 */
const ESCAPE_OR_CLASS = /\\.|\[(?:[^\]\\]|\\.)*\]/g;

/** A group with no group inside it. */
const INNER_GROUP = /\((?:[^()\\]|\\.)*\)/g;

/**
 * Whether `pattern` could take Node's backtracking engine exponential time: a quantified
 * group that repeats or alternates inside, at any depth (`((a)|(a))*` too). A pattern a
 * caller or a model writes is checked with it before it runs: `grep` in `knowledge.ts`,
 * a proposed rule's patterns in `rule-proposal.ts`. It is conservative: it may refuse a
 * pattern that is fast, never pass one of those shapes. It doesn't catch repeats side
 * by side with no group around them (`a*a*a*a*b`), which are polynomial, not
 * exponential: a known limit, accepted. Each round folds the innermost
 * groups (one that repeats or alternates becomes `a+`, any other `a`), so it ends after
 * as many rounds as the pattern nests. Each character class first becomes `a`, so a
 * parenthesis inside one (`([)a]+)+`) can't hide a group.
 */
export function backtracks(pattern: string): boolean {
  const classless = pattern.replace(ESCAPE_OR_CLASS, (token) =>
    token.startsWith("[") ? "a" : token,
  );
  for (let rest = classless; ;) {
    if (RISKY_GROUP.test(rest)) return true;
    const folded = rest.replace(INNER_GROUP, (group) =>
      /[+*}?|]/.test(group) ? "a+" : "a",
    );
    if (folded === rest) return false;
    rest = folded;
  }
}
