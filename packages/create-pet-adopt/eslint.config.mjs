// Lints this package with the app's rules (apps/web/eslint.config.mjs), so the whole workspace
// follows one set. It is not a Next.js app: the rule that looks for a `pages` folder is off.
// template/ is built from the repository when the package is packed; its files are linted where
// they come from, and again in a created site.
import { globalIgnores } from "eslint/config";

import app from "../../apps/web/eslint.config.mjs";

const config = [
  ...app,
  { rules: { "@next/next/no-html-link-for-pages": "off" } },
  globalIgnores(["template/**"]),
];

export default config;
