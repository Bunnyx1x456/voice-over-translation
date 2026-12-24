import { afterEach, beforeEach, expect, test, vi } from "vitest";

const pageFetch = vi.fn(async () => new Response("page"));
const extensionRequest = vi.fn(
  (details: { onload: (response: unknown) => void }) => {
    details.onload({
      status: 200,
      statusText: "OK",
      responseHeaders: "",
      response: new Blob(["extension"]),
    });
    return { abort: () => undefined };
  },
);

beforeEach(() => {
  vi.resetModules();
  pageFetch.mockClear();
  extensionRequest.mockClear();
  vi.stubGlobal("fetch", pageFetch);
  vi.stubGlobal("GM_xmlhttpRequest", extensionRequest);
});

afterEach(() => vi.unstubAllGlobals());

test.each([
  "https://translate.googleapis.com/translate_a/t",
  "https://edge.microsoft.com/translate/translatetext",
  "https://api.mymemory.translated.net/get",
])("requests %s through the extension", async (url) => {
  const { GM_fetch } = await import("../src/utils/gm");
  const response = await GM_fetch(url);

  expect(await response.text()).toBe("extension");
  expect(pageFetch).not.toHaveBeenCalled();
});

test("keeps ordinary hosts on the page fetch", async () => {
  const { GM_fetch } = await import("../src/utils/gm");
  await GM_fetch("https://edge.microsoft.com.example.org/");

  expect(pageFetch).toHaveBeenCalledOnce();
  expect(extensionRequest).not.toHaveBeenCalled();
});
