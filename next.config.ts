import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  experimental: {
    // forbidden() in a page or a Server Action below its role (src/lib/auth.ts).
    authInterrupts: true,
    serverActions: {
      // A request's recordings upload through a Server Action; the default is 1 MB.
      // Vercel caps request bodies at 4.5 MB whatever this says (and has no ffmpeg).
      bodySizeLimit: "50mb",
    },
    // src/proxy.ts buffers every request body, 10 MB by default, and cuts a longer one
    // short, so an upload near its file's cap failed with a bare 500 instead of the
    // action's message. Buffer as much as a Server Action may take.
    proxyClientMaxBodySize: "50mb",
  },
  partialPrefetching: true,
  // PGlite loads its WebAssembly from its own files at run time; bundled, it cannot
  // find them (readFile gets a URL it rejects). Load it with Node's require instead.
  serverExternalPackages: [
    "@electric-sql/pglite",
    "@electric-sql/pglite-pgvector",
    // DuckDB is a native addon, loaded from its platform package at run time.
    "@duckdb/node-api",
  ],
  // The served customer's files are read at run time by a path CUSTOMER names
  // (src/lib/customer.ts), and the product's rules by path (src/lib/rules.ts), which the
  // trace can't follow: ship every customer's files and the rules.
  outputFileTracingIncludes: {
    "/*": ["./content/customers/**/*", "./content/rules.rules"],
  },
  // Settings moved under /admin; send old links and bookmarks there.
  redirects() {
    return [
      { source: "/settings", destination: "/admin/settings", permanent: true },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
