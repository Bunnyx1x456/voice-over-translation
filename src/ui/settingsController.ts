const SETTINGS_EVENT_KEYS: Array<keyof SettingsControllerEventMap> = [
  "click:bugReport",
  "click:resetSettings",
  "change:autoTranslate",
  "change:autoTranslateShorts",
  "change:autoSubtitles",
  "change:showVideoVolume",
  "change:audioBooster",
  "change:syncVolume",
  "change:subtitlesHighlightWords",
  "change:subtitlesSmartLayout",
  "select:responseLanguageSubtitles",
  "select:subtitlesFontFamily",
  "input:subtitlesMaxLength",
  "input:subtitlesFontSize",
  "input:subtitlesBackgroundOpacity",
  "input:autoHideButtonDelay",
  "select:translationTextService",
  "select:menuLanguage",
];
function createSettingsEvents(): {
  [K in keyof SettingsControllerEventMap]: EventImpl<
    SettingsControllerEventMap[K]
  >;
} {
  const events = {} as {
    [K in keyof SettingsControllerEventMap]: EventImpl<
      SettingsControllerEventMap[K]
    >;
  };
  for (const key of SETTINGS_EVENT_KEYS) {
    (events as Record<string, EventImpl<unknown[]>>)[key] = new EventImpl<
      unknown[]
    >();
  }
  return events;
}

import { type Accessor, createSignal, type Setter } from "solid-js";
import type { TranslateTextService } from "#modules/translateText/types.ts";
import { SettingsDialog } from "../components/Settings/SettingsDialog";
import {
  type LangOverride,
  localizationProvider,
} from "../localization/localizationProvider";
import type { HotkeyActionItem } from "../modules/hotkeys/types";
import { setLocale } from "../stores/locale";
import { setSettings } from "../stores/settings";
import type { Position } from "../types/components/votButton";
import type { ResponseLanguageSubtitles, StorageData } from "../types/storage";
import type { SubtitleFontFamily, SubtitleFormat } from "../types/subtitles";
import debug from "../utils/debug";
import { EventImpl } from "../utils/eventImpl";
import { votStorage } from "../utils/storage";
import { isPiPAvailable } from "../utils/utils";
import type { VideoHandler } from "../VideoHandler";
import type { QuickAction } from "./quickAction";
import { render } from "./solid/renderer";

type SettingsControllerProps = {
  globalPortal: HTMLElement;
  data?: Partial<StorageData>;
  videoHandler?: VideoHandler;
};

type SettingsControllerEventMap = {
  "click:bugReport": [];
  "click:resetSettings": [];
  "change:autoTranslate": [checked: boolean];
  "change:autoTranslateShorts": [checked: boolean];
  "change:autoSubtitles": [checked: boolean];
  "change:showVideoVolume": [checked: boolean];
  "change:audioBooster": [checked: boolean];
  "change:syncVolume": [checked: boolean];
  "change:subtitlesHighlightWords": [checked: boolean];
  "change:subtitlesSmartLayout": [checked: boolean];
  "select:responseLanguageSubtitles": [item: ResponseLanguageSubtitles];
  "select:subtitlesFontFamily": [item: SubtitleFontFamily];
  "input:subtitlesMaxLength": [value: number];
  "input:subtitlesFontSize": [value: number];
  "input:subtitlesBackgroundOpacity": [value: number];
  "input:autoHideButtonDelay": [value: number];
  "select:translationTextService": [item: TranslateTextService];
  "select:menuLanguage": [item: LangOverride];
};

type BufferedNumericStorageKey =
  | "autoVolume"
  | "smartDuckingStrength"
  | "ttsMaxSpeed"
  | "ttsLipSyncTolerance"
  | "translationSegmentMinutes"
  | "ttsMinVideoSpeed"
  | "subtitlesMaxLength"
  | "subtitlesFontSize"
  | "subtitlesOpacity"
  | "autoHideButtonDelay";

