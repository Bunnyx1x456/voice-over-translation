import { describe, expect, test } from "vitest";
import { clamp } from "../src/utils/number.ts";

describe("clamp", () => {
  test("clamps finite and infinite values into bounds", () => {
    expect(clamp(0.5, 0, 1)).toBe(0.5);
    expect(clamp(-3, 0, 1)).toBe(0);
    expect(clamp(3, 0, 1)).toBe(1);
    expect(clamp(Number.NEGATIVE_INFINITY, 0, 1)).toBe(0);
    expect(clamp(Number.POSITIVE_INFINITY, 0, 1)).toBe(1);
  });

  test("returns min for NaN and reversed bounds", () => {
    expect(clamp(Number.NaN, 0, 1)).toBe(0);
    expect(clamp(5, 10, 2)).toBe(10);
  });

  test("uses 0..100 defaults", () => {
    expect(clamp(150)).toBe(100);
    expect(clamp(-1)).toBe(0);
  });
});

