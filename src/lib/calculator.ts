/**
 * An arithmetic evaluator for the `calculator` tool: numbers, `+ - * / % ^`, unary minus
 * and parentheses. It is a recursive-descent parser with one function per precedence
 * level, each calling the next, tighter one:
 *
 *   expression = term (("+" | "-") term)*
 *   term       = unary (("*" | "/" | "%") unary)*
 *   unary      = ("-" | "+") unary | power
 *   power      = primary ("^" unary)?      right-associative: 2^3^2 = 2^9
 *   primary    = number | "(" expression ")"
 *
 * Unary minus binds looser than `^`, so -2^2 = -4, as in written maths. Nothing is ever
 * passed to `eval`.
 */

/** Bad input, or a result that is not a finite number. */
export class CalculatorError extends Error {
  override name = "CalculatorError";
}

/** Longer input is refused, so one call can't make the parser recurse without end. */
export const MAX_EXPRESSION_LENGTH = 1_000;

type Token =
  { kind: "number"; value: number } | { kind: "symbol"; value: string };

const SYMBOLS = new Set(["+", "-", "*", "/", "%", "^", "(", ")"]);

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\s*(?:(\d+(?:\.\d*)?|\.\d+)|(\S))/gy;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(expression)) && match[0].trim()) {
    const [, number, symbol] = match;
    if (number !== undefined) {
      tokens.push({ kind: "number", value: Number(number) });
    } else if (symbol !== undefined && SYMBOLS.has(symbol)) {
      tokens.push({ kind: "symbol", value: symbol });
    } else {
      throw new CalculatorError(`Unexpected character "${symbol}".`);
    }
  }
  return tokens;
}

/** Evaluates the expression `input` and returns its value. Throws CalculatorError on bad input. */
export function calculate(input: string): number {
  if (input.length > MAX_EXPRESSION_LENGTH) {
    throw new CalculatorError(
      `The expression is longer than ${MAX_EXPRESSION_LENGTH} characters.`,
    );
  }
  const tokens = tokenize(input);
  if (tokens.length === 0)
    throw new CalculatorError("The expression is empty.");
  let position = 0;

  const peek = (): Token | undefined => tokens[position];
  const takeSymbol = (...symbols: string[]): string | null => {
    const token = peek();
    if (token?.kind === "symbol" && symbols.includes(token.value)) {
      position += 1;
      return token.value;
    }
    return null;
  };

  function expression(): number {
    let value = term();
    for (let op = takeSymbol("+", "-"); op; op = takeSymbol("+", "-")) {
      value = op === "+" ? value + term() : value - term();
    }
    return value;
  }

  function term(): number {
    let value = unary();
    for (
      let op = takeSymbol("*", "/", "%");
      op;
      op = takeSymbol("*", "/", "%")
    ) {
      const right = unary();
      if ((op === "/" || op === "%") && right === 0) {
        throw new CalculatorError("Division by zero.");
      }
      value =
        op === "*" ? value * right : op === "/" ? value / right : value % right;
    }
    return value;
  }

  function unary(): number {
    const sign = takeSymbol("-", "+");
    if (sign === "-") return -unary();
    if (sign === "+") return unary();
    return power();
  }

  function power(): number {
    const base = primary();
    // The exponent is parsed as a unary, which calls power again: right-associative.
    return takeSymbol("^") ? base ** unary() : base;
  }

  function primary(): number {
    const token = peek();
    if (token?.kind === "number") {
      position += 1;
      return token.value;
    }
    if (takeSymbol("(")) {
      const value = expression();
      if (!takeSymbol(")")) throw new CalculatorError('Missing ")".');
      return value;
    }
    throw new CalculatorError(
      token ? `Unexpected "${token.value}".` : "The expression ends too early.",
    );
  }

  const value = expression();
  const extra = peek();
  if (extra) {
    throw new CalculatorError(
      extra.value === ")" ? 'Unmatched ")".' : `Unexpected "${extra.value}".`,
    );
  }
  if (!Number.isFinite(value)) {
    throw new CalculatorError("The result is not a finite number.");
  }
  return value;
}
