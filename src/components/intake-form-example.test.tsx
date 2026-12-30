// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/requests/route";
import { query } from "@/lib/db";
import { PRIORITIES } from "@/lib/request-model";
import { listRequests, TEAMS } from "@/lib/requests";

import { Generator } from "./generator";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authorized: (await import("@/lib/fixtures/signed-in")).authorized,
}));

/**
 * A saved reply to the "Request intake form" example, in the shape the model streams:
 * one JSON patch per line. It stands in for the model, which tests never call.
 */
const options = (values: readonly string[]) =>
  values.map((value) => ({ value, label: value }));
const INTAKE_FORM = {
  root: "page",
  elements: {
    page: {
      type: "Page",
      props: { title: "File a request", description: null },
      children: ["form"],
    },
    form: {
      type: "Form",
      props: { title: "New request" },
      children: ["title", "details", "team", "priority", "send"],
    },
    title: {
      type: "Input",
      props: {
        label: "Title",
        value: { $bindState: "/form/title" },
        placeholder: null,
        type: null,
      },
      children: [],
    },
    details: {
      type: "Textarea",
      props: {
        label: "Details",
        value: { $bindState: "/form/details" },
        placeholder: null,
        rows: null,
      },
      children: [],
    },
    team: {
      type: "Select",
      props: {
        label: "Team",
        value: { $bindState: "/form/team" },
        options: options(TEAMS),
      },
      children: [],
    },
    priority: {
      type: "Select",
      props: {
        label: "Priority",
        value: { $bindState: "/form/priority" },
        options: options(PRIORITIES),
      },
      children: [],
    },
    send: {
      type: "Button",
      props: { label: "Submit", variant: "primary" },
      children: [],
      on: {
        press: {
          action: "submit_request",
          params: {
            title: { $state: "/form/title" },
            details: { $state: "/form/details" },
            team: { $state: "/form/team" },
            priority: { $state: "/form/priority" },
          },
        },
      },
    },
  },
  state: {
    form: { title: "", details: "", team: "", priority: "medium" },
  },
};

function patchLines(): string {
  const lines = [
    { op: "add", path: "/root", value: INTAKE_FORM.root },
    ...Object.entries(INTAKE_FORM.elements).map(([key, value]) => ({
      op: "add",
      path: `/elements/${key}`,
      value,
    })),
    { op: "add", path: "/state/form", value: INTAKE_FORM.state.form },
  ];
  return lines.map((line) => `${JSON.stringify(line)}\n`).join("");
}

beforeEach(async () => {
  await query("DELETE FROM requests");
  await query("DELETE FROM chat_requests");
  // The page's two calls: the saved reply for /api/generate, and the real requests
  // route, on the in-memory database, for /api/requests.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === "/api/generate") return new Response(patchLines());
      if (url === "/api/requests") {
        return POST(new Request(`http://localhost${url}`, init));
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the Dashboards form example", () => {
  it("files a request that appears in the list the Requests page shows", async () => {
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(
      screen.getByRole("button", { name: "Request intake form" }),
    );

    await user.type(await screen.findByLabelText("Title"), "New monitor");
    await user.type(screen.getByLabelText("Details"), "The old one flickers.");
    await user.selectOptions(screen.getByLabelText("Team"), "operations");
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Submit" }));
    });
    const dialog = screen.getByRole("dialog", { name: "File this request?" });
    await act(async () => {
      await user.click(
        within(dialog).getByRole("button", { name: "File request" }),
      );
    });

    expect((await screen.findByRole("status")).textContent).toContain(
      'Filed "New monitor".',
    );
    const requests = await listRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      title: "New monitor",
      details: "The old one flickers.",
      team: "operations",
      priority: "medium",
      status: "open",
    });
  });
});
