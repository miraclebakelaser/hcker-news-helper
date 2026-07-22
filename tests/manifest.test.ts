import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, test } from "vitest";

const rootDir = path.resolve(import.meta.dirname, "..");

type ExtensionManifest = {
  action?: {
    default_title?: string;
  };
  background?: {
    scripts?: string[];
    service_worker?: string;
  };
  browser_specific_settings?: {
    gecko?: {
      data_collection_permissions?: {
        required?: string[];
      };
      id?: string;
    };
  };
  content_scripts?: Array<{
    css?: string[];
    js: string[];
    matches: string[];
    run_at?: string;
  }>;
  host_permissions?: string[];
  manifest_version: number;
  permissions?: string[];
};
type ContentScript = NonNullable<ExtensionManifest["content_scripts"]>[number];

function runWxt(args: string[]) {
  execFileSync("bunx", ["wxt", ...args], {
    cwd: rootDir,
    env: {
      ...process.env,
      TMPDIR: path.resolve(rootDir, ".tmp"),
    },
    stdio: "ignore",
  });
}

function readManifest(manifestPath: string): ExtensionManifest {
  return JSON.parse(readFileSync(path.resolve(rootDir, manifestPath), "utf8"));
}

function findContentScriptByMatch(
  manifest: ExtensionManifest,
  match: string
): ContentScript | undefined {
  return manifest.content_scripts?.find((script) =>
    script.matches.includes(match)
  );
}

function requireContentScriptByMatch(
  manifest: ExtensionManifest,
  match: string
): ContentScript {
  const script = findContentScriptByMatch(manifest, match);
  expect(script).toBeDefined();
  return script as ContentScript;
}

describe("WXT generated manifests", () => {
  beforeAll(() => {
    runWxt(["build"]);
    runWxt(["zip", "-b", "firefox", "--mv3"]);
    runWxt(["build", "--mode", "development"]);
  });

  test("keeps the production Chrome manifest scoped to production hcker.news", () => {
    const manifest = readManifest(".output/chrome-mv3/manifest.json");
    const hckerScript = requireContentScriptByMatch(
      manifest,
      "https://hcker.news/*"
    );

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).toEqual([
      "https://news.ycombinator.com/*",
    ]);
    expect(hckerScript).toMatchObject({
      matches: ["https://hcker.news/*"],
      run_at: "document_start",
    });
    expect(hckerScript.css).toEqual(["content-scripts/hcker.css"]);
    expect(hckerScript.js).toContain("content-scripts/hcker.js");
    expect(manifest.background?.service_worker).toBe("background.js");
    expect(manifest.action?.default_title).toBe(
      "Open this Hacker News page in hcker.news"
    );
  });

  test("adds localhost matches only to the development Chrome build", () => {
    const manifest = readManifest(".output/chrome-mv3-dev/manifest.json");
    const hckerScript = requireContentScriptByMatch(
      manifest,
      "https://hcker.news/*"
    );

    expect(hckerScript.matches).toEqual([
      "https://hcker.news/*",
      "http://localhost/*",
      "http://127.0.0.1/*",
    ]);
  });

  test("loads the Hacker News cookie bridge only on Hacker News", () => {
    const manifest = readManifest(".output/chrome-mv3/manifest.json");
    const hnScript = requireContentScriptByMatch(
      manifest,
      "https://news.ycombinator.com/*"
    );

    expect(hnScript).toMatchObject({
      matches: ["https://news.ycombinator.com/*"],
      run_at: "document_start",
    });
    expect(hnScript.js).toContain("content-scripts/hn.js");
  });

  test("generates Firefox MV3 output with Gecko metadata", () => {
    const manifest = readManifest(".output/firefox-mv3/manifest.json");

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(["storage"]);
    expect(manifest.host_permissions).toEqual([
      "https://news.ycombinator.com/*",
    ]);
    expect(manifest.background).toEqual({
      scripts: ["background.js"],
    });
    expect(manifest.action?.default_title).toBe(
      "Open this Hacker News page in hcker.news"
    );
    expect(manifest.browser_specific_settings?.gecko).toEqual({
      id: "hcker-news-helper@hcker.news",
      data_collection_permissions: {
        required: ["none"],
      },
    });
  });

  test("copies public icons into generated extension output", () => {
    expect(
      existsSync(path.resolve(rootDir, ".output/chrome-mv3/icons/icon-128.png"))
    ).toBe(true);
    expect(
      existsSync(
        path.resolve(rootDir, ".output/firefox-mv3/icons/icon-128.png")
      )
    ).toBe(true);
  });
});
