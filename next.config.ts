import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // PGlite loads its WebAssembly from its own files at run time; bundled, it cannot
  // find them (readFile gets a URL it rejects). Load it with Node's require instead.
  serverExternalPackages: [
    "@electric-sql/pglite",
    "@electric-sql/pglite-pgvector",
  ],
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
