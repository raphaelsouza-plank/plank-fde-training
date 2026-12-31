// The SQL sandbox's child process (`withSandbox` in sql-sandbox.ts forks it): it takes
// one sheet, loads it into DuckDB, then answers queries one message at a time, until the
// parent disconnects or kills it. Run with plain Node, so it imports with `./x.ts`.
import type { Sheet } from "./sheets.ts";
import { openSheet } from "./sql-engine.ts";
import type { ChildMessage, ParentMessage } from "./sql-sandbox.ts";

const send = (message: ChildMessage) => process.send!(message);

process.once("message", async (first: ParentMessage) => {
  if (first.type !== "load")
    throw new Error("The SQL sandbox needs its sheet first.");
  let engine;
  try {
    engine = await openSheet(first.sheet as Sheet);
  } catch (error) {
    send({
      type: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
  process.on("message", async (message: ParentMessage) => {
    if (message.type !== "query") return;
    send({
      type: "result",
      id: message.id,
      result: await engine.query(message.sql),
    });
  });
  send({ type: "ready", reserved: engine.reserved });
});

// The parent is gone: nothing more will ask.
process.on("disconnect", () => process.exit(0));
