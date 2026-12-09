import { describe, expect, it } from "vitest";

import {
  calculate,
  CalculatorError,
  MAX_EXPRESSION_LENGTH,
} from "@/lib/calculator";

describe("calculate: precedence", () => {
  it.each([
    ["1 + 2", 3],
    ["2 + 3 * 4", 14],
    ["(2 + 3) * 4", 20],
    ["10 - 4 - 3", 3], // left-associative
    ["100 / 10 / 5", 2], // left-associative
    ["7 % 3", 1],
    ["2 + 10 % 4 * 3", 8], // % binds like * and /
    ["2 * 3 ^ 2", 18], // ^ binds tighter than *
    ["2 ^ 3 ^ 2", 512], // right-associative: 2^9
    ["-2 ^ 2", -4], // unary minus binds looser than ^
    ["(-2) ^ 2", 4],
    ["2 ^ -1", 0.5],
    ["--3", 3],
    ["+4 - -1", 5],
    ["((1 + 2) * (3 + 4)) / 7", 3],
    [".5 + 1.25", 1.75],
    ["  12   *  ( 3 )  ", 36],
  ])("%s = %d", (expression, expected) => {
    expect(calculate(expression)).toBe(expected);
  });

  it("keeps decimal results", () => {
    expect(calculate("1 / 3")).toBeCloseTo(0.333333, 6);
  });
});

describe("calculate: errors", () => {
  it.each([
    ["", "The expression is empty."],
    ["   ", "The expression is empty."],
    ["1 / 0", "Division by zero."],
    ["5 % (2 - 2)", "Division by zero."],
    ["(1 + 2", 'Missing ")".'],
    ["1 + 2)", 'Unmatched ")".'],
    ["2 +", "The expression ends too early."],
    ["* 3", 'Unexpected "*".'],
    ["2 3", 'Unexpected "3".'],
    ["2 & 3", 'Unexpected character "&".'],
    ["Math.max(1)", 'Unexpected character "M".'],
    ["10 ^ 400", "The result is not a finite number."],
  ])("%j throws %s", (expression, message) => {
    expect(() => calculate(expression)).toThrow(CalculatorError);
    expect(() => calculate(expression)).toThrow(message);
  });

  it("refuses an expression over the length limit", () => {
    const long = "1+".repeat(MAX_EXPRESSION_LENGTH) + "1";
    expect(() => calculate(long)).toThrow(
      `longer than ${MAX_EXPRESSION_LENGTH} characters`,
    );
  });
});
