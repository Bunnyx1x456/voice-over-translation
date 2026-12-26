import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";

import {
  localizationProvider,
  resolveMenuLang,
} from "../src/localization/localizationProvider";
import { votStorage } from "../src/utils/storage";

const originalFetch = globalThis.fetch;
const originalLang = localizationProvider.lang;
const LANG = "ru";
const LOCALE_VERSION = globalThis.VOT_VERSION as string;
const PHRASES = JSON.stringify({ hello: "privet" });
let requestedUrls: string[] = [];

function stubFetch() {
  globalThis.fetch = (async (url: unknown) => {
    const href = String(url);
    requestedUrls.push(href);
    return href.includes("hashes.json")
      ? new Response(JSON.stringify({ [LANG]: "hash-ru" }))
      : new Response(PHRASES);
  }) as typeof fetch;
}

async function seedCache(cache: Record<string, string>) {
  await Promise.all(
    Object.entries(cache).map(([key, value]) =>
      votStorage.set(key as "localeVersion", value),
    ),
  );
}

beforeEach(async () => {
  requestedUrls = [];
  localizationProvider.lang = LANG;
  await localizationProvider.reset();
  stubFetch();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  localizationProvider.lang = originalLang;
});

afterAll(async () => {
  // init() with empty storage restores the provider's default language,
  // override and phrases; it must run while the in-memory storage is installed.
  await localizationProvider.reset();
  await localizationProvider.init();
});

describe("localizationProvider.checkUpdates", () => {
  test("fetches when version matches but phrases are empty", async () => {
    await seedCache({ localeVersion: LOCALE_VERSION, localeLang: LANG });

    expect(await localizationProvider.checkUpdates()).toBe("hash-ru");
    expect(requestedUrls).toHaveLength(1);
  });

  test("fetches when version matches but cached language differs", async () => {
    await seedCache({
      localeVersion: LOCALE_VERSION,
      localeLang: "de",
      localePhrases: PHRASES,
    });

    expect(await localizationProvider.checkUpdates()).toBe("hash-ru");
    expect(requestedUrls).toHaveLength(1);
  });

  test("skips the network when version, language and phrases match", async () => {
    await seedCache({
      localeVersion: LOCALE_VERSION,
      localeLang: LANG,
      localePhrases: PHRASES,
    });

    expect(await localizationProvider.checkUpdates()).toBe(false);
    expect(requestedUrls).toHaveLength(0);
  });

  test("does not treat an equal hash as up to date without phrases", async () => {
    await seedCache({ localeHash: "hash-ru", localeLang: LANG });

    expect(await localizationProvider.checkUpdates()).toBe("hash-ru");
  });
});

describe("menu language", () => {
  test("is the browser language until the user picks another one", async () => {
    await votStorage.delete("localeLangOverride");
    await localizationProvider.init();
    expect(localizationProvider.langOverride).toBe("auto");
    expect(localizationProvider.lang).toBe(resolveMenuLang(navigator.language));
  });

  test.each([
    ["uk-UA", "uk"],
    ["pl", "pl"],
    ["zh_TW", "zh"],
    // No such menu translation: "fil" must not turn into Finnish
    ["fil-PH", "en"],
    ["he-IL", "en"],
    ["", "en"],
    [undefined, "en"],
  ])("browser language %s gives %s", (browserLang, expected) => {
    const available = ["auto", "en", "uk", "fi", "pl", "zh"];
    expect(resolveMenuLang(browserLang, available)).toBe(expected);
  });

  test("keeps the picked language", async () => {
    await votStorage.set("localeLangOverride", "uk");
    await localizationProvider.init();
    expect(localizationProvider.lang).toBe("uk");
    expect(localizationProvider.get("VOTSettings")).toBe("Налаштування");
    await votStorage.delete("localeLangOverride");
    await localizationProvider.init();
  });

  test("does not download the languages shipped with the build", async () => {
    for (const lang of ["en", "uk"]) {
      localizationProvider.lang = lang;
      await localizationProvider.update(true);
    }
    expect(requestedUrls).toHaveLength(0);
  });
});

describe("localizationProvider.get", () => {
  const FORK_PHRASE = "VOTTtsMaxSpeed";

  test("uses bundled Ukrainian phrases missing from the downloaded locale", () => {
    localizationProvider.lang = "uk";
    localizationProvider.setLocaleFromJsonString(PHRASES);

    expect(localizationProvider.get(FORK_PHRASE)).toMatch(/швидкість голосу/u);
  });

  test("keeps the bundled Ukrainian phrases over the downloaded ones", () => {
    localizationProvider.lang = "uk";
    localizationProvider.setLocaleFromJsonString(
      JSON.stringify({
        VOTSettings: "Настройка",
        VOTStandardVoicesTitle: "Стандартні голоси стандартні голоси",
      }),
    );

    expect(localizationProvider.get("VOTSettings")).toBe("Налаштування");
    expect(localizationProvider.get("VOTStandardVoicesTitle")).toBe(
      "Стандартні голоси",
    );
  });

  test("prefers the downloaded phrase for other languages", () => {
    localizationProvider.lang = "pl";
    localizationProvider.setLocaleFromJsonString(
      JSON.stringify({ [FORK_PHRASE]: "downloaded" }),
    );

    expect(localizationProvider.get(FORK_PHRASE)).toBe("downloaded");
  });

  test("falls back to English for other languages", () => {
    localizationProvider.lang = "pl";
    localizationProvider.setLocaleFromJsonString(PHRASES);

    expect(localizationProvider.get(FORK_PHRASE)).toBe(
      localizationProvider.getDefault(FORK_PHRASE),
    );
  });
});

describe("localizationProvider.hasUsableCache", () => {
  test("is false when phrases are empty", async () => {
    await seedCache({ localeLang: LANG, localePhrases: "  " });

    expect(await localizationProvider.hasUsableCache()).toBe(false);
  });

  test("is false when the cached language differs", async () => {
    await seedCache({ localeLang: "de", localePhrases: PHRASES });

    expect(await localizationProvider.hasUsableCache()).toBe(false);
  });

  test("is true when language and phrases match", async () => {
    await seedCache({ localeLang: LANG, localePhrases: PHRASES });

    expect(await localizationProvider.hasUsableCache()).toBe(true);
  });
});

describe("localizationProvider.update", () => {
  test("downloads the locale when the cache has no phrases", async () => {
    await seedCache({ localeVersion: LOCALE_VERSION, localeLang: LANG });

    await localizationProvider.update();

    expect(requestedUrls.some((url) => url.includes("/ru.json"))).toBe(true);
    expect(await votStorage.get("localePhrases", "")).toBe(PHRASES);
  });
});
