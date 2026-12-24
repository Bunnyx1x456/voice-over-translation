export type TextSegment = {
  text: string;
  index: number;
  isWordLike: boolean;
};

export type SentenceSegment = {
  text: string;
  index: number;
};

const HAS_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function";

const DEFAULT_CACHE_LOCALE = "und";

const segmenterCache = new Map<string, Intl.Segmenter>();
const resolvedLocaleCache = new Map<string, string | undefined>();

const canonicalizeLocale = (locale?: string): string | undefined => {
  if (!locale) return undefined;

  try {
    return Intl.getCanonicalLocales(locale)[0];
  } catch {
    return undefined;
  }
};

const resolveSegmenterLocale = (locale?: string): string | undefined => {
  const cacheKey = locale ?? DEFAULT_CACHE_LOCALE;

  if (resolvedLocaleCache.has(cacheKey)) {
    return resolvedLocaleCache.get(cacheKey);
  }

  const canonicalLocale = canonicalizeLocale(locale);

  if (!canonicalLocale) {
    resolvedLocaleCache.set(cacheKey, undefined);
    return undefined;
  }

  const resolvedLocale = Intl.Segmenter.supportedLocalesOf([
    canonicalLocale,
  ])[0];

  resolvedLocaleCache.set(cacheKey, resolvedLocale);

  return resolvedLocale;
};

const getSegmenter = (
  locale: string | undefined,
  granularity: Intl.SegmenterOptions["granularity"],
): Intl.Segmenter => {
  const resolvedLocale = resolveSegmenterLocale(locale);

  const cacheKey = `${granularity}:${resolvedLocale ?? DEFAULT_CACHE_LOCALE}`;

  const cached = segmenterCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const segmenter = new Intl.Segmenter(resolvedLocale, {
    granularity,
  });

  segmenterCache.set(cacheKey, segmenter);

  return segmenter;
};

const fallbackSegmentText = (text: string): TextSegment[] => {
  const result: TextSegment[] = [];

  const regex = /([\p{L}\p{N}]+)|([^\p{L}\p{N}]+)/gu;

  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    result.push({
      text: match[0],
      index: match.index,
      isWordLike: match[1] !== undefined,
    });

    match = regex.exec(text);
  }

  return result;
};

const fallbackSegmentSentences = (text: string): SentenceSegment[] => {
  const result: SentenceSegment[] = [];

  const regex = /[^.!?\n]+(?:[.!?\n]+\s*)*|.+/gu;

  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    if (!match[0]) {
      break;
    }

    result.push({
      text: match[0],
      index: match.index,
    });

    match = regex.exec(text);
  }

  return result;
};

// Intl.Segmenter costs microseconds per word and freezes the page on day-long
// transcripts. A space is always a word boundary unless a combining or format
// character follows it, so plain words can skip the segmenter.
const SPLITTABLE_TEXT_RE = /^[\p{L}\p{N}\p{P}\p{S} ]*$/u;
const SPACE_OR_CHUNK_RE = / +|[^ ]+/gu;
const SIMPLE_CHUNK_RE = /^([a-zа-яёіїєґ]+|[0-9]+)([,.?!]?)$/iu;

const segmentWithIntl = (
  segmenter: Intl.Segmenter,
  text: string,
  offset: number,
): TextSegment[] =>
  Array.from(segmenter.segment(text), (part) => ({
    text: part.segment,
    index: part.index + offset,
    isWordLike: Boolean(part.isWordLike),
  }));

export const segmentText = (text: string, locale?: string): TextSegment[] => {
  if (!text) {
    return [];
  }

  if (!HAS_SEGMENTER) {
    return fallbackSegmentText(text);
  }

  const segmenter = getSegmenter(locale, "word");
  if (!SPLITTABLE_TEXT_RE.test(text)) {
    return segmentWithIntl(segmenter, text, 0);
  }

  const result: TextSegment[] = [];
  for (const { 0: chunk, index } of text.matchAll(SPACE_OR_CHUNK_RE)) {
    const simple = SIMPLE_CHUNK_RE.exec(chunk);
    if (chunk.startsWith(" ")) {
      result.push({ text: chunk, index, isWordLike: false });
    } else if (simple) {
      const [, word, punctuation] = simple;
      result.push({ text: word, index, isWordLike: true });
      if (punctuation) {
        result.push({
          text: punctuation,
          index: index + word.length,
          isWordLike: false,
        });
      }
    } else {
      result.push(...segmentWithIntl(segmenter, chunk, index));
    }
  }
  return result;
};

export const segmentSentences = (
  text: string,
  locale?: string,
): SentenceSegment[] => {
  if (!text) {
    return [];
  }

  if (HAS_SEGMENTER) {
    return Array.from(
      getSegmenter(locale, "sentence").segment(text),
      (part) => ({
        text: part.segment,
        index: part.index,
      }),
    );
  }

  return fallbackSegmentSentences(text);
};
