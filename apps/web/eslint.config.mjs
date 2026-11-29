import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import { boundariesPlugin } from "./eslint-boundaries.mjs";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // The planned package boundaries (core/shared, core, site, admin, entry points): see
  // eslint-boundaries.mjs. `root` is this folder, so packages/ui and plugins/*, which reuse this
  // config, fall outside every zone and are skipped.
  {
    files: ["src/**/*.{ts,tsx}", "scripts/**/*.ts"],
    plugins: { "pet-adopt": boundariesPlugin },
    rules: { "pet-adopt/boundaries": ["error", { root: import.meta.dirname }] },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^(_|ignore)",
        },
      ],
    },
  },
  // .remember: a Claude Code plugin's scratch files (git-ignored by its own .gitignore).
  globalIgnores([".next/**", "node_modules/**", ".remember/**"]),
]);
