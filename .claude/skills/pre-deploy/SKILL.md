---
name: pre-deploy
description: Runs WorkBot's pre-deploy checks (typecheck, unit tests, stray console.log calls under src/, environment variables missing compared with .env.example) and answers with a pass/fail table and a verdict. Use when the user asks whether the app is ready to deploy, or runs /pre-deploy.
allowed-tools: Bash(pnpm typecheck:*), Bash(pnpm test:unit:*), Bash(grep:*), Bash(node:*)
---

# Pre-deploy checks

The four checks below already ran when this skill loaded; their output is inlined. Do not run
them again, and do not run anything else.

## 1. Typecheck

!`pnpm typecheck 2>&1 | tail -n 20`

## 2. Unit tests

!`pnpm test:unit 2>&1 | tail -n 25`

## 3. console.log under src/

!`grep -rn "console\.log" src/ && echo "result: FOUND" || echo "result: none found"`

## 4. Environment variables

!`node -e 'const fs=require("fs"),{parseEnv}=require("util");try{process.loadEnvFile(".env.local")}catch{}if(!fs.existsSync(".env.example")){console.log("result: FAIL, .env.example not found");process.exit(0)}const keys=Object.keys(parseEnv(fs.readFileSync(".env.example","utf8")));const missing=keys.filter(k=>!process.env[k]);console.log(missing.length?"result: FAIL, missing "+missing.join(", "):"result: PASS, all "+keys.length+" variables set")'`

**Major decisions: ask first.** This skill only reads and reports, so it makes no
decisions. If one ever seems needed (anything that would change code, data or the
branch), do not act: report it to the user and ask, before development continues.

## Your answer

Reply with exactly two things and nothing else: no introduction, explanation, advice or
offer to fix.

1. A table with one row per check:

   | Check         | Result       | Detail                                         |
   | ------------- | ------------ | ---------------------------------------------- |
   | Typecheck     | PASS or FAIL | the first error, or "no errors"                |
   | Unit tests    | PASS or FAIL | passed and failed counts, or the first failure |
   | console.log   | PASS or FAIL | file:line of each hit, or "none"               |
   | Env variables | PASS or FAIL | the missing variable names, or "all set"       |

   A check passes only when:
   - Typecheck: the output has no `error` lines and no `ELIFECYCLE … failed` line.
   - Unit tests: the output shows `Tests  N passed` with nothing failed and no
     `ELIFECYCLE … failed` line.
   - console.log: the result is "none found".
   - Env variables: the result starts with "PASS".

   If a check's output is missing or cut off, mark it FAIL with "no output" as the detail.

2. One line: **Verdict: READY TO DEPLOY** if all four passed, otherwise
   **Verdict: NOT READY**.
