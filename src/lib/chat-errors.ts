/**
 * What the web chat tells the browser when no model could answer a turn: one sentence,
 * shared by the route and the page, never the provider's own error, which stays in the
 * traces and the server log for the operator.
 */
export const MODEL_UNAVAILABLE =
  "The assistant cannot reach its model right now. Try again in a minute.";
