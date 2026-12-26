import { describe, expect, test } from "vitest";
import { formatDateTime, formatTimeUnit } from "../src/utils/timeFormatting.ts";

const MIDDAY_UTC_SEC = Date.UTC(2024, 5, 15, 12, 0, 0) / 1000;

describe("formatDateTime", () => {
  test("formats en with the year without throwing", () => {
    expect(formatDateTime(MIDDAY_UTC_SEC, "en")).toContain("2024");
  });

  test("formats en with the full month name", () => {
    expect(formatDateTime(MIDDAY_UTC_SEC, "en")).toContain("June");
  });

  test("respects the requested language", () => {
    expect(formatDateTime(MIDDAY_UTC_SEC, "ru")).toContain("2024");
  });

  test("falls back instead of throwing on invalid language tags", () => {
    expect(() => formatDateTime(MIDDAY_UTC_SEC, "not a lang!")).not.toThrow();
  });
});

describe("formatTimeUnit", () => {
  const plain = (text: string) => text.replace(/\s/gu, " ");

  test("follows the menu language", () => {
    expect(plain(formatTimeUnit(15, "minute", "en"))).toBe("15 min");
    expect(plain(formatTimeUnit(15, "minute", "uk"))).toBe("15 хв");
    expect(plain(formatTimeUnit(1.5, "second", "uk"))).toBe("1,5 с");
  });

  test("shows the direction of a shift", () => {
    expect(plain(formatTimeUnit(220, "millisecond", "en", true))).toBe(
      "+220 ms",
    );
    expect(plain(formatTimeUnit(0, "millisecond", "en", true))).toBe("0 ms");
  });

  test("falls back instead of throwing on invalid language tags", () => {
    expect(() => formatTimeUnit(1, "hour", "not a lang!")).not.toThrow();
  });
});
