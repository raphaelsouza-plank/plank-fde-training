/**
 * A customer's id, as CUSTOMER names it: the customer served when it is unset, and the
 * shape every id has, lowercase letters, digits and dashes, so it can never name a file
 * outside content/customers/ or break out of a connection's options. No imports, so
 * the MCP server in plain Node can use it beside src/lib/config.ts.
 */
export const DEFAULT_CUSTOMER = "fieldstone-supply";

export const CUSTOMER_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
