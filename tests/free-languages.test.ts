import { availableLangs } from "@vot.js/shared/consts";
import { expect, test, vi } from "vitest";
import {
  FREE_AVAILABLE_SOURCE_LANGS,
  FREE_AVAILABLE_TTS,
  sanitizeTargetLang,
} from "../src/utils/localization";

vi.mock("#utils/gm.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/gm")>()),
  GM_fetch: vi.fn(async () => new Response(new Uint8Array(100).fill(7))),
}));

test("vot.js helpers keep the detected language of every supported source", () => {
  expect(availableLangs).toEqual(
    expect.arrayContaining([...FREE_AVAILABLE_SOURCE_LANGS]),
  );
  expect(new Set(availableLangs).size).toBe(availableLangs.length);
});

test("Russian is a source language only", () => {
  expect(FREE_AVAILABLE_TTS).not.toContain("ru");
  expect(sanitizeTargetLang("ru")).toBe("uk");
  expect(sanitizeTargetLang("ru-RU", "ru")).toBe("uk");
});

test("Google voice joins the audio of phrases longer than one request", async () => {
  const { synthesizeChromeGoogleAudio } = await import(
    "../src/modules/freePipeline/freeTts"
  );
  const phrase = "Комп'ютер зберігає це значення в пам'яті. ".repeat(10);
  const audio = await synthesizeChromeGoogleAudio(phrase, "uk");

  expect(audio?.byteLength).toBeGreaterThanOrEqual(300);
  expect(audio?.every((byte) => byte === 7)).toBe(true);
});
