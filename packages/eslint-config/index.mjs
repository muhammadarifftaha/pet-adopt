// The lint rules of the whole workspace: Next's rules, the package boundaries (boundaries.mjs) and
// the unused-variable settings. A package's eslint.config.mjs spreads this and adds what differs
// (packages are not Next.js apps, so they switch off the rule that looks for a `pages` folder).
import path from "node:path";

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import { boundariesPlugin } from "./boundaries.mjs";

// The repository root: boundaries.mjs places a file by its path from here (packages/core/src/...).
const root = path.resolve(import.meta.dirname, "../..");

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // The package boundaries (core/shared, core, site, admin, entry points): see boundaries.mjs. Files
  // outside the engine's packages and apps/web (packages/ui, the SDK, plugins) are in no zone and skipped.
  {
    files: ["src/**/*.{ts,tsx}", "scripts/**/*.ts", "glue/**/*.ts", "*.ts"],
    plugins: { "pet-adopt": boundariesPlugin },
    rules: { "pet-adopt/boundaries": ["error", { root }] },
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
  globalIgnores([".next/**", "node_modules/**", ".remember/**", "dist/**"]),
]);
