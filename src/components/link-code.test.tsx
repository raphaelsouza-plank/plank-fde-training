// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LinkCode } from "./link-code";

afterEach(cleanup);

const CODE = { code: "K7PQ2XRM", expiresAt: "2026-12-31T12:10:00.000Z" };

describe("LinkCode", () => {
  it("shows the code to send, and links that open WhatsApp and the SMS app with it typed in", async () => {
    const link = vi.fn(async () => CODE);
    render(
      <LinkCode
        label="Continue on your phone"
        where="from your phone"
        link={link}
        phone="+15105550100"
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Continue on your phone" }),
    );

    expect(link).toHaveBeenCalledOnce();
    expect(await screen.findByText("link K7PQ2XRM")).toBeTruthy();
    expect(screen.getByText(/It works once, for 10 minutes/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open WhatsApp" }).getAttribute("href"),
    ).toBe("https://wa.me/15105550100?text=link%20K7PQ2XRM");
    expect(
      screen.getByRole("link", { name: "Open Messages" }).getAttribute("href"),
    ).toBe("sms:+15105550100?body=link%20K7PQ2XRM");
  });

  it("shows the code without links when the assistant has no phone", async () => {
    render(
      <LinkCode
        label="Link Slack"
        where="to WorkBot in Slack"
        link={async () => CODE}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Link Slack" }));

    expect(await screen.findByText("link K7PQ2XRM")).toBeTruthy();
    expect(screen.getByText(/to WorkBot in Slack/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the error, and no code, when none could be made", async () => {
    render(
      <LinkCode
        label="Continue on your phone"
        where="from your phone"
        link={async () => ({
          error:
            "Open this page in a browser that keeps cookies to get a code.",
        })}
        phone="+15105550100"
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Continue on your phone" }),
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "keeps cookies",
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});