export class SettingsController {
  private static readonly PERSIST_DELAY_MS = 250;
  globalPortal: HTMLElement;
  private initialized = false;
  private readonly data: Partial<StorageData>;
  private readonly videoHandler?: VideoHandler;
  private readonly events: {
    [K in keyof SettingsControllerEventMap]: EventImpl<
      SettingsControllerEventMap[K]
    >;
  } = createSettingsEvents();
  private persistTimerIds: Partial<
    Record<BufferedNumericStorageKey, ReturnType<typeof setTimeout>>
  > = {};
  root?: HTMLElement;
  private disposeSettingsDialog?: () => void;
  private dialogOpen?: Accessor<boolean>;
  private setDialogOpen?: Setter<boolean>;
  constructor({
    globalPortal,
    data = {},
    videoHandler,
  }: SettingsControllerProps) {
    this.globalPortal = globalPortal;
    this.data = data;
    this.videoHandler = videoHandler;
  }
  isInitialized(): this is Required<SettingsController> {
    return this.initialized;
  }
  private scheduleStoragePersist(
    key: BufferedNumericStorageKey,
    value: number,
  ): void {
    const prevTimerId = this.persistTimerIds[key];
    if (prevTimerId !== undefined) {
      globalThis.clearTimeout(prevTimerId);
    }
    this.persistTimerIds[key] = globalThis.setTimeout(() => {
      this.persistTimerIds[key] = undefined;
      void votStorage.set(key, value);
    }, SettingsController.PERSIST_DELAY_MS);
  }
  private flushStoragePersists(): void {
    for (const key of Object.keys(this.persistTimerIds) as Array<
      keyof typeof this.persistTimerIds
    >) {
      const timerId = this.persistTimerIds[key];
      if (timerId === undefined) {
        continue;
      }
      globalThis.clearTimeout(timerId);
      this.persistTimerIds[key] = undefined;
      const value = this.data[key];
      if (typeof value === "number") {
        void votStorage.set(key, value);
      }
    }
  }
  private createPersistedSettingHandler<K extends keyof StorageData>({
    apply,
    storageKey,
    logLabel = storageKey,
    dispatch,
    afterPersist,
  }: {
    apply?: (value: StorageData[K]) => void;
    storageKey: K;
    logLabel?: string;
    dispatch?: (value: StorageData[K]) => void;
    afterPersist?: (value: StorageData[K]) => void | Promise<void>;
  }): (value: StorageData[K]) => void {
    return (value) => {
      this.data[storageKey] = value;
      apply?.(value);
      void (async () => {
        await votStorage.set(storageKey, value);
        debug.log(`${logLabel} value changed. New value:`, value);
        await afterPersist?.(value);
        dispatch?.(value);
      })().catch((error) => {
        debug.error(`Failed to persist ${storageKey}:`, error);
      });
    };
  }

  private createBufferedNumericInputHandler({
    storageKey,
    logLabel = storageKey,
    dispatch,
  }: {
    storageKey: BufferedNumericStorageKey;
    logLabel?: string;
    dispatch?: (value: number) => void;
  }): (value: number) => void {
    return (value) => {
      this.data[storageKey] = value;
      this.scheduleStoragePersist(storageKey, value);
      debug.log(`${logLabel} value changed. New value:`, value);
      dispatch?.(value);
    };
  }

  createAutoTranslateHandler() {
    return this.createPersistedSettingHandler({
      storageKey: "autoTranslate",
      dispatch: (checked) =>
        this.events["change:autoTranslate"].dispatch(checked),
      apply: (value) => {
        setSettings("autoTranslate", value);
      },
    });
  }

  createAutoTranslateShortsHandler() {
    return this.createPersistedSettingHandler({
      storageKey: "autoTranslateShorts",
      dispatch: (checked) =>
        this.events["change:autoTranslateShorts"].dispatch(checked),
      apply: (value) => {
        setSettings("autoTranslateShorts", value);
      },
    });
  }

  createAutoPauseOnTranslateHandler() {
    return this.createPersistedSettingHandler({
      storageKey: "autoPauseOnTranslate",
      apply: (value) => {
        setSettings("autoPauseOnTranslate", value);
      },
    });
  }

