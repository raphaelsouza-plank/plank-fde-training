/**
 * The knowledge base's sections, the folders of `content/knowledge/`. A module of its own
 * that imports nothing, so `customer.ts` can check its `readableSections` against them
 * and `knowledge.ts`, which imports the customer, can re-export them.
 */

/** The sections, in the order they are listed. */
export const SECTIONS = ["policies", "manuals", "it", "faq", "people"] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_LABELS: Record<Section, string> = {
  policies: "Policies",
  manuals: "Manuals",
  it: "IT",
  faq: "FAQ",
  people: "People",
};
