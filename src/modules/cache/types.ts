import type { SubtitleDescriptor } from "../../types/subtitles";

export type CacheTranslationSuccess = {
  videoId: string;
  from: string;
  to: string;
  url: string;
  useLivelyVoice: boolean;
};

export type CacheSubtitle = SubtitleDescriptor;

export type TimedCacheEntry<T> = {
  expiresAt: number;
  value: T;
};
