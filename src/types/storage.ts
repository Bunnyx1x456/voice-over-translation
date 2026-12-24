import type { ResponseLang } from "@vot.js/shared/types/data";
import type { RawHotkey } from "#modules/hotkeys/types.ts";
import type {
  DetectService,
  TranslateTextService,
} from "#modules/translateText/types.ts";
import type { UpdaterInfoStore } from "#modules/updater/store.ts";
import type { LangOverride } from "../localization/localizationProvider";
import type { QuickAction } from "../ui/quickAction.ts";
import type { LanguageSelectKey } from "./components/select";
import type { Position } from "./components/votButton";
import type { SubtitleFontFamily, SubtitleFormat } from "./subtitles.ts";

export type LocaleStorageKey =
  | "localePhrases"
  | "localeLang"
  | "localeHash"
  | "localeVersion"
  | "localeUpdatedAt"
  | "localeLangOverride";

export const AUTO_SUBTITLE_LANGUAGE_VALUE = "auto" as const;
export const ORIGINAL_SUBTITLE_LANGUAGE_VALUE = "original" as const;

export type SubtitleResponseLanguageMode =
  | typeof AUTO_SUBTITLE_LANGUAGE_VALUE
  | typeof ORIGINAL_SUBTITLE_LANGUAGE_VALUE;
export type ResponseLanguageSubtitles =
  | SubtitleResponseLanguageMode
  | Exclude<LanguageSelectKey, "auto">;

export const storageKeys = [
  "autoTranslate",
  "autoPauseOnTranslate",
  "autoSubtitles",
  "dontTranslateLanguages",
  "dontTranslateByYTMusic",
  "enabledAutoVolume",
  "enabledSmartDucking",
  "autoVolume",
  "smartDuckingStrength",
  "ttsAdaptiveSpeed",
  "ttsSpeedUp",
  "ttsMaxSpeed",
  "ttsLipSyncTolerance",
  "translationSegmentMinutes",
  "ttsSlowDownVideo",
  "ttsMinVideoSpeed",
  "buttonPos",
  "showVideoSlider",
  "syncVolume",
  "downloadWithName",
  "sendNotifyOnComplete",
  "subtitlesMaxLength",
  "subtitlesSmartLayout",
  "highlightWords",
  "subtitlesFontSize",
  "subtitlesFontFamily",
  "subtitlesOpacity",
  "subtitlesDownloadFormat",
  "responseLanguage",
  "responseLanguageSubtitles",
  "subtitlesTranslationLanguage",
  "defaultVolume",
  "onlyBypassMediaCSP",
  "newAudioPlayer",
  "quickAction1",
  "quickAction2",
  "translateAPIErrors",
  "sendErrorReports",
  "translationService",
  "detectService",
  "translationHotkey",
  "subtitlesHotkey",
  "pipHotkey",
  "m3u8ProxyHost",
  "proxyWorkerHost",
  "mediaProxyHost",
  "translateProxyEnabled",
  "translateProxyEnabledDefault",
  "audioBooster",
  "useLivelyVoice",
  "autoHideButtonDelay",
  "useAudioDownload",
  "compatVersion",
  "localePhrases",
  "localeLang",
  "localeHash",
  "localeVersion",
  "localeUpdatedAt",
  "localeLangOverride",
  "account",
  "updaterInfo",
] as const;

export type TranslateProxyStatus = 0 | 1 | 2;
export type CompatibilityVersion =
  | ""
  | "2025-05-09"
  | "2026-08-18"
  | "2026-11-07";

export type Account = {
  username: string | undefined;
  avatarId: string | undefined;
  expires: number;
  token: string;
};

export type StorageData = {
  autoTranslate: boolean;
  autoPauseOnTranslate: boolean;
  autoSubtitles: boolean;
  dontTranslateLanguages: LanguageSelectKey[];
  dontTranslateByYTMusic: boolean;
  enabledAutoVolume: boolean;
  enabledSmartDucking: boolean;
  autoVolume: number;
  smartDuckingStrength: number;
  /**
   * Автоматичне налаштування швидкості TTS без обрізання аудіодоріжки.
   */
  ttsAdaptiveSpeed: boolean;
  /**
   * Дозволити прискорення TTS для точного накладання Lip-Sync.
   */
  ttsSpeedUp: boolean;
  /**
   * Максимальне прискорення TTS у відсотках (100..200).
   */
  ttsMaxSpeed: number;
  /**
   * Допустиме відхилення Lip-Sync у два боки (-50..+50).
   */
  ttsLipSyncTolerance: number;
  translationSegmentMinutes: number;
  /**
   * Сповільнювати відео під точне накладання TTS.
   */
  ttsSlowDownVideo: boolean;
  /**
   * Мінімальна швидкість відео при сповільненні (50..100%).
   */
  ttsMinVideoSpeed: number;
  buttonPos: Position;
  showVideoSlider: boolean;
  syncVolume: boolean;
  downloadWithName: boolean;
  sendNotifyOnComplete: boolean;
  subtitlesMaxLength: number;
  subtitlesSmartLayout: boolean;
  highlightWords: boolean;
  subtitlesFontSize: number;
  subtitlesFontFamily: SubtitleFontFamily;
  subtitlesOpacity: number;
  subtitlesDownloadFormat: SubtitleFormat;
  responseLanguage: ResponseLang;
  responseLanguageSubtitles: ResponseLanguageSubtitles;
  subtitlesTranslationLanguage: LangOverride;
  defaultVolume: number;
  onlyBypassMediaCSP: boolean;
  newAudioPlayer: boolean;
  quickAction1: QuickAction;
  quickAction2: QuickAction;
  translateAPIErrors: boolean;
  sendErrorReports: boolean;
  translationService: TranslateTextService;
  detectService: DetectService;
  // hotkey block
  translationHotkey: RawHotkey;
  subtitlesHotkey: RawHotkey;
  pipHotkey: RawHotkey;
  // other
  m3u8ProxyHost: string;
  proxyWorkerHost: string;
  mediaProxyHost: string;
  translateProxyEnabled: TranslateProxyStatus;
  translateProxyEnabledDefault: boolean;
  audioBooster: boolean;
  useLivelyVoice: boolean;
  autoHideButtonDelay: number;
  useAudioDownload: boolean;
  compatVersion: CompatibilityVersion;
  account: Partial<Account>;
  localePhrases: string;
  localeLang: string;
  localeHash: string;
  localeVersion: string;
  localeUpdatedAt: number;
  localeLangOverride: string;
  updaterInfo: UpdaterInfoStore;
};

export type StorageKey = keyof StorageData extends (typeof storageKeys)[number]
  ? (typeof storageKeys)[number]
  : never;
