import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Mirrors the `@/*` path alias from tsconfig.json.
 *
 * Without it Vitest cannot resolve `@/…` imports, which forced tests to
 * `vi.mock` unrelated modules purely to stop resolution failing. Existing
 * mocks still take precedence — this only makes unmocked imports work.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    // next-auth imports "next/server", which Node by itself can't find: Next
    // doesn't list what it exports. Vite can, for the packages that it handles.
    server: { deps: { inline: ["next-auth"] } },
  },
});
