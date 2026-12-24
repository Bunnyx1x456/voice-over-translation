import type { BaseProviderType } from "@toil/translate/types";
import { toErrorMessage } from "#utils/errors.ts";
import { GM_fetch } from "#utils/gm.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { votStorage } from "#utils/storage.ts";
import {
  DEFAULT_DETECT_SERVICE,
  DEFAULT_TRANSLATION_SERVICE,
  DETECT_RUST_SERVER_URL,
  DETECT_SERVICES,
  FOSWLY_TRANSLATE_URL,
  GOOGLE_GTX_TRANSLATE_URL,
  MSEDGE_AUTH_URL,
  MSEDGE_TRANSLATE_URL,
  MYMEMORY_TRANSLATE_URL,
  TRANSLATE_TEXT_SERVICES,
} from "./consts";
import type { FOSWLYErrorResponse, TranslateTextService } from "./types";

const SETTINGS_CACHE_TTL_MS = 5_000;
const IMMUTABLE_LOOKUP_CACHE_TTL_MS = Number.MAX_SAFE_INTEGER;
const EDGE_TOKEN_TTL_MS = 8 * 60 * 1000;

let cachedEdgeToken: string | null = null;
let cachedEdgeTokenAt = 0;

function createCachedSetting<T extends string>(
  key: "translationService" | "detectService",
  allowed: readonly T[],
  fallback: T,
) {
  let value: T | null = null;
  let cachedAt = 0;

  return async (): Promise<T> => {
    const now = Date.now();
    if (value && now - cachedAt < SETTINGS_CACHE_TTL_MS) {
      return value;
    }

    const stored = await votStorage.get(key, fallback);
    value = allowed.includes(stored as T) ? (stored as T) : fallback;
    cachedAt = now;
    return value;
  };
}

const getTranslationService = createCachedSetting(
  "translationService",
  TRANSLATE_TEXT_SERVICES,
  DEFAULT_TRANSLATION_SERVICE,
);
const getDetectService = createCachedSetting(
  "detectService",
  DETECT_SERVICES,
  DEFAULT_DETECT_SERVICE,
);

const isFOSWLYError = <T extends object>(
  data: T | FOSWLYErrorResponse,
): data is FOSWLYErrorResponse => {
  return Object.hasOwn(data, "error");
};

/**
 * Безкоштовний Google Translate GTX API (Chrome) без ключів та оплати
 */
const GoogleFreeTranslateAPI = {
  async translateSingle(
    text: string,
    fromLang: string,
    toLang: string,
  ): Promise<string | undefined> {
    if (!text.trim()) return text;
    try {
      const sl = !fromLang || fromLang === "auto" ? "auto" : fromLang;
      const tl = sanitizeTargetLang(toLang, "uk");
      const params = new URLSearchParams({
        client: "gtx",
        sl,
        tl,
        dt: "t",
        q: text,
      });
      const res = await GM_fetch(
        `${GOOGLE_GTX_TRANSLATE_URL}?${params.toString()}`,
        {
          timeout: 5000,
          responseCache: {
            ttlMs: IMMUTABLE_LOOKUP_CACHE_TTL_MS,
            cacheName: "vot-google-gtx-v1",
            allowStaleOnError: true,
          },
        },
      );
      if (!res.ok) return undefined;
      const data = await res.json();
      if (!Array.isArray(data) || !Array.isArray(data[0])) return undefined;
      const translated = data[0]
        .map((part: unknown) => (Array.isArray(part) ? String(part[0] ?? "") : ""))
        .join("");
      return translated || undefined;
    } catch (err) {
      logger.warn("[GoogleFreeTranslateAPI] failed:", toErrorMessage(err));
      return undefined;
    }
  },

  async translateBatch(
    texts: string[],
    fromLang: string,
    toLang: string,
  ): Promise<string[] | undefined> {
    if (!texts.length) return [];
    const SEPARATOR = "\n ||| \n";
    const CHUNK_CHAR_LIMIT = 3600;
    const results: string[] = [];
    let batch: string[] = [];
    let batchLen = 0;

    const flushBatch = async (items: string[]): Promise<boolean> => {
      if (!items.length) return true;
      const joined = items.join(SEPARATOR);
      const translatedJoined = await this.translateSingle(
        joined,
        fromLang,
        toLang,
      );
      if (!translatedJoined) return false;
      const parts = translatedJoined.split(/\n?\s*\|\|\|\s*\n?/u);
      if (parts.length === items.length) {
        results.push(...parts.map((p) => p.trim()));
        return true;
      }
      // Fallback: translate item-by-item if separator count changed
      const singleTranslated = await Promise.all(
        items.map(
          async (item) =>
            (await this.translateSingle(item, fromLang, toLang)) ?? item,
        ),
      );
      results.push(...singleTranslated);
      return true;
    };

    for (const item of texts) {
      if (batch.length > 0 && batchLen + item.length > CHUNK_CHAR_LIMIT) {
        const ok = await flushBatch(batch);
        if (!ok) return undefined;
        batch = [];
        batchLen = 0;
      }
      batch.push(item);
      batchLen += item.length + SEPARATOR.length;
    }

    if (batch.length > 0) {
      const ok = await flushBatch(batch);
      if (!ok) return undefined;
    }

    return results;
  },

  async detect(text: string): Promise<string | undefined> {
    if (!text.trim()) return undefined;
    try {
      const params = new URLSearchParams({
        client: "gtx",
        sl: "auto",
        tl: "uk",
        dt: "t",
        q: text.slice(0, 350),
      });
      const res = await GM_fetch(
        `${GOOGLE_GTX_TRANSLATE_URL}?${params.toString()}`,
        {
          timeout: 4000,
        },
      );
      if (!res.ok) return undefined;
      const data = await res.json();
      if (Array.isArray(data) && typeof data[2] === "string" && data[2]) {
        return data[2].toLowerCase().split(/[-_]/)[0];
      }
      return undefined;
    } catch {
      return undefined;
    }
  },
};

