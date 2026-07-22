import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { defineConfig } from "wxt";

import { localMatches } from "./src/lib/sender-policy";

function readTrackedSourceFiles(root: string): string[] {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file && existsSync(path.join(root, file)))
    .sort();
}

function readArchiveFileEntries(zipPath: string): string[] {
  return execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" })
    .split(/\r?\n/u)
    .filter((entry) => entry && !entry.endsWith("/"))
    .sort();
}

function verifySourceArchive(root: string, zipPath: string): void {
  const trackedFiles = readTrackedSourceFiles(root);
  const archiveFiles = readArchiveFileEntries(zipPath);
  const matches =
    trackedFiles.length === archiveFiles.length &&
    trackedFiles.every((file, index) => file === archiveFiles[index]);
  if (matches) return;

  const trackedSet = new Set(trackedFiles);
  const archiveSet = new Set(archiveFiles);
  const missing = trackedFiles.filter((file) => !archiveSet.has(file));
  const unexpected = archiveFiles.filter((file) => !trackedSet.has(file));
  throw new Error(
    `Firefox source archive must match git ls-files exactly. Missing: ${missing.join(", ") || "none"}. Unexpected: ${unexpected.join(", ") || "none"}.`
  );
}

export default defineConfig({
  srcDir: "src",
  publicDir: "public",
  outDir: ".output",
  zip: {
    excludeSources: ["**/*"],
  },
  manifest: ({ browser }) => ({
    name: "hcker.news helper",
    description:
      "Use Hacker News actions from hcker.news, including votes, favorites, hides, flags, and replies.",
    icons: {
      "16": "icons/icon-16.png",
      "32": "icons/icon-32.png",
      "48": "icons/icon-48.png",
      "96": "icons/icon-96.png",
      "128": "icons/icon-128.png",
    },
    action: {
      default_title: "Open this Hacker News page in hcker.news",
    },
    permissions: ["storage"],
    host_permissions: ["https://news.ycombinator.com/*"],
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "hcker-news-helper@hcker.news",
              data_collection_permissions: {
                required: ["none"],
              },
            },
          },
        }
      : {}),
  }),
  hooks: {
    "zip:sources:start": (wxt) => {
      wxt.config.zip.includeSources = readTrackedSourceFiles(wxt.config.root);
    },
    "zip:sources:done": (wxt, zipPath) => {
      verifySourceArchive(wxt.config.root, zipPath);
    },
    "build:manifestGenerated": (wxt, manifest) => {
      if (wxt.config.mode !== "development") return;

      const contentScript = manifest.content_scripts?.find((script) =>
        script.matches?.includes("https://hcker.news/*")
      );
      if (!contentScript?.matches) {
        throw new Error("Expected a hcker.news content script in the manifest");
      }

      contentScript.matches = [
        ...new Set([...contentScript.matches, ...localMatches]),
      ];
    },
  },
});
