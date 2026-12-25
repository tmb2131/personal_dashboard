import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/app/_panels/**"],
    ignores: ["src/app/_panels/server-actions.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../actions", "@/app/actions"],
              allowTypeImports: true,
              message:
                "Import it from ./server-actions. Called directly, it takes the page down when there is no connection.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Local tooling / worktrees (avoid linting generated .next under .claude if someone runs eslint .)
    ".claude/**",
    "node_modules/**",
  ]),
]);

export default eslintConfig;
