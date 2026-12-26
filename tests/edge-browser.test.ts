import { afterEach, describe, expect, test, vi } from "vitest";
import {
  isChromeWithoutEdgeVoices,
  isEdgeBrowser,
} from "../src/utils/edgeBrowser";

const CHROME = "Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36";
const EDGE = `${CHROME} Edg/159.0.0.0`;
const FIREFOX = "Mozilla/5.0 Gecko/20100101 Firefox/150.0";

function stubPage(userAgent: string, browserFromBridge: string | null = null) {
  vi.stubGlobal("navigator", { userAgent });
  vi.stubGlobal("document", {
    documentElement: {
      getAttribute: (name: string) =>
        name === "data-vot-browser" ? browserFromBridge : null,
    },
  });
}

describe("the real browser behind the user agent", () => {
  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ["Edge", EDGE, null, true, false],
    ["Edge that calls itself Chrome on YouTube", CHROME, "edge", true, false],
    ["Chrome", CHROME, null, false, true],
    ["Firefox", FIREFOX, null, false, false],
  ])("%s", (_name, userAgent, browserFromBridge, edge, withoutEdgeVoices) => {
    stubPage(userAgent, browserFromBridge);
    expect(isEdgeBrowser()).toBe(edge);
    expect(isChromeWithoutEdgeVoices()).toBe(withoutEdgeVoices);
  });

  test("a scope without a page does not fail", () => {
    vi.stubGlobal("navigator", undefined);
    vi.stubGlobal("document", undefined);
    expect(isEdgeBrowser()).toBe(false);
  });
});
