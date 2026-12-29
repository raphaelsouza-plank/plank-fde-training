import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { z } from "zod";

import { type Access, reaches, type Role } from "./sign-in.ts";

/**
 * The tool helper every registry tool is built with. Each tool has a name, a
 * description, an input schema and `run`. The model picks tools from their
 * descriptions alone, so each one says when to call the tool, not only what it does.
 *
 * `input` is always a Zod object, never another schema: the model API takes an object of
 * named arguments, and the Agent SDK's `tool()` takes the schema's `.shape`.
 *
 * `run` parses its input with `input` itself, so a schema's defaults and trimming apply
 * to every caller: the tool loop, the AI SDK adapters, the Agent SDK's MCP server and
 * tests calling `run` directly.
 *
 * Every tool names who may use it (`access`), and `run` checks the role of the caller it
 * runs for, whatever the model asked: below it, the model reads a refusal and nothing
 * else happens. The role comes from the request context: `actingAs(role, tools)` binds
 * a set to a role (the web chat, tests), `asOperator()` runs a terminal program as an
 * admin. A run with no role in its context is for someone who isn't signed in, so a
 * caller that forgets to set one gets the public's tools and nothing more.
 */
export type Tool<Input extends z.ZodObject = z.ZodObject> = {
  name: string;
  description: string;
  /** Who may use it: anyone, or a role and those above it. */
  access: Access;
  /** Parses and validates the model's input: an object of named arguments. */
  input: Input;
  /** The same schema as JSON Schema, which is what the model API is sent. */
  inputSchema: Record<string, unknown>;
  /**
   * Checks the caller's role, parses `input`, does the work and returns the text the
   * model reads as the tool's result. Below `access`, returns the refusal instead.
   * Throws a ZodError for input the schema rejects.
   */
  run(input: z.input<Input>): Promise<string>;
};

/** The JSON Schema the model API is sent for a tool's input. */
export function inputSchema(input: z.ZodObject): Record<string, unknown> {
  return z.toJSONSchema(input) as Record<string, unknown>;
}

/** Defines a tool; `run`'s input is typed from `input`, and the JSON Schema is derived. */
export function tool<Input extends z.ZodObject>(definition: {
  name: string;
  description: string;
  access: Access;
  input: Input;
  run(input: z.output<Input>): Promise<string> | string;
}): Tool<Input> {
  const { name, access } = definition;
  return {
    name,
    description: definition.description,
    access,
    input: definition.input,
    inputSchema: inputSchema(definition.input),
    run: async (input) => {
      const role = acting.getStore() ?? null;
      if (!reaches(role, access)) return refusal(name, access, role);
      return definition.run(definition.input.parse(input));
    },
  };
}

/** The role the current run is for; none for someone who isn't signed in. */
const acting = new AsyncLocalStorage<Role | null>();

/** What the model reads when a tool is above the caller's role. */
function refusal(name: string, access: Access, role: Role | null) {
  const who = role ? `a ${role}` : "someone who isn't signed in";
  return `Refused: ${name} needs the ${access} role or above, and this conversation is with ${who}, so nothing was done. Tell them you can't do that for them.`;
}

/**
 * `tools`, each run for `role` (null: someone who isn't signed in), wherever the run
 * happens: inside a stream, a later step or another library's loop.
 */
export function actingAs(role: Role | null, tools: readonly Tool[]): Tool[] {
  return tools.map((entry) => ({
    ...entry,
    run: (input) => runAs(role, () => entry.run(input)),
  }));
}

/** Runs `body` for `role` (null: someone who isn't signed in), and nothing after it. */
export function runAs<T>(role: Role | null, body: () => T): T {
  return acting.run(role, body);
}

/**
 * Runs the rest of this program as an admin: a terminal program's first line, since the
 * person at the keyboard already holds the deployment's keys.
 */
export function asOperator(): void {
  acting.enterWith("admin");
}
