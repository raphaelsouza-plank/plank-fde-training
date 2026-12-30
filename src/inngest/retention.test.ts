import { InngestTestEngine } from "@inngest/test";
import { describe, expect, it } from "vitest";

import { query } from "@/lib/db";

import { retention } from "./retention";

describe("retention", () => {
  it("runs nightly and deletes, in one step, what outlived the deployment's windows", async () => {
    await query(`DELETE FROM traces`);
    await query(
      `INSERT INTO traces (time, caller, name, prompt, model, input, output, cached, dollars, ok)
       VALUES (now() - interval '91 days', 'system', 'old', 'p', 'm', 1, 1, 0, 0, true),
              (now() - interval '89 days', 'system', 'new', 'p', 'm', 1, 1, 0, 0, true)`,
    );

    const { result } = await new InngestTestEngine({
      function: retention,
    }).execute({ events: [{ name: "inngest/scheduled.timer", data: {} }] });

    expect(result).toMatchObject({ traces: 1 });
    expect(
      (await query<{ name: string }>(`SELECT name FROM traces`)).map(
        (row) => row.name,
      ),
    ).toEqual(["new"]);
    expect(JSON.stringify(retention.opts.triggers)).toContain("30 2 * * *");
  });
});
