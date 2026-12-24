import { describe, expect, test } from "vitest";
import { segmentText } from "../src/subtitles/segmenter";

const segmentWithIntl = (text: string, locale: string) =>
  Array.from(
    new Intl.Segmenter(locale, { granularity: "word" }).segment(text),
    ({ segment, index, isWordLike }) => ({
      text: segment,
      index,
      isWordLike: Boolean(isWordLike),
    }),
  );

describe("segmentText", () => {
  test.each([
    ["en", "So, the computer stores 1,000 values. OK?  Don't use foo_bar!"],
    ["en", "U.S. well-known C++ no.1 3.5 $5 10% [Music] ♪ >> a:b"],
    ["uk", "Об'єкт і п’ять значень, що зберігає пам'ять у 2023."],
    ["en", "caf e\u0301te\u0301 \u0301a zero\u200bwidth non\u00a0breaking"],
    ["en", " leading and trailing \n new line "],
    ["ja", "これは CS50 の講義です。 コンピュータ science"],
  ])("splits %s text exactly like Intl.Segmenter: %s", (locale, text) => {
    expect(segmentText(text, locale)).toEqual(segmentWithIntl(text, locale));
  });
});
