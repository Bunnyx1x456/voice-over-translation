import { computeExpiresAt } from "#utils/responseCache.ts";
import type {
  CacheSubtitle,
  CacheTranslationSuccess,
  TimedCacheEntry,
} from "./types";

const CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

/** TTL cache keyed by stable keys built by VideoHandler. */
class InMemoryCacheManager {
  private readonly translations = new Map<
    string,
    TimedCacheEntry<CacheTranslationSuccess>
  >();
  private readonly subtitles = new Map<
    string,
    TimedCacheEntry<CacheSubtitle[]>
  >();

  /** Runtime settings changes can make cached translation URLs stale. */
  clear(): void {
    this.translations.clear();
    this.subtitles.clear();
  }

  getTranslation(key: string): CacheTranslationSuccess | undefined {
    return this.getFreshValue(this.translations, key);
  }

  setTranslation(key: string, translation: CacheTranslationSuccess): void {
    this.setFreshValue(this.translations, key, translation);
  }

  getSubtitles(key: string): CacheSubtitle[] | undefined {
    return this.getFreshValue(this.subtitles, key);
  }

  setSubtitles(key: string, subtitles: CacheSubtitle[]): void {
    this.setFreshValue(this.subtitles, key, subtitles);
  }

  deleteSubtitles(key: string): void {
    this.subtitles.delete(key);
  }

  private getFreshValue<T>(
    cache: Map<string, TimedCacheEntry<T>>,
    key: string,
  ): T | undefined {
    const entry = cache.get(key);
    if (!entry) return undefined;

    if (entry.expiresAt <= Date.now()) {
      cache.delete(key);
      return undefined;
    }

    return entry.value;
  }

  private setFreshValue<T>(
    cache: Map<string, TimedCacheEntry<T>>,
    key: string,
    value: T,
  ): void {
    cache.set(key, {
      value,
      expiresAt: computeExpiresAt(Date.now(), CACHE_TTL_MS),
    });
  }
}

export { InMemoryCacheManager as CacheManager };
