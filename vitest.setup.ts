import { vi } from "vitest";

// `server-only` throws unless imported from a React Server Component bundle. Unit tests
// run in plain Node, which is a server, so treat it as the no-op it is there.
vi.mock("server-only", () => ({}));
