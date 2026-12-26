import { beforeEach, describe, expect, test } from "vitest";
import { isYouTubeShorts } from "../src/core/hostPolicies";
import { updateConfig, votStorage } from "../src/utils/storage";

describe("isYouTubeShorts", () => {
  test.each([
    ["youtube", "/shorts/PiwlqQCiPJQ", true],
    ["youtube", "/watch", false],
    ["youtube", "/@TEDEd/shorts", false],
    ["vimeo", "/shorts/123", false],
  ])("%s %s → %s", (host, pathname, expected) => {
    expect(isYouTubeShorts(host, pathname)).toBe(expected);
  });
});

describe("the setting for Shorts", () => {
  beforeEach(async () => {
    await votStorage.deleteRaw("autoTranslateShorts");
  });

  test.each([true, false])(
    "starts with the value of the common setting: %s",
    async (autoTranslate) => {
      const data = { compatVersion: "2026-12-25", autoTranslate };
      const updated = await updateConfig<Record<string, unknown>>(data);
      expect(updated.autoTranslateShorts).toBe(autoTranslate);
      expect(await votStorage.get("autoTranslateShorts")).toBe(autoTranslate);
    },
  );

  test("keeps the choice of the user", async () => {
    await votStorage.set("autoTranslateShorts", false);
    const updated = await updateConfig<Record<string, unknown>>({
      compatVersion: "",
      autoTranslate: true,
      autoTranslateShorts: false,
    });
    expect(updated.autoTranslateShorts).toBe(false);
  });
});
