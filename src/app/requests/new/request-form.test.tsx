import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RequestForm } from "./request-form";

describe("RequestForm", () => {
  const html = renderToStaticMarkup(
    <RequestForm
      teams={[
        { value: "engineering", label: "Engineering" },
        { value: "design", label: "Design" },
      ]}
      priorities={[
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
      ]}
    />,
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
  });

  it("submits with a button", () => {
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*>Submit request<\/button>/,
    );
  });
});