/**
 * Безкоштовний Microsoft Edge Translator API без платного ключа
 */
const DirectEdgeTranslateAPI = {
  async getToken(): Promise<string | undefined> {
    const now = Date.now();
    if (cachedEdgeToken && now - cachedEdgeTokenAt < EDGE_TOKEN_TTL_MS) {
      return cachedEdgeToken;
    }
    try {
      const res = await GM_fetch(MSEDGE_AUTH_URL, {
        method: "GET",
        timeout: 4000,
      });
      if (!res.ok) return undefined;
      const token = (await res.text()).trim();
      if (!token) return undefined;
      cachedEdgeToken = token;
      cachedEdgeTokenAt = now;
      return token;
    } catch {
      return undefined;
    }
  },

  async translateBatch(
    texts: string[],
    fromLang: string,
    toLang: string,
  ): Promise<string[] | undefined> {
    if (!texts.length) return [];
    const token = await this.getToken();
    if (!token) return undefined;
    try {
      const tl = sanitizeTargetLang(toLang, "uk");
      const params = new URLSearchParams({
        "api-version": "3.0",
        to: tl,
      });
      if (fromLang && fromLang !== "auto") {
        params.set("from", fromLang);
      }

      const CHUNK_SIZE = 50;
      const out: string[] = [];
      for (let i = 0; i < texts.length; i += CHUNK_SIZE) {
        const slice = texts.slice(i, i + CHUNK_SIZE);
        const body = JSON.stringify(slice.map((t) => ({ Text: t })));
        const res = await GM_fetch(
          `${MSEDGE_TRANSLATE_URL}?${params.toString()}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body,
            timeout: 6000,
          },
        );
        if (!res.ok) return undefined;
        const json = await res.json();
        if (!Array.isArray(json)) return undefined;
        for (const item of json) {
          const translatedText = item?.translations?.[0]?.text;
          if (typeof translatedText !== "string") return undefined;
          out.push(translatedText);
        }
      }
      return out;
    } catch {
      return undefined;
    }
  },
};

/**
 * Безкоштовний MyMemory API як додатковий fallback
 */
const MyMemoryFreeAPI = {
  async translateSingle(
    text: string,
    fromLang: string,
    toLang: string,
  ): Promise<string | undefined> {
    if (!text.trim()) return text;
    try {
      const sl = !fromLang || fromLang === "auto" ? "en" : fromLang;
      const tl = sanitizeTargetLang(toLang, "uk");
      const params = new URLSearchParams({
        q: text.slice(0, 480),
        langpair: `${sl}|${tl}`,
      });
      const res = await GM_fetch(
        `${MYMEMORY_TRANSLATE_URL}?${params.toString()}`,
        { timeout: 4500 },
      );
      if (!res.ok) return undefined;
      const data = await res.json();
      const translated = data?.responseData?.translatedText;
      return typeof translated === "string" && translated.trim()
        ? translated
        : undefined;
    } catch {
      return undefined;
    }
  },
};

const FOSWLYTranslateAPI = new (class {
  async request<T extends object>(
    path: string,
    opts: Record<string, unknown> = {},
  ) {
    try {
      const res = await GM_fetch(`${FOSWLY_TRANSLATE_URL}${path}`, {
        timeout: 3000,
        responseCache: {
          ttlMs: IMMUTABLE_LOOKUP_CACHE_TTL_MS,
          cacheName: "vot-foswly-api-v1",
          allowStaleOnError: true,
        },
        ...opts,
      });

      const data = (await res.json()) as T | FOSWLYErrorResponse;
      if (isFOSWLYError<T>(data)) {
        throw new Error(data.error);
      }

      return data;
    } catch (error) {
      logger.error(
        `Failed to get data from FOSWLY Translate API, because ${toErrorMessage(
          error,
        )}`,
      );
      return undefined;
    }
  }

  async translateMultiple(
    text: string[],
    lang: string,
    service: TranslateTextService,
  ) {
    const result = await this.request<BaseProviderType.TranslationResponse>(
      "/translate",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text,
          lang,
          service,
        }),
      },
    );

    return result ? result.translations : undefined;
  }

  async translate(text: string, lang: string, service: TranslateTextService) {
    const result = await this.request<BaseProviderType.TranslationResponse>(
      `/translate?${new URLSearchParams({
        text,
        lang,
        service,
      })}`,
    );

    return result ? result.translations[0] : undefined;
  }

  async detect(text: string, service: TranslateTextService) {
    const result = await this.request<BaseProviderType.DetectResponse>(
      `/detect?${new URLSearchParams({
        text,
        service,
      })}`,
    );

    return result ? result.lang : undefined;
  }
})();

const RustServerAPI = {
  async detect(text: string) {
    try {
      const response = await GM_fetch(DETECT_RUST_SERVER_URL, {
        method: "POST",
        body: text,
        timeout: 3000,
        responseCache: {
          ttlMs: IMMUTABLE_LOOKUP_CACHE_TTL_MS,
          cacheName: "vot-rust-detect-v1",
          allowStaleOnError: true,
        },
      });

      return await response.text();
    } catch (error) {
      logger.error(
        `Error getting lang from text, because ${toErrorMessage(error)}`,
      );
      return undefined;
    }
  },
};

/**
 * Безкоштовний переклад тексту з двостороннім fallback (Google Chrome GTX <-> Microsoft Edge <-> FOSWLY <-> MyMemory).
 * Жодного перекладу на російську мову ('ru') не виконується — будь-який запит з toLang='ru' автоматично перенаправляється на 'uk'.
 */
export async function translate(
  text: string | string[],
  fromLang = "",
  toLang = "uk",
) {
  const safeToLang = sanitizeTargetLang(toLang, "uk");
  const normalizedFrom = fromLang ? fromLang.toLowerCase().split(/[-_]/)[0] : "";

  if (normalizedFrom && safeToLang && normalizedFrom === safeToLang) {
    return text;
  }

  const service = await getTranslationService();
  const langPair =
    normalizedFrom && normalizedFrom !== "auto" && safeToLang
      ? `${normalizedFrom}-${safeToLang}`
      : safeToLang;

  if (Array.isArray(text)) {
    if (service === "msedge") {
      const edgeDirect = await DirectEdgeTranslateAPI.translateBatch(
        text,
        normalizedFrom,
        safeToLang,
      );
      if (edgeDirect && edgeDirect.length === text.length) return edgeDirect;

      const googleFallback = await GoogleFreeTranslateAPI.translateBatch(
        text,
        normalizedFrom,
        safeToLang,
      );
      if (googleFallback && googleFallback.length === text.length) {
        return googleFallback;
      }

      const foswly = await FOSWLYTranslateAPI.translateMultiple(
        text,
        langPair,
        "msedge",
      );
      if (foswly && foswly.length === text.length) return foswly;
    } else {
      const googleRes = await GoogleFreeTranslateAPI.translateBatch(
        text,
        normalizedFrom,
        safeToLang,
      );
      if (googleRes && googleRes.length === text.length) return googleRes;

      const edgeFallback = await DirectEdgeTranslateAPI.translateBatch(
        text,
        normalizedFrom,
        safeToLang,
      );
      if (edgeFallback && edgeFallback.length === text.length) {
        return edgeFallback;
      }

      const foswly = await FOSWLYTranslateAPI.translateMultiple(
        text,
        langPair,
        service,
      );
      if (foswly && foswly.length === text.length) return foswly;
    }

    return text;
  }

  // Одиночний рядок
  if (service === "msedge") {
    const edgeBatch = await DirectEdgeTranslateAPI.translateBatch(
      [text],
      normalizedFrom,
      safeToLang,
    );
    if (edgeBatch?.[0]) return edgeBatch[0];

    const googleSingle = await GoogleFreeTranslateAPI.translateSingle(
      text,
      normalizedFrom,
      safeToLang,
    );
    if (googleSingle) return googleSingle;

    const foswly = await FOSWLYTranslateAPI.translate(text, langPair, "msedge");
    if (foswly) return foswly;
  } else {
    const googleSingle = await GoogleFreeTranslateAPI.translateSingle(
      text,
      normalizedFrom,
      safeToLang,
    );
    if (googleSingle) return googleSingle;

    const edgeBatch = await DirectEdgeTranslateAPI.translateBatch(
      [text],
      normalizedFrom,
      safeToLang,
    );
    if (edgeBatch?.[0]) return edgeBatch[0];

    const foswly = await FOSWLYTranslateAPI.translate(text, langPair, service);
    if (foswly) return foswly;
  }

  const myMemory = await MyMemoryFreeAPI.translateSingle(
    text,
    normalizedFrom,
    safeToLang,
  );
  return myMemory ?? text;
}

export async function detect(text: string) {
  const service = await getDetectService();

  const googleDetected = await GoogleFreeTranslateAPI.detect(text);
  if (googleDetected) {
    return googleDetected;
  }

  switch (service) {
    case "yandexbrowser":
    case "msedge": {
      const detected = await FOSWLYTranslateAPI.detect(text, service);
      if (detected) return detected;
      return (await RustServerAPI.detect(text)) ?? "en";
    }
    case "rust-server":
      return (
        (await RustServerAPI.detect(text)) ??
        (await FOSWLYTranslateAPI.detect(text, "msedge")) ??
        "en"
      );
    default:
      return "en";
  }
}
