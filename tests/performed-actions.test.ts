import { describe, expect, test } from "vitest";

import { storageKeyForAccount } from "../src/lib/performed-actions";

describe("performed-actions", () => {
  test("creates a versioned storage key for the exact HN account", () => {
    expect(storageKeyForAccount("Pg/Test")).toBe(
      "hnHelperPerformedActions:v2:account:Pg%2FTest"
    );
  });
});