  initUI() {
    if (this.isInitialized()) {
      throw new Error("[VOT] SettingsController is already initialized");
    }

    const getSettingsData = () => this.data;
    this.videoHandler.hotkeyController.actions = [
      {
        action: () => this.videoHandler.uiManager.handleTranslationBtnClick(),
        get hotkey() {
          return getSettingsData().translationHotkey;
        },
        localizationPhrase: "translateVideo",
        settingsKey: "translationHotkey",
        onchange: this.createPersistedSettingHandler({
          storageKey: "translationHotkey",
        }),
      },
      {
        action: () => this.videoHandler.toggleSubtitlesForCurrentLangPair(),
        get hotkey() {
          return getSettingsData().subtitlesHotkey;
        },
        localizationPhrase: "VOTSubtitles",
        settingsKey: "subtitlesHotkey",
        onchange: this.createPersistedSettingHandler({
          storageKey: "subtitlesHotkey",
        }),
      },
      ...(isPiPAvailable()
        ? [
            {
              action: () =>
                this.videoHandler.uiManager.togglePictureInPicture(),
              get hotkey() {
                return getSettingsData().pipHotkey;
              },
              localizationPhrase: "VOTPiP",
              settingsKey: "pipHotkey",
              onchange: this.createPersistedSettingHandler({
                storageKey: "pipHotkey",
              }),
            } satisfies HotkeyActionItem,
          ]
        : []),
    ];

    this.disposeSettingsDialog = render(() => {
      const [isOpen, setIsOpen] = createSignal(false);
      this.dialogOpen = isOpen;
      this.setDialogOpen = setIsOpen;
      return SettingsDialog({
        ref: (element) => {
          this.root = element;
        },
        get isOpen() {
          return isOpen();
        },
        onClose: () => setIsOpen(false),
        translation: {
          isAudioContextSupported: this.videoHandler?.isAudioContextSupported,
          isCanDetectMusic: this.videoHandler.site.host === "youtube",
          onAutoTranslateChange: this.createAutoTranslateHandler(),
          onAutoTranslateShortsChange: this.createAutoTranslateShortsHandler(),
          onAutoPauseOnTranslateChange:
            this.createAutoPauseOnTranslateHandler(),
          onAutoSubtitlesChange: this.createPersistedSettingHandler({
            storageKey: "autoSubtitles",
            dispatch: (checked) =>
              this.events["change:autoSubtitles"].dispatch(checked),
          }),
          onDontTranslateLanguagesChange: this.createPersistedSettingHandler({
            storageKey: "dontTranslateLanguages",
          }),
          onDontTranslateByYTMusicChange: this.createPersistedSettingHandler({
            storageKey: "dontTranslateByYTMusic",
          }),
          onEnabledAutoVolumeChange: this.createPersistedSettingHandler({
            storageKey: "enabledAutoVolume",
            afterPersist: () => this.videoHandler?.setupAudioSettings?.(),
          }),
          onAutoVolumeInput: this.createBufferedNumericInputHandler({
            storageKey: "autoVolume",
            dispatch: () => this.videoHandler?.setupAudioSettings?.(),
          }),
          onSmartDuckingStrengthInput: this.createBufferedNumericInputHandler({
            storageKey: "smartDuckingStrength",
            dispatch: () => this.videoHandler?.setupAudioSettings?.(),
          }),
          onEnabledSmartDuckingChange: this.createPersistedSettingHandler({
            storageKey: "enabledSmartDucking",
            afterPersist: () => this.videoHandler?.setupAudioSettings?.(),
          }),
          onTtsAdaptiveSpeedChange: this.createPersistedSettingHandler({
            storageKey: "ttsAdaptiveSpeed",
          }),
          onTtsSpeedUpChange: this.createPersistedSettingHandler({
            storageKey: "ttsSpeedUp",
          }),
          onTtsMaxSpeedInput: this.createBufferedNumericInputHandler({
            storageKey: "ttsMaxSpeed",
          }),
          onTtsLipSyncToleranceInput: this.createBufferedNumericInputHandler({
            storageKey: "ttsLipSyncTolerance",
          }),
          onTranslationSegmentMinutesInput:
            this.createBufferedNumericInputHandler({
              storageKey: "translationSegmentMinutes",
            }),
          onTtsSlowDownVideoChange: this.createPersistedSettingHandler({
            storageKey: "ttsSlowDownVideo",
          }),
          onTtsMinVideoSpeedInput: this.createBufferedNumericInputHandler({
            storageKey: "ttsMinVideoSpeed",
          }),
          onShowVideoSliderChange: this.createPersistedSettingHandler({
            storageKey: "showVideoSlider",
            dispatch: (checked) =>
              this.events["change:showVideoVolume"].dispatch(checked),
          }),
          onAudioBoosterChange: this.createPersistedSettingHandler({
            storageKey: "audioBooster",
            dispatch: (checked) =>
              this.events["change:audioBooster"].dispatch(checked),
          }),
          onSyncVolumeChange: this.createPersistedSettingHandler({
            storageKey: "syncVolume",
            dispatch: (checked) =>
              this.events["change:syncVolume"].dispatch(checked),
          }),
          onDownloadWithNameChange: this.createPersistedSettingHandler({
            storageKey: "downloadWithName",
          }),
          onSendNotifyOnCompleteChange: this.createPersistedSettingHandler({
            storageKey: "sendNotifyOnComplete",
          }),
          onTranslationServiceSelect: this.createPersistedSettingHandler({
            storageKey: "translationService",
            dispatch: (item) =>
              this.events["select:translationTextService"].dispatch(item),
          }),
          onDetectServiceSelect: this.createPersistedSettingHandler({
            storageKey: "detectService",
          }),
        },
        hotkeys: {
          hotkeyController: this.videoHandler.hotkeyController,
        },
        subtitles: {
          onResponseLanguageSubtitlesSelect: (option) =>
            this.createPersistedSettingHandler({
              storageKey: "responseLanguageSubtitles",
              dispatch: (item) =>
                this.events["select:responseLanguageSubtitles"].dispatch(item),
            })(option.value as ResponseLanguageSubtitles),
          onSubtitlesTranslationLanguageSelect:
            this.createPersistedSettingHandler({
              storageKey: "subtitlesTranslationLanguage",
            }),
          onSubtitlesDownloadFormatSelect: (option) =>
            this.createPersistedSettingHandler({
              storageKey: "subtitlesDownloadFormat",
            })(option.value as SubtitleFormat),
          onSubtitlesFontFamilySelect: this.createPersistedSettingHandler({
            storageKey: "subtitlesFontFamily",
            dispatch: (item) =>
              this.events["select:subtitlesFontFamily"].dispatch(item),
          }),
          onHighlightWordsChange: this.createPersistedSettingHandler({
            storageKey: "highlightWords",
            dispatch: (checked) =>
              this.events["change:subtitlesHighlightWords"].dispatch(checked),
          }),
          onSubtitlesSmartLayoutChange: this.createPersistedSettingHandler({
            storageKey: "subtitlesSmartLayout",
            dispatch: (checked) =>
              this.events["change:subtitlesSmartLayout"].dispatch(checked),
          }),
          onSubtitlesMaxLengthInput: this.createBufferedNumericInputHandler({
            storageKey: "subtitlesMaxLength",
            dispatch: (value) =>
              this.events["input:subtitlesMaxLength"].dispatch(value),
          }),
          onSubtitlesFontSizeInput: this.createBufferedNumericInputHandler({
            storageKey: "subtitlesFontSize",
            dispatch: (value) =>
              this.events["input:subtitlesFontSize"].dispatch(value),
          }),
          onSubtitlesOpacityInput: this.createBufferedNumericInputHandler({
            storageKey: "subtitlesOpacity",
            dispatch: (value) =>
              this.events["input:subtitlesBackgroundOpacity"].dispatch(value),
          }),
        },
        appearance: {
          onQuickActionSelect: (slot, option) =>
            this.createPersistedSettingHandler({
              storageKey: slot,
              apply: (value) => setSettings(slot, value),
            })(option.value as QuickAction),
          onAutoHideButtonDelayInput: this.createBufferedNumericInputHandler({
            storageKey: "autoHideButtonDelay",
            dispatch: (value) =>
              this.events["input:autoHideButtonDelay"].dispatch(value),
          }),
          onButtonPositionSelect: (option) =>
            this.createPersistedSettingHandler({
              storageKey: "buttonPos",
            })(option.value as Position),
          onLangSelect: async (option) => {
            const item = option.value as LangOverride;
            const result = await localizationProvider.changeLang(item);
            if (!result) {
              return;
            }
            this.data.localeUpdatedAt = await votStorage.get(
              "localeUpdatedAt",
              0,
            );
            setLocale("updatedAt", 0);
            this.events["select:menuLanguage"].dispatch(item);
          },
        },
        misc: {
          onChangeSendErrorReports: this.createPersistedSettingHandler({
            storageKey: "sendErrorReports",
          }),
        },
        footer: {
          onBugReportClick: () => this.events["click:bugReport"].dispatch(),
          onResetSettingsClick: () =>
            this.events["click:resetSettings"].dispatch(),
        },
      }) as Node;
    }, this.globalPortal);
    if (!this.root) {
      this.disposeSettingsDialog();
      this.disposeSettingsDialog = undefined;
      throw new Error("[VOT] Settings dialog did not expose a root element");
    }
    this.initialized = true;
    return this;
  }
  initUIEvents() {
    if (!this.isInitialized()) {
      throw new Error("[VOT] SettingsController isn't initialized");
    }
    return this;
  }
  addEventListener<K extends keyof SettingsControllerEventMap>(
    type: K,
    listener: (...data: SettingsControllerEventMap[K]) => void,
  ): this {
    this.events[type].addListener(listener);
    return this;
  }
  removeEventListener<K extends keyof SettingsControllerEventMap>(
    type: K,
    listener: (...data: SettingsControllerEventMap[K]) => void,
  ): this {
    this.events[type].removeListener(listener);
    return this;
  }
  private doReleaseUI(): void {
    this.disposeSettingsDialog?.();
    this.disposeSettingsDialog = undefined;
    this.root?.remove();
    this.dialogOpen = undefined;
    this.setDialogOpen = undefined;
    this.root = undefined;
    this.videoHandler.hotkeyController.actions = [];
  }
  private doReleaseUIEvents(): void {
    this.flushStoragePersists();
    for (const event of Object.values(this.events)) event.clear();
  }
  release() {
    if (!this.isInitialized()) {
      return this;
    }

    this.doReleaseUIEvents();
    this.doReleaseUI();
    this.initialized = false;
    return this;
  }
  open() {
    if (!this.isInitialized())
      throw new Error("[VOT] SettingsController isn't initialized");
    this.setDialogOpen(true);
    return this;
  }
  close() {
    if (!this.isInitialized())
      throw new Error("[VOT] SettingsController isn't initialized");
    this.setDialogOpen(false);
    return this;
  }
  isOpen() {
    return this.dialogOpen?.() ?? false;
  }
}
