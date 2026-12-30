import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DocumentFields, fieldLabel } from "./document-fields";

const INVOICE = {
  vendor: "Acme Supplies Co.",
  vendorEmail: null,
  vendorPhone: null,
  number: "INV-4471",
  issueDate: "2026-12-01",
  dueDate: null,
  currency: "USD",
  lines: [
    {
      description: "Copier paper",
      quantity: 40,
      unitPrice: 32.5,
      amount: 1300,
    },
  ],
  subtotal: 1436.44,
  tax: 114.91,
  total: 1551.35,
  terms: "Net 30",
};

describe("DocumentFields", () => {
  const html = renderToStaticMarkup(
    <DocumentFields
      type="invoice"
      data={INVOICE}
      confidence={{ vendor: 1, tax: 0.42 }}
      review={["dueDate", "tax"]}
    />,
  );

  it("lists every field of the kind, in its order, with its value", () => {
    const labels = [...html.matchAll(/<dt[^>]*>([A-Za-z ]+)/g)].map(
      (match) => match[1],
    );
    expect(labels).toEqual([
      "Vendor",
      "Vendor email",
      "Vendor phone",
      "Number",
      "Issue date",
      "Due date",
      "Currency",
      "Lines",
      "Subtotal",
      "Tax",
      "Total",
      "Terms",
    ]);
    expect(html).toContain("Acme Supplies Co.");
    expect(html).toContain("1,551.35");
    expect(html).toMatch(/<dd[^>]*><span[^>]*>—<\/span><\/dd>/);
  });

  it("shows a list's items, each object on one line", () => {
    expect(html).toContain(
      '<li class="break-words">Description: Copier paper · Quantity: 40 · Unit price: 32.5 · Amount: 1,300</li>',
    );
  });

  it("marks exactly the fields to review with a Check badge, with the confidence in its title", () => {
    expect(html.match(/>Check</g)).toHaveLength(2);
    expect(html).toMatch(
      /Tax<span[^>]*title="WorkBot is 42% sure"[^>]*>Check</,
    );
    expect(html).toMatch(
      /Due date<span[^>]*title="WorkBot gave no confidence for this field"[^>]*>Check</,
    );
    expect(html).toContain('data-variant="destructive"');
  });

  it("says how sure WorkBot is in text a screen reader reads", () => {
    expect(html).toMatch(/Check<span class="sr-only">[^<]*WorkBot is 42% sure/);
    expect(html).toMatch(
      /Due date<span[^>]*>Check<span class="sr-only">[^<]*no confidence given/,
    );
    // Only the two fields under review carry the extra text.
    expect(html.match(/class="sr-only"/g)).toHaveLength(2);
    expect(html).not.toMatch(/Vendor<span/);
  });

  it("shows a form's fields as label: value, and an empty list as None", () => {
    const form = renderToStaticMarkup(
      <DocumentFields
        type="letter"
        data={{
          from: "Maria Gonzalez",
          to: null,
          date: "2026-12-14",
          subject: "Visitor Sign-In Form",
          summary: "A sign-in form.",
          fields: [{ label: "Visitor name", value: "Maria Gonzalez" }],
          requested: [],
        }}
        confidence={{}}
        review={[]}
      />,
    );

    expect(form).toContain("Visitor name: Maria Gonzalez");
    expect(form).toContain(">None<");
    expect(form).not.toContain(">Check<");
    expect(form).not.toContain("sr-only");
  });
});

describe("fieldLabel", () => {
  it("shows a contract's changes as Word does, inserted underlined and deleted struck through, and the rest as plain text", () => {
    const contract = renderToStaticMarkup(
      <DocumentFields
        type="contract"
        data={{
          title: "Supply Agreement",
          parties: [{ name: "Acme Supplies Co.", role: "Supplier" }],
          effectiveDate: "2027-01-01",
          endDate: null,
          renewal: null,
          obligations: [
            { party: "Acme Supplies Co.", duties: ["Deliver within 10 days"] },
          ],
          terminationNotice: "30 days' written notice",
          terminationCauses: ["Material breach"],
          governingLaw: "California",
          changes: [
            { kind: "deletion", text: "Delaware" },
            { kind: "insertion", text: "California" },
          ],
        }}
        confidence={{}}
        review={[]}
      />,
    );
    expect(contract).toMatch(
      /<del class="[^"]*line-through[^"]*"><span class="sr-only">Deleted: <\/span>Delaware<\/del>/,
    );
    expect(contract).toMatch(
      /<ins class="[^"]*underline[^"]*"><span class="sr-only">Inserted: <\/span>California<\/ins>/,
    );
    // Only the changes are marked: California as the law is plain text.
    expect(contract.match(/<(ins|del)\b/g)).toHaveLength(2);
    expect(contract).toContain('<span class="break-words">California</span>');
    expect(contract).toContain("Name: Acme Supplies Co. · Role: Supplier");
  });

  it("still shows a contract whose changes are not a list of changes, as plain text", () => {
    const contract = renderToStaticMarkup(
      <DocumentFields
        type="contract"
        data={{ title: "Supply Agreement", changes: "Delaware to California" }}
        confidence={{}}
        review={[]}
      />,
    );
    expect(contract).toContain("Delaware to California");
    expect(contract).not.toMatch(/<(ins|del)\b/);
  });

  it("reads a field's name as words", () => {
    expect(fieldLabel("issueDate")).toBe("Issue date");
    expect(fieldLabel("vendor")).toBe("Vendor");
    expect(fieldLabel("unitPrice")).toBe("Unit price");
  });
});
