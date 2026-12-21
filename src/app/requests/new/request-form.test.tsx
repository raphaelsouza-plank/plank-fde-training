// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { submitRequest } from "./actions";
import { RequestForm } from "./request-form";

// The Server Action stands in with a mock, so each test chooses what it answers.
vi.mock("./actions", () => ({ submitRequest: vi.fn() }));

afterEach(cleanup);

const TEAMS = [
  { value: "engineering", label: "Engineering" },
  { value: "design", label: "Design" },
];
const PRIORITIES = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
];

describe("RequestForm", () => {
  const html = renderToStaticMarkup(
    <RequestForm teams={TEAMS} priorities={PRIORITIES} />,
  );

  it("labels every field", () => {
    for (const field of ["title", "details", "team", "priority"]) {
      expect(html).toContain(`for="${field}"`);
      expect(html).toContain(`id="${field}"`);
      expect(html).toContain(`name="${field}"`);
    }
  });

  it("uses the shadcn/ui Input, Textarea and NativeSelect", () => {
    expect(html).toMatch(/<input[^>]*data-slot="input"[^>]*name="title"/);
    expect(html).toMatch(
      /<textarea[^>]*data-slot="textarea"[^>]*name="details"/,
    );
    expect(html).toMatch(
      /<select[^>]*data-slot="native-select"[^>]*name="team"/,
    );
    expect(html).toMatch(
      /<select[^>]*data-slot="native-select"[^>]*name="priority"/,
    );
  });

  it("lists the team and priority options it is given", () => {
    expect(html).toContain('<option data-slot="native-select-option"');
    expect(html).toMatch(/value="engineering"[^>]*>Engineering</);
    expect(html).toMatch(/value="design"[^>]*>Design</);
    expect(html).toMatch(/value="low"[^>]*>Low</);
  });

  it("asks for a team and starts on medium priority", () => {
    expect(html).toMatch(
      /value=""[^>]*disabled=""[^>]*selected=""[^>]*>Choose a team</,
    );
    expect(html).toMatch(/value="medium"[^>]*selected=""[^>]*>Medium</);
  });

  it("shows no errors before the first submit", () => {
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).not.toContain("-error");
    expect(html).not.toContain('role="alert"');
  });

  it("submits with a button", () => {
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*>Submit request<\/button>/,
    );
  });

  it("shows the action's error and keeps what was typed when the request can't be saved", async () => {
    vi.mocked(submitRequest).mockResolvedValueOnce({
      errors: {},
      values: {
        title: "Fix the login page",
        details: "",
        team: "engineering",
        priority: "medium",
      },
      formError: "The request couldn't be saved. Try again.",
    });
    render(<RequestForm teams={TEAMS} priorities={PRIORITIES} />);

    await userEvent.type(screen.getByLabelText("Title"), "Fix the login page");
    await userEvent.click(
      screen.getByRole("button", { name: "Submit request" }),
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The request couldn't be saved. Try again.",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe(
      "Fix the login page",
    );
  });

  it("announces a field error under the id its field points to", async () => {
    vi.mocked(submitRequest).mockResolvedValueOnce({
      errors: { title: ["Title is required."] },
      values: { title: "", details: "", team: "design", priority: "medium" },
    });
    const { container } = render(
      <RequestForm teams={TEAMS} priorities={PRIORITIES} />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Submit request" }),
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Title is required.",
    );
    expect(container.innerHTML).toMatch(/<p id="title-error" role="alert"/);
    expect(container.innerHTML).toContain('aria-describedby="title-error"');
  });
});
