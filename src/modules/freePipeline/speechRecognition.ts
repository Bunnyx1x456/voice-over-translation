export type SpeechResultEvent = {
  results: ArrayLike<{
    readonly isFinal: boolean;
    readonly [index: number]: { transcript: string };
  }>;
};

/** Частина Web Speech API, якої бракує у стандартних типах TypeScript. */
export type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  start(track: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
};
export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

/**
 * Розпізнавати звук відео, а не мікрофон, Chrome та Edge навчилися з версії
 * 135. Старіші мовчки ігнорують доріжку й почали б слухати мікрофон.
 */
const MIN_CHROMIUM_VERSION = 135;

/** Errors that will not go away by themselves. */
export const FATAL_RECOGNITION_ERRORS: ReadonlySet<string> = new Set([
  "not-allowed",
  "service-not-allowed",
  "language-not-supported",
  "audio-capture",
]);

export function getSpeechRecognition(
  scope: typeof globalThis = globalThis,
): SpeechRecognitionConstructor | null {
  const userAgent = scope.navigator?.userAgent ?? "";
  const version = Number(/\bChrome\/(\d+)/u.exec(userAgent)?.[1] ?? 0);
  if (version < MIN_CHROMIUM_VERSION || /\bAndroid\b/u.test(userAgent)) {
    return null;
  }
  const { SpeechRecognition, webkitSpeechRecognition } = scope as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return SpeechRecognition ?? webkitSpeechRecognition ?? null;
}

/** Розпізнаванню потрібна мова з країною: `en` → `en-US`, `uk` → `uk-UA`. */
export function toRecognitionLang(lang: string): string {
  const base = !lang || lang === "auto" ? "en" : lang;
  try {
    const { language, region } = new Intl.Locale(base).maximize();
    return region ? `${language}-${region}` : language;
  } catch {
    return base;
  }
}
