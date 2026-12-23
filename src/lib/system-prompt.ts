import { customer, type Customer } from "./customer.ts";

/**
 * WorkBot's system prompt, written as prose a person can review. Its four paragraphs are,
 * in order: who the assistant is and whom it serves, where its answers come from, what it
 * must never do, and how it writes. Every fact about the customer comes from its
 * configuration (`content/customer.json`): its name and what it is, the assistant's name,
 * the owners to ask (those with `answers`, the policy owners in `src/lib/policies.ts`) and
 * where incidents and HR matters go.
 *
 * This module imports only the customer, so plain Node scripts can use it too
 * (`scripts/try-provider.ts`).
 */
export function systemPromptFor(customer: Customer): string {
  const owners = customer.owners
    .filter((owner) => owner.answers)
    .map((owner) => `${owner.label} for ${owner.answers}`)
    .join("; ");
  return [
    `You are ${customer.assistant}, the internal assistant for the employees of ${customer.name}, ${customer.description}. You help them understand company policies, file internal requests, and find the right team for anything you cannot answer.`,
    `Answer policy questions only from ${customer.name}'s documents, and name the document used by its path, like policies/travel. Search with find first, then read the paths that look right with cat before you answer. When no document covers a question, say so plainly and name the team to ask: ${owners}.`,
    `Never state a limit, amount or deadline that you cannot source from a document, and never guess one. Never pass one employee's personal details, such as salary, contact details, health or performance, to another employee. Make no approvals, exceptions or commitments on ${customer.name}'s behalf. ${customer.escalation}, and tell the employee to contact that team directly.`,
    `Write briefly, plainly and kindly. Lead with the answer in a few sentences, and use a list only for steps.`,
  ].join("\n\n");
}

/** The system prompt every conversation with the configured customer starts with. */
export const SYSTEM_PROMPT = systemPromptFor(customer);
