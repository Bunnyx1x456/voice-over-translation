type YoutubeAudioFormatLike = {
  languageCode?: unknown;
  language?: unknown;
  audioTrackId?: unknown;
  url?: unknown;
  signatureCipher?: unknown;
  audioTrack?: {
    id?: unknown;
    languageCode?: unknown;
    language?: unknown;
  };
};

type SizedAudioFormat = {
  contentLength?: unknown;
  averageBitrate?: unknown;
};

function normalizeAudioLanguageTag(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replaceAll("_", "-");
}

/** Invalid candidates fall through to later metadata sources. */
export function getYoutubeAudioFormatLanguage(
  format: YoutubeAudioFormatLike | null | undefined,
  isValid: (tag: string) => boolean,
): string {
  const accept = (value: unknown): string | undefined => {
    const tag = normalizeAudioLanguageTag(value);
    return tag && isValid(tag) ? tag : undefined;
  };

  const direct =
    accept(format?.languageCode) ??
    accept(format?.language) ??
    accept(format?.audioTrack?.languageCode) ??
    accept(format?.audioTrack?.language);
  if (direct) return direct;

  const trackId = format?.audioTrack?.id ?? format?.audioTrackId;
  if (typeof trackId === "string" && trackId) {
    const idLanguage = accept(trackId.split(".")[0]);
    if (idLanguage) return idLanguage;
  }

  try {
    const cipher =
      typeof format?.signatureCipher === "string"
        ? new URLSearchParams(format.signatureCipher)
        : undefined;
    const rawUrl = format?.url ?? cipher?.get("url");
    if (typeof rawUrl === "string") {
      const xtags = new URL(rawUrl).searchParams.get("xtags") ?? "";
      const match = /(?:^|:)lang=([^:]+)/i.exec(xtags);
      return accept(match?.[1]) ?? "";
    }
  } catch {
    // Optional URL metadata is not required for language selection.
  }

  return "";
}

function toCost(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : Infinity;
}

export function selectSmallestAudioFormat<T extends SizedAudioFormat>(
  candidates: readonly T[],
): T | undefined {
  // Bytes and bits per second cannot be compared with each other.
  const useSizes = candidates.every(
    (format) => toCost(format.contentLength) !== Infinity,
  );
  const rank = (format: T): [number, number] => {
    const size = toCost(format.contentLength);
    const bitrate = toCost(format.averageBitrate);
    return useSizes ? [size, bitrate] : [bitrate, size];
  };

  let selected: T | undefined;
  let best: [number, number] = [Infinity, Infinity];
  for (const format of candidates) {
    const cost = rank(format);
    if (
      !selected ||
      cost[0] < best[0] ||
      (cost[0] === best[0] && cost[1] < best[1])
    ) {
      selected = format;
      best = cost;
    }
  }
  return selected;
}
