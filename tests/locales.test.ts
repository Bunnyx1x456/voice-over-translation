import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { toFlatObj } from "../src/utils/utils";

const DIR = "src/localization/locales";
const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/gu, "\n");
const phrasesOf = (lang: string): Record<string, string> =>
  toFlatObj(JSON.parse(read(`${DIR}/${lang}.json`)));

const langs = readdirSync(DIR)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.slice(0, -".json".length));
const english = phrasesOf("en");
const placeholders = (text: string) => (text.match(/\{\d\}/gu) ?? []).sort();

/** «Стандартні голоси стандартні голоси», "Standardstimmenstandardstimmen". */
function isDoubled(text: string): boolean {
  const letters = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  const half = letters.length / 2;
  return (
    half >= 5 &&
    Number.isInteger(half) &&
    letters.slice(0, half) === letters.slice(half)
  );
}

describe.each(langs)("locale %s", (lang) => {
  const phrases = phrasesOf(lang);

  test("has the same phrases as English", () => {
    expect(Object.keys(phrases)).toEqual(Object.keys(english));
  });

  test("has clean texts", () => {
    const broken = Object.entries(phrases).filter(
      ([key, text]) =>
        !text ||
        text !== text.trim() ||
        /\s{2}|https?:|<|_/u.test(text) ||
        /yandex|яндекс/iu.test(text) ||
        isDoubled(text) ||
        placeholders(text).join() !== placeholders(english[key]).join(),
    );
    expect(broken).toEqual([]);
  });

  test("has an up-to-date hash", () => {
    const hashes = JSON.parse(read("src/localization/hashes.json"));
    expect(hashes[lang]).toBe(
      createHash("md5").update(read(`${DIR}/${lang}.json`)).digest("hex"),
    );
  });
});

test("notices doubled texts", () => {
  expect(isDoubled("Стандартні голоси стандартні голоси")).toBe(true);
  expect(isDoubled("Standardstimmenstandardstimmen")).toBe(true);
  expect(isDoubled("Стандартні голоси")).toBe(false);
});
