import type { DetectService, TranslateTextService } from "./types";

// Services supported by our Free + FOSWLY Translate API wrapper
export const TRANSLATE_TEXT_SERVICES = ["msedge", "yandexbrowser"] as const;

export const DEFAULT_TRANSLATION_SERVICE: TranslateTextService = "msedge";

export const DETECT_SERVICES = [
  ...TRANSLATE_TEXT_SERVICES,
  "rust-server",
] as const;
export const DEFAULT_DETECT_SERVICE: DetectService = "msedge";

/**
 * @see https://github.com/FOSWLY/translate-backend
 */
export const FOSWLY_TRANSLATE_URL =
  "https://translate-backend.transly.eu.cc/v2";

export const DETECT_RUST_SERVER_URL =
  "https://rust-server-531j.onrender.com/detect";

export const GOOGLE_GTX_TRANSLATE_URL =
  "https://translate.googleapis.com/translate_a/single";
export const GOOGLE_GTX_BATCH_URL =
  "https://translate.googleapis.com/translate_a/t";

export const MSEDGE_TRANSLATE_URL =
  "https://edge.microsoft.com/translate/translatetext";
export const MYMEMORY_TRANSLATE_URL =
  "https://api.mymemory.translated.net/get";
