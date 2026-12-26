import type { ResponseLang } from "@vot.js/shared/types/data";
import { createStore } from "solid-js/store";
import {
  DEFAULT_DETECT_SERVICE,
  DEFAULT_TRANSLATION_SERVICE,
} from "#modules/translateText/consts.ts";
import type {
  DetectService,
  TranslateTextService,
} from "#modules/translateText/types.ts";
import {
  DEFAULT_AUTO_HIDE_DELAY,
  DEFAULT_AUTO_VOLUME,
  DEFAULT_SMART_DUCKING_STRENGTH,
} from "../config/config";
import type { LangOverride } from "../localization/localizationProvider";
import type { RawHotkey } from "../modules/hotkeys/types";
import type { LanguageSelectKey } from "../types/components/select";
import type { Position } from "../types/components/votButton";
import {
  AUTO_SUBTITLE_LANGUAGE_VALUE,
  type ResponseLanguageSubtitles,
} from "../types/storage";
import type { SubtitleFontFamily, SubtitleFormat } from "../types/subtitles";
import type { QuickAction } from "../ui/quickAction";
import { isSupportGMXhr } from "../utils/gm";
import { calculatedResLang } from "../utils/localization";

export type SettingsStore = {
  // menu
  defaultVolume: number;
  responseLanguage: ResponseLang;
  useLivelyVoice: boolean;
  // translation
  autoTranslate: boolean;
  autoTranslateShorts: boolean;
  autoPauseOnTranslate: boolean;
  autoSubtitles: boolean;
  dontTranslateLanguages: LanguageSelectKey[];
  dontTranslateByYTMusic: boolean;
  enabledAutoVolume: boolean;
  autoVolume: number;
  enabledSmartDucking: boolean;
  smartDuckingStrength: number;
  // lip-sync & tts (3-stage fallback cascade)
  ttsAdaptiveSpeed: boolean;
  ttsSpeedUp: boolean;
  ttsMaxSpeed: number;
  ttsSlowDownVideo: boolean;
  ttsMinVideoSpeed: number;
  ttsLipSyncTolerance: number;
  translationSegmentMinutes: number;
  showVideoSlider: boolean;
  audioBooster: boolean;
  syncVolume: boolean;
  downloadWithName: boolean;
  sendNotifyOnComplete: boolean;
  translationService: TranslateTextService;
  detectService: DetectService;
  // other
  sendErrorReports: boolean;
  quickAction1: QuickAction;
  quickAction2: QuickAction;
  autoHideButtonDelay: number;
  buttonPos: Position;
  // hotkeys
  translationHotkey: RawHotkey;
  subtitlesHotkey: RawHotkey;
  pipHotkey: RawHotkey;
  // subtitles
  responseLanguageSubtitles: ResponseLanguageSubtitles;
  subtitlesTranslationLanguage: LangOverride;
  highlightWords: boolean;
  subtitlesSmartLayout: boolean;
  subtitlesDownloadFormat: SubtitleFormat;
  subtitlesFontFamily: SubtitleFontFamily;
  subtitlesMaxLength: number;
  subtitlesFontSize: number;
  subtitlesOpacity: number;
};

export function createDefaultSettings(
  sendErrorReports = typeof VOT_BUILD_VARIANT === "undefined" ||
    VOT_BUILD_VARIANT !== "firefox",
): SettingsStore {
  return {
    // menu
    defaultVolume: 100,
    responseLanguage: calculatedResLang,
    useLivelyVoice: false,
    // translation
    autoTranslate: false,
    autoTranslateShorts: false,
    autoPauseOnTranslate: false,
    autoSubtitles: false,
    dontTranslateLanguages: [calculatedResLang],
    dontTranslateByYTMusic: false,
    enabledAutoVolume: true,
    autoVolume: DEFAULT_AUTO_VOLUME,
    enabledSmartDucking: true,
    smartDuckingStrength: DEFAULT_SMART_DUCKING_STRENGTH,
    // lip-sync & tts (3-stage fallback cascade)
    ttsAdaptiveSpeed: true,
    ttsSpeedUp: true,
    ttsMaxSpeed: 130,
    ttsSlowDownVideo: true,
    ttsMinVideoSpeed: 85,
    ttsLipSyncTolerance: 0,
    translationSegmentMinutes: 15,
    showVideoSlider: true,
    audioBooster: false,
    syncVolume: false,
    downloadWithName: isSupportGMXhr,
    sendNotifyOnComplete: false,
    translationService: DEFAULT_TRANSLATION_SERVICE,
    detectService: DEFAULT_DETECT_SERVICE,
    // other
    sendErrorReports,
    quickAction1: "subtitles",
    quickAction2: "none",
    autoHideButtonDelay: DEFAULT_AUTO_HIDE_DELAY,
    buttonPos: "default",
    // hotkeys
    translationHotkey: null,
    subtitlesHotkey: null,
    pipHotkey: null,
    // subtitles
    responseLanguageSubtitles: AUTO_SUBTITLE_LANGUAGE_VALUE,
    subtitlesTranslationLanguage: "auto",
    subtitlesDownloadFormat: "srt",
    subtitlesFontFamily: "default-sans",
    highlightWords: false,
    subtitlesSmartLayout: true,
    subtitlesMaxLength: 300,
    subtitlesFontSize: 20,
    subtitlesOpacity: 20,
  };
}

const SETTINGS_KEYS = Object.keys(
  createDefaultSettings(),
) as (keyof SettingsStore)[];

export function pickSettings(
  source: Partial<SettingsStore>,
): Partial<SettingsStore> {
  return Object.fromEntries(
    SETTINGS_KEYS.map((key) => [key, source[key]]),
  ) as Partial<SettingsStore>;
}

export const [settings, setSettings] = createStore<SettingsStore>(
  createDefaultSettings(),
);
