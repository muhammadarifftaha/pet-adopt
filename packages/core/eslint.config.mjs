// Lints this package with the workspace's rules (@pet-adopt/eslint-config), boundaries included.
// Packages are not Next.js apps: the rule that looks for a `pages` folder is off.
import base from "@pet-adopt/eslint-config";

const config = [...base, { rules: { "@next/next/no-html-link-for-pages": "off" } }];

export default config;
