function createDateTimeFormat(lang: string) {
  const options: Intl.DateTimeFormatOptions = {
    dateStyle: "long",
    timeStyle: "short",
  };
  try {
    return new Intl.DateTimeFormat(lang, options);
  } catch {
    // Intl throws RangeError on structurally invalid language tags
    return new Intl.DateTimeFormat(undefined, options);
  }
}

export function formatDateTime(timestampSec: number, lang: string): string {
  return createDateTimeFormat(lang).format(timestampSec * 1000);
}

type TimeUnit = "millisecond" | "second" | "minute" | "hour";

/** `15, "minute", "uk"` → `15 хв`; `signed` also adds a plus to the number. */
export function formatTimeUnit(
  value: number,
  unit: TimeUnit,
  lang: string,
  signed = false,
): string {
  const options: Intl.NumberFormatOptions = {
    style: "unit",
    unit,
    unitDisplay: "short",
    signDisplay: signed ? "exceptZero" : "auto",
  };
  try {
    return new Intl.NumberFormat(lang, options).format(value);
  } catch {
    return new Intl.NumberFormat(undefined, options).format(value);
  }
}
