import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

const projectIgnores = [
  "release/**",
  ".wxt/**",
  ".output/**",
  ".safari-desktop-extension/**",
  ".safari-ios-extension/**",
  ".tmp/**",
  "test-results/**",
];

export default defineConfig({
  ...ultracite,
  ignorePatterns: [...ultracite.ignorePatterns, ...projectIgnores],
});
