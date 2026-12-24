import type { BaseProviderType } from "@toil/translate/types";
import { createTimeoutSignal } from "#utils/abort.ts";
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
  GOOGLE_GTX_BATCH_URL,
  GOOGLE_GTX_TRANSLATE_URL,
  MSEDGE_TRANSLATE_URL,
  MYMEMORY_TRANSLATE_URL,
  TRANSLATE_TEXT_SERVICES,
} from "./consts";
import type { FetchOpts } from "../../types/utils/gm";
import type { FOSWLYErrorResponse, TranslateTextService } from "./types";

const SETTINGS_CACHE_TTL_MS = 5_000;
const IMMUTABLE_LOOKUP_CACHE_TTL_MS = Number.MAX_SAFE_INTEGER;
const BATCH_TIMEOUT_MS = 10_000;
const BATCH_MAX_LINES = 100;
const BATCH_MAX_CHARS = 9000;

type LineBatchTranslator = (
  texts: string[],
  fromLang: string,
  toLang: string,
) => Promise<string[] | undefined>;

/**
 * GM_xmlhttpRequest у розширенні ігнорує `timeout`, тому завислий запит
 * обриваємо сигналом — інакше він назавжди зупинив би чергу перекладу.
 */
async function requestLineBatch(
  url: string,
  init: FetchOpts,
  expectedLines: number,
): Promise<unknown[] | undefined> {
  const { signal, cleanup } = createTimeoutSignal(BATCH_TIMEOUT_MS);
  try {
    const res = await GM_fetch(url, {
      ...init,
      method: "POST",
      timeout: BATCH_TIMEOUT_MS,
      signal,
    });
    const data = res.ok ? ((await res.json()) as unknown) : undefined;
    if (Array.isArray(data) && data.length === expectedLines) return data;
    logger.warn(`[translateLines] ${url} rejected the batch: ${res.status}`);
  } catch (err) {
    logger.warn(`[translateLines] ${url} failed:`, toErrorMessage(err));
  } finally {
    cleanup();
  }
  return undefined;
}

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
    const params = new URLSearchParams({
      client: "gtx",
      sl: fromLang || "auto",
      tl: toLang,
    });
    const data = await requestLineBatch(
      `${GOOGLE_GTX_BATCH_URL}?${params}`,
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body: new URLSearchParams(texts.map((text) => ["q", text])).toString(),
      },
      texts.length,
    );
    // Для sl=auto кожен елемент приходить парою [переклад, мова оригіналу]
    return data?.map((item) =>
      String((Array.isArray(item) ? item[0] : item) ?? ""),
    );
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
 * Безкоштовний Microsoft Edge Translator без ключа. Попередній спосіб із
 * токеном (`/translate/auth`) Microsoft вимкнув: він відповідає 404.
 */
const DirectEdgeTranslateAPI = {
  async translateBatch(
    texts: string[],
    fromLang: string,
    toLang: string,
  ): Promise<string[] | undefined> {
    const params = new URLSearchParams({
      from: fromLang === "auto" ? "" : fromLang,
      to: toLang,
      isEnterpriseClient: "false",
    });
    const data = (await requestLineBatch(
      `${MSEDGE_TRANSLATE_URL}?${params}`,
      {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(texts),
      },
      texts.length,
    )) as { translations?: { text?: string }[] }[] | undefined;
    return data?.map((item) => item?.translations?.[0]?.text ?? "");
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

function chunkLineIndexes(indexes: number[], texts: string[]): number[][] {
  const chunks: number[][] = [];
  let chars = 0;
  for (const index of indexes) {
    const current = chunks[chunks.length - 1];
    if (
      current &&
      current.length < BATCH_MAX_LINES &&
      chars + texts[index].length <= BATCH_MAX_CHARS
    ) {
      current.push(index);
      chars += texts[index].length;
    } else {
      chunks.push([index]);
      chars = texts[index].length;
    }
  }
  return chunks;
}

async function getLineBatchTranslators(): Promise<LineBatchTranslator[]> {
  const service = await getTranslationService();
  const primary =
    service === "msedge"
      ? [DirectEdgeTranslateAPI, GoogleFreeTranslateAPI]
      : [GoogleFreeTranslateAPI, DirectEdgeTranslateAPI];
  return [
    ...primary.map(
      (api): LineBatchTranslator =>
        (texts, from, to) => api.translateBatch(texts, from, to),
    ),
    (texts, from, to) =>
      FOSWLYTranslateAPI.translateMultiple(
        texts,
        from && from !== "auto" ? `${from}-${to}` : to,
        service,
      ),
  ];
}

/**
 * Перекладає рядки незалежно один від одного. `undefined` означає, що жоден
 * сервіс не переклав рядок, — на відміну від `translate`, який у такому разі
 * повертає оригінал і не дає відрізнити збій від перекладу.
 */
export async function translateLines(
  texts: string[],
  fromLang = "",
  toLang = "uk",
): Promise<(string | undefined)[]> {
  const to = sanitizeTargetLang(toLang, "uk");
  const from = fromLang.toLowerCase().split(/[-_]/)[0];
  if (from === to) return [...texts];

  const results = texts.map((text) => (text.trim() ? undefined : text));
  for (const translateBatch of await getLineBatchTranslators()) {
    const missing = [...texts.keys()].filter((i) => results[i] === undefined);
    for (const chunk of chunkLineIndexes(missing, texts)) {
      const translated = await translateBatch(
        chunk.map((i) => texts[i]),
        from,
        to,
      );
      if (translated?.length !== chunk.length) break;
      chunk.forEach((lineIndex, k) => {
        results[lineIndex] = translated[k].trim() || undefined;
      });
    }
  }
  return results;
}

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

  if (Array.isArray(text)) {
    const translated = await translateLines(text, normalizedFrom, safeToLang);
    return translated.map((line, i) => line ?? text[i]);
  }

  const service = await getTranslationService();
  const langPair =
    normalizedFrom && normalizedFrom !== "auto" && safeToLang
      ? `${normalizedFrom}-${safeToLang}`
      : safeToLang;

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
