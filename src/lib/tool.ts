import "server-only";

import { z } from "zod";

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
 */
export type Tool<Input extends z.ZodObject = z.ZodObject> = {
  name: string;
  description: string;
  /** Parses and validates the model's input: an object of named arguments. */
  input: Input;
  /** The same schema as JSON Schema, which is what the model API is sent. */
  inputSchema: Record<string, unknown>;
  /**
   * Parses `input`, does the work and returns the text the model reads as the tool's
   * result. Throws a ZodError for input the schema rejects.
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
  input: Input;
  run(input: z.output<Input>): Promise<string> | string;
}): Tool<Input> {
  return {
    name: definition.name,
    description: definition.description,
    input: definition.input,
    inputSchema: inputSchema(definition.input),
    run: async (input) => definition.run(definition.input.parse(input)),
  };
}
