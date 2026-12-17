import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    projects: [
      {
        // Fast tests of modules in isolation, colocated with the code.
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.{ts,tsx}"],
          // Live tests call paid APIs; only `pnpm test:live` runs them. The video tests
          // need ffmpeg; CI runs them in a job of their own, so its main job sets
          // SKIP_VIDEO_TESTS and leaves them out.
          exclude: [
            ...configDefaults.exclude,
            "src/**/*.live.test.ts",
            ...(process.env.SKIP_VIDEO_TESTS ? ["src/lib/video.test.ts"] : []),
          ],
          // Worker threads, not a child process per file: half the CPU, and every
          // file still gets its own module graph and database.
          pool: "threads",
          globalSetup: ["./vitest.global-setup.ts"],
          setupFiles: ["./vitest.setup.ts"],
          // A throwaway in-memory database per test run, never .data/pg or a server.
          env: { DATABASE_URL: "memory://" },
        },
      },
      {
        // The agent CLIs' configurations, kept in step (`pnpm test scripts`).
        extends: true,
        test: { name: "scripts", include: ["scripts/**/*.test.ts"] },
      },
      {
        // Black-box tests against the production build (run `pnpm build` first).
        extends: true,
        test: {
          name: "e2e",
          include: ["e2e/**/*.test.ts"],
          globalSetup: ["./e2e/global-setup.ts"],
          // Every file talks to one server and its request database, so run the
          // files one at a time: a test that counts or lists requests sees only its own.
          fileParallelism: false,
        },
      },
    ],
  },
});
