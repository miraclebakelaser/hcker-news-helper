import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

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
  extends: [core],
  ignorePatterns: [...core.ignorePatterns, ...projectIgnores],
  rules: {
    curly: "off",
    eqeqeq: "off",
    "func-style": "off",
    "jsdoc/require-param-description": "off",
    "jsdoc/require-returns-description": "off",
    "no-eq-null": "off",
    "no-inline-comments": "off",
    "prefer-destructuring": "off",
    "promise/avoid-new": "off",
    "promise/prefer-await-to-callbacks": "off",
    "promise/prefer-await-to-then": "off",
    "require-await": "off",
    "require-unicode-regexp": "off",
    "sort-keys": "off",
    "typescript/array-type": "off",
    "typescript/consistent-type-definitions": "off",
    "typescript/no-invalid-void-type": "off",
    "unicorn/no-array-sort": "off",
    "unicorn/no-object-as-default-parameter": "off",
    "unicorn/prefer-dom-node-append": "off",
    "unicorn/prefer-dom-node-dataset": "off",
    "unicorn/prefer-import-meta-properties": "off",
    "unicorn/prefer-query-selector": "off",
    "unicorn/prefer-string-replace-all": "off",
    "unicorn/text-encoding-identifier-case": "off",
  },
  overrides: [
    {
      env: {
        serviceworker: true,
        webextensions: true,
      },
      files: ["src/entrypoints/**/*.ts", "src/lib/**/*.ts"],
      rules: {
        "no-implicit-globals": "off",
      },
    },
    {
      env: {
        node: true,
      },
      files: ["*.config.*", "scripts/**/*.ts"],
    },
    {
      env: {
        browser: true,
        node: true,
      },
      files: ["tests/**/*.ts", "vitest.config.ts"],
    },
  ],
});
