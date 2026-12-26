import type { ServiceConf } from "@vot.js/ext/types/service";
import type { RequestLang, ResponseLang } from "@vot.js/shared/types/data";
import { CacheManager } from "#modules/cache/manager.ts";
import { getFreeLipSyncController } from "#modules/freePipeline/freeLipSyncPlayer.ts";
import { getLiveSpeech } from "#modules/freePipeline/liveSpeech.ts";
import { FullscreenHelper } from "#modules/fullscreen/helper.ts";
import { getHostElement } from "#utils/dom.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { isYouTubeShorts } from "./core/hostPolicies";
import { resolveOverlayMountTargets } from "./core/overlayMountTargets";
import { VOTTranslationHandler } from "./core/translationHandler";
import { TranslationOrchestrator } from "./core/translationOrchestrator";
import { VideoLifecycleController } from "./core/videoLifecycleController";
import { createVideoLifecycleHost } from "./core/videoLifecycleHost";
import { VOTVideoManager } from "./core/videoManager";
import { t } from "./localization/localizationProvider";
import { HotkeyController } from "./modules/hotkeys/controller";
import { Notifier } from "./notify";
import { SubtitlesWidget } from "./subtitles/widget";
import type { ResponseLanguageSubtitles, StorageData } from "./types/storage";
import type { ProcessedSubtitles } from "./types/subtitles";
import type { OverlayMount } from "./types/uiManager";
import type { VideoData } from "./types/videoHandler";
import { UIManager } from "./ui/manager";
import { isSameOverlayMount } from "./ui/mount";
import { OverlayVisibilityController } from "./ui/overlayVisibilityController";
import debug from "./utils/debug";
import { getEnvironmentInfo as getEnvironmentInfoImpl } from "./utils/environment";
import { getErrorMessage } from "./utils/errors";
import {
  createIntervalIdleChecker,
  type IntervalIdleChecker,
} from "./utils/intervalIdleChecker";
import { calculatedResLang } from "./utils/utils";
import {
  clampPercentInt,
  snapVolume01,
  volume01ToPercent,
} from "./utils/volume";
import VOTLocalizedError from "./VOTLocalizedError";
import {
  getAutoHideDelay as getAutoHideDelayImpl,
  initExtraEvents as initExtraEventsImpl,
  isOverlayInteractiveNode as isOverlayInteractiveNodeImpl,
  rebindOverlayVisibilityTargets as rebindOverlayVisibilityTargetsImpl,
  releaseExtraEvents as releaseExtraEventsImpl,
} from "./videoHandler/modules/events";
import { init as initVideoHandler } from "./videoHandler/modules/init";
import {
  changeSubtitlesLang as changeSubtitlesLangImpl,
  enableSubtitlesForCurrentLangPair as enableSubtitlesForCurrentLangPairImpl,
  ensureSubtitlesForCurrentLangPair as ensureSubtitlesForCurrentLangPairImpl,
  loadSubtitles as loadSubtitlesImpl,
  refreshAutoSubtitlesForCurrentLangPair as refreshAutoSubtitlesForCurrentLangPairImpl,
  resolveSubtitlesLanguage,
  toggleSubtitlesForCurrentLangPair as toggleSubtitlesForCurrentLangPairImpl,
  updateSubtitlesLangSelect as updateSubtitlesLangSelectImpl,
} from "./videoHandler/modules/subtitles";
import {
  applyManualVideoVolumeOverride as applyManualVideoVolumeOverrideImpl,
  cancelDeferredTranslationResume as cancelDeferredTranslationResumeImpl,
  setupAudioSettings as setupAudioSettingsImpl,
  stopSmartVolumeDucking as stopSmartVolumeDuckingImpl,
  syncTranslationPlaybackVolume as syncTranslationPlaybackVolumeImpl,
  translateFunc as translateFuncImpl,
  updateTranslation as updateTranslationImpl,
} from "./videoHandler/modules/translation";
import {
  type ApplyVolumeLinkDeltaResult,
  applyVolumeLinkDelta,
  syncTranslationLinkSnapshot,
  syncVideoLinkSnapshot,
} from "./videoHandler/volumeLink";

const RESOLVED_VOID_PROMISE: Promise<void> = Promise.resolve();

function getWebkitAudioContext(): typeof AudioContext | undefined {
  return (
    globalThis as typeof globalThis & {
      webkitAudioContext?: typeof AudioContext;
    }
  ).webkitAudioContext;
}

type InternalVideoVolumeSetHistoryEntry = {
  at: number;
  percent: number;
  suppressMs: number;
};

type DownloadTranslationState = {
  url: string;
  videoId: string;
};

type MountCache = {
  container: HTMLElement;
  base: HTMLElement;
  root: HTMLElement | ShadowRoot;
  portalContainer: HTMLElement;
  subtitlesMountContainer: HTMLElement | ShadowRoot;
  fullscreenRoot: HTMLElement | ShadowRoot | null;
};

export class VideoHandler {
  video!: HTMLVideoElement;
  container!: HTMLElement;
  site!: ServiceConf;

  translateFromLang: RequestLang = "auto";
  autoSourceLanguageOverrideVideoId?: string;
  translateToLang: ResponseLang = calculatedResLang;

  data?: Partial<StorageData>;
  videoData?: VideoData;

  firstPlay = true;
  audioContext?: AudioContext;

  abortController!: AbortController;
  actionsAbortController!: AbortController;

  actionsGeneration = 0;

  notifier: Notifier = new Notifier();

  cacheManager!: CacheManager;
  downloadTranslation: DownloadTranslationState | null = null;

  volumeOnStart?: number;
  autoVolumeMutedOnStart?: boolean;

  volumeLinkState = {
    initialized: false,
    lastVideoPercent: 0,
    lastTranslationPercent: 0,
  };

  internalVideoVolumeSetAt = 0;
  internalVideoVolumeSetPercent: number | null = null;
  internalVideoVolumeSuppressionMs = 250;
  internalVideoVolumeSetHistory: InternalVideoVolumeSetHistoryEntry[] = [];
  internalVideoVolumeSetHistoryLimit = 48;

  smartVolumeDuckingInterval?: ReturnType<typeof setTimeout>;
  smartVolumeDuckingBaseline?: number;
  smartVolumeLastApplied?: number;

  smartVolumeLastTickAt = 0;
  smartVolumeLastSoundAt = 0;
  smartVolumeRmsMissingSinceAt: number | null = null;

  smartVolumeRmsEnvelope = 0;

  smartVolumeSpeechGateOpen = false;
  smartVolumeIsDucked = false;
  hadAsyncWait = false;

  pausedByTranslation = false;
  cancelDeferredTranslationResume: (() => void) | null = null;

  subtitles: any[] = [];
  subtitlesCacheKey: string | null = null;
  subtitlesWidget?: SubtitlesWidget;

  activeTranslation: { key: string; promise: Promise<unknown> } | null = null;
  stopTranslatePromise: Promise<void> | null = null;

  interactionChecker!: IntervalIdleChecker;
  uiManager!: UIManager;
  overlayVisibility!: OverlayVisibilityController;
  overlayVisibilityTargetsAbortController?: AbortController;
  translationOrchestrator!: TranslationOrchestrator;
  lifecycleController!: VideoLifecycleController;
  translationHandler!: VOTTranslationHandler;
  videoManager!: VOTVideoManager;
  hotkeyController: HotkeyController;

  /** Субтитри, які зараз показано або озвучено */
  activeSubtitles: ProcessedSubtitles | null = null;

  syncVolumeObserver?: MutationObserver;

  initialized = false;

  private mountCache?: MountCache;
  fullscreenHelper?: FullscreenHelper;

  private getFullscreenOverlayRoot(): HTMLElement | ShadowRoot | null {
    return this.fullscreenHelper?.getOverlayRoot() ?? null;
  }

  private getOverlayMountPoints(container: HTMLElement = this.container): {
    root: HTMLElement | ShadowRoot;
    portalContainer: HTMLElement;
    subtitlesMountContainer: HTMLElement | ShadowRoot;
    fullscreenRoot: HTMLElement | ShadowRoot | null;
  } {
    const fullscreenRoot = this.getFullscreenOverlayRoot();
    const { base, root, portalContainer, subtitlesMountContainer } =
      resolveOverlayMountTargets({
        container,
        site: this.site,
        fullscreenRoot,
      });

    const cache = this.mountCache;
    if (
      cache?.container === container &&
      cache.base === base &&
      cache.subtitlesMountContainer === subtitlesMountContainer &&
      cache.fullscreenRoot === fullscreenRoot &&
      (cache.root.isConnected ?? document.documentElement.contains(cache.root))
    ) {
      return {
        root: cache.root,
        portalContainer: cache.portalContainer,
        subtitlesMountContainer: cache.subtitlesMountContainer,
        fullscreenRoot: cache.fullscreenRoot,
      };
    }

    this.mountCache = {
      container,
      base,
      root,
      portalContainer,
      subtitlesMountContainer,
      fullscreenRoot,
    };
    return { root, portalContainer, subtitlesMountContainer, fullscreenRoot };
  }

  private getOverlayMount(
    container: HTMLElement = this.container,
  ): OverlayMount {
    const { root, portalContainer, subtitlesMountContainer } =
      this.getOverlayMountPoints(container);
    return {
      root,
      portalContainer,
      subtitlesMountContainer,
    };
  }

  getTranslationCacheKey(videoId: string, from: string, to: string): string {
    const safeTo = sanitizeTargetLang(to, "uk");
    const useLivelyVoice =
      this.isLivelyVoiceAllowed(safeTo) && this.data?.useLivelyVoice;
    return `${videoId}_${from}_${safeTo}_${useLivelyVoice}`;
  }

  getSubtitlesCacheKey(
    videoId: string,
    detectedLanguage: string,
    subtitleLanguage: string,
  ): string {
    return `${videoId}_${detectedLanguage}_${subtitleLanguage}_${this.data?.useLivelyVoice !== false}`;
  }

  getPreferredSubtitlesLanguage(
    detectedLanguage: string = this.videoData?.detectedLanguage ?? "auto",
    responseLanguage: string = this.videoData?.responseLanguage ??
      this.translateToLang,
    preference: ResponseLanguageSubtitles | undefined = this.data
      ?.responseLanguageSubtitles,
  ): string | undefined {
    const safeResLang = sanitizeTargetLang(responseLanguage, "uk");
    return (
      resolveSubtitlesLanguage(preference, detectedLanguage, safeResLang) ??
      safeResLang ??
      detectedLanguage
    );
  }

  isActionStale(actionContext?: { gen: number; videoId: string }): boolean {
    if (!actionContext) return false;
    return (
      this.actionsGeneration !== actionContext.gen ||
      this.videoData?.videoId !== actionContext.videoId
    );
  }

  resetActionsAbortController(reason?: any): void {
    try {
      this.actionsAbortController?.abort(reason);
    } catch {
      // ignore
    }
    this.actionsAbortController = new AbortController();
    this.actionsGeneration++;
  }

  constructor(
    video: HTMLVideoElement,
    container: HTMLElement,
    site: ServiceConf,
  ) {
    logger.log(
      "[VideoHandler] add video",
      video,
      "container",
      container,
      "site",
      site,
    );
    this.video = video;
    this.container = container;
    this.site = site;
    this.abortController = new AbortController();
    this.actionsAbortController = new AbortController();
    this.cacheManager = new CacheManager();
    this.interactionChecker = createIntervalIdleChecker();
    this.interactionChecker.start();
    const mount = this.getOverlayMount(container);
    this.uiManager = new UIManager({
      mount,
      data: this.data,
      videoHandler: this,
      intervalIdleChecker: this.interactionChecker,
    });
    this.overlayVisibility = new OverlayVisibilityController({
      checker: this.interactionChecker,
      getOverlayView: () => this.uiManager.votOverlayView ?? null,
      getAutoHideDelay: () => this.getAutoHideDelay(),
      isInteractiveNode: (node: Node) => this.isOverlayInteractiveNode(node),
    });
    this.translationOrchestrator = new TranslationOrchestrator({
      isFirstPlay: () => this.firstPlay,
      setFirstPlay: (next: boolean) => {
        this.firstPlay = next;
      },
      isAutoTranslateEnabled: () => this.isAutoTranslateEnabled(),
      getVideoId: () => this.videoData?.videoId,
      scheduleAutoTranslate: () => this.runAutoTranslate(),
      isMobileYouTubeMuted: () =>
        this.site.host === "youtube" &&
        this.site.additionalData === "mobile" &&
        this.video.muted,
      setMuteWatcher: (callback: () => void) => {
        let done = false;
        const fireOnce = () => {
          if (done) return;
          done = true;
          this.video.removeEventListener("volumechange", onVolumeChange);
          callback();
        };

        const onVolumeChange = () => {
          if (!this.video.muted) {
            fireOnce();
          }
        };

        this.video.addEventListener("volumechange", onVolumeChange, {
          signal: this.abortController.signal,
        });

        queueMicrotask(() => {
          if (!this.video.muted) {
            fireOnce();
          }
        });
      },
    });
    this.lifecycleController = new VideoLifecycleController(
      createVideoLifecycleHost(this, (value) => this.getOverlayMount(value)),
    );
    this.translationHandler = new VOTTranslationHandler(this);
    this.videoManager = new VOTVideoManager(this);
    this.hotkeyController = new HotkeyController();

    this.fullscreenHelper = new FullscreenHelper({
      container: this.container,
      video: this.video,
    });

    this.fullscreenHelper.addFullscreenChangeListener(() => {
      this.refreshOverlayMount();
    });
  }

  getSubtitlesWidget() {
    if (!this.subtitlesWidget) {
      const { subtitlesMountContainer } = this.getOverlayMountPoints();
      this.subtitlesWidget = new SubtitlesWidget(
        this.video,
        this.uiManager.votOverlayView?.root ?? subtitlesMountContainer,
        this.interactionChecker,
      );
      this.applySavedSubtitlesWidgetSettings(this.subtitlesWidget);
    }
    return this.subtitlesWidget;
  }

  private applySavedSubtitlesWidgetSettings(widget: SubtitlesWidget): void {
    if (!this.data) {
      return;
    }

    widget.setSmartLayout(
      typeof this.data.subtitlesSmartLayout === "boolean"
        ? this.data.subtitlesSmartLayout
        : true,
    );

    if (typeof this.data.subtitlesMaxLength === "number") {
      widget.setMaxLength(this.data.subtitlesMaxLength);
    }
    if (typeof this.data.highlightWords === "boolean") {
      widget.setHighlightWords(this.data.highlightWords);
    }
    if (typeof this.data.subtitlesFontSize === "number") {
      widget.setFontSize(this.data.subtitlesFontSize);
    }
    if (typeof this.data.subtitlesFontFamily === "string") {
      widget.setFontFamily(this.data.subtitlesFontFamily);
    }
    if (typeof this.data.subtitlesOpacity === "number") {
      widget.setOpacity(this.data.subtitlesOpacity);
    }
  }

  hasSubtitlesWidget() {
    return Boolean(this.subtitlesWidget);
  }

  resetSubtitlesWidget() {
    if (this.hasSubtitlesWidget()) {
      this.subtitlesWidget?.release();
      this.subtitlesWidget = undefined;
    }
  }

  get uiRoot(): HTMLElement {
    const root = this.getOverlayMountPoints().root;
    return getHostElement(root);
  }

  get portalContainer() {
    return this.getOverlayMountPoints().portalContainer;
  }

  getEventContainer() {
    if (!this.site.eventSelector) return this.container;
    return (
      (document.querySelector(this.site.eventSelector) as HTMLElement | null) ??
      this.container
    );
  }

  /** Shorts мають власний перемикач */
  isAutoTranslateEnabled(): boolean {
    return Boolean(
      isYouTubeShorts(this.site.host)
        ? this.data?.autoTranslateShorts
        : this.data?.autoTranslate,
    );
  }

  async runAutoTranslate() {
    await this.videoManager.videoValidator();
    await this.uiManager.handleTranslationBtnClick();
  }

  getAudioContext() {
    if (this.audioContext) return this.audioContext;
    if (!this.isAudioContextSupported) return undefined;
    try {
      const AudioContextClass =
        globalThis.AudioContext ?? getWebkitAudioContext();
      this.audioContext = new AudioContextClass();
      return this.audioContext;
    } catch (err) {
      logger.warn("Failed to init AudioContext, falling back:", err);
      return undefined;
    }
  }

  get isAudioContextSupported() {
    return (
      globalThis.AudioContext !== undefined ||
      getWebkitAudioContext() !== undefined
    );
  }

  isLikelyInternalVideoVolumeChange(observedPercent: number) {
    const now = Date.now();
    const history = this.internalVideoVolumeSetHistory;
    if (history.length > 0) {
      const recentHistory = history.filter(
        (entry) => now - entry.at <= entry.suppressMs,
      );
      history.splice(0, history.length, ...recentHistory);
      return recentHistory.some(
        (entry) => Math.abs(observedPercent - entry.percent) <= 1,
      );
    }

    if (this.internalVideoVolumeSetPercent === null) return false;

    const ageMs = now - this.internalVideoVolumeSetAt;
    if (ageMs > this.internalVideoVolumeSuppressionMs) return false;

    return Math.abs(observedPercent - this.internalVideoVolumeSetPercent) <= 1;
  }

  init(): Promise<void> {
    return initVideoHandler.call(this);
  }

  transformBtn(status: "none" | "success" | "error", text: string): this {
    this.uiManager.transformBtn(status, text);
    return this;
  }

  /** Чи увімкнено зараз озвучку перекладу */
  hasActiveSource(): boolean {
    return getFreeLipSyncController(this).isActive;
  }

  initExtraEvents() {
    return initExtraEventsImpl.call(this);
  }

  refreshOverlayMount(): void {
    this.mountCache = undefined;

    if (this.fullscreenHelper) {
      this.fullscreenHelper.updateContainer(this.container);
      this.fullscreenHelper.updateVideo(this.video);
    }

    const nextMount = this.getOverlayMount(this.container);
    const mountChanged = !isSameOverlayMount(this.uiManager.mount, nextMount);
    this.uiManager.updateMount(nextMount);
    if (!mountChanged) {
      return;
    }
    this.rebindOverlayVisibilityTargets();
  }

  rebindOverlayVisibilityTargets = rebindOverlayVisibilityTargetsImpl;

  setCanPlay = () => this.lifecycleController.setCanPlay();

  isOverlayInteractiveNode(node: unknown): boolean {
    return isOverlayInteractiveNodeImpl.call(this, node);
  }

  getAutoHideDelay(): number {
    return getAutoHideDelayImpl.call(this);
  }

  changeSubtitlesLang: (subs: string) => Promise<this> =
    changeSubtitlesLangImpl as unknown as (subs: string) => Promise<this>;

  updateSubtitlesLangSelect = updateSubtitlesLangSelectImpl;

  ensureSubtitlesForCurrentLangPair = ensureSubtitlesForCurrentLangPairImpl;

  loadSubtitles = loadSubtitlesImpl;

  enableSubtitlesForCurrentLangPair() {
    return enableSubtitlesForCurrentLangPairImpl.call(this);
  }

  refreshAutoSubtitlesForCurrentLangPair() {
    return refreshAutoSubtitlesForCurrentLangPairImpl.call(this);
  }

  toggleSubtitlesForCurrentLangPair() {
    return toggleSubtitlesForCurrentLangPairImpl.call(this);
  }

  /**
   * Живі/багатоголосі голоси доступні для ВСІХ мов перекладу (окрім забороненої 'ru').
   */
  isLivelyVoiceAllowed(
    responseLang: ResponseLang = this.videoData?.responseLanguage ??
      this.translateToLang,
  ) {
    return String(responseLang).toLowerCase() !== "ru";
  }

  getVideoVolume = () => this.videoManager.getVideoVolume();

  setVideoVolume(
    volume: number,
    options: {
      preserveYoutubeVolumeStorage?: boolean;
      suppressSyncMs?: number;
    } = {},
  ): this {
    const snapped = snapVolume01(volume);
    const suppressSyncMs =
      typeof options.suppressSyncMs === "number" &&
      Number.isFinite(options.suppressSyncMs)
        ? Math.max(0, options.suppressSyncMs)
        : this.internalVideoVolumeSuppressionMs;
    const now = Date.now();
    const percent = volume01ToPercent(snapped);

    this.internalVideoVolumeSetAt = now;
    this.internalVideoVolumeSetPercent = percent;
    this.internalVideoVolumeSetHistory.push({
      at: now,
      percent,
      suppressMs: suppressSyncMs,
    });
    this.internalVideoVolumeSetHistory.splice(
      0,
      Math.max(
        0,
        this.internalVideoVolumeSetHistory.length -
          this.internalVideoVolumeSetHistoryLimit,
      ),
    );

    this.videoManager.setVideoVolume(snapped, {
      preserveYoutubeVolumeStorage: options.preserveYoutubeVolumeStorage,
    });
    return this;
  }

  setVideoMuted(muted: boolean): this {
    this.videoManager.setVideoMuted(muted);
    return this;
  }

  onVideoVolumeSliderSynced(volumePercent: number) {
    const normalized = clampPercentInt(volumePercent);

    if (!this.volumeLinkState.initialized) {
      syncVideoLinkSnapshot(this.volumeLinkState, normalized);
      return;
    }

    if (
      this.data?.syncVolume &&
      this.hasActiveSource() &&
      !this.isLikelyInternalVideoVolumeChange(normalized)
    ) {
      return;
    }

    syncVideoLinkSnapshot(this.volumeLinkState, normalized);
  }

  onTranslationVolumeSliderSynced(volumePercent: number) {
    syncTranslationLinkSnapshot(this.volumeLinkState, volumePercent);
  }

  resetVolumeLinkState(videoPercent: number, translationPercent: number): void {
    syncVideoLinkSnapshot(this.volumeLinkState, videoPercent);
    syncTranslationLinkSnapshot(this.volumeLinkState, translationPercent);
    this.volumeLinkState.initialized = true;
  }

  clearVolumeLinkState(): void {
    this.volumeLinkState.initialized = false;
    this.volumeLinkState.lastVideoPercent = 0;
    this.volumeLinkState.lastTranslationPercent = 0;
  }

  isMuted = () => this.videoManager.isMuted();

  syncVideoVolumeSlider = () => this.videoManager.syncVideoVolumeSlider();

  setSelectMenuValues = (from: string, to: string): void => {
    this.videoManager.setSelectMenuValues(
      from as RequestLang,
      sanitizeTargetLang(to, "uk"),
    );
  };

  syncVolumeWrapper(
    fromType: "translation" | "video",
    newVolume: number,
  ): ApplyVolumeLinkDeltaResult | undefined {
    const overlayViewControls =
      this.uiManager.votOverlayView?.overlayViewControls;
    if (!overlayViewControls) {
      return undefined;
    }

    const result = applyVolumeLinkDelta({
      state: this.volumeLinkState,
      fromType,
      newVolume,
      currentVideo: overlayViewControls.getVideoVolume(),
      currentTranslation: overlayViewControls.getTranslationVolume(),
      translationMin: 0,
      translationMax: overlayViewControls.getMaxTranslationVolume(),
    });

    const { nextVideo, nextTranslation } = result;

    if (typeof nextTranslation === "number") {
      overlayViewControls.setTranslationVolume(nextTranslation);
      return result;
    }

    if (typeof nextVideo === "number") {
      overlayViewControls.setVideoVolume(nextVideo);
      this.setVideoVolume(nextVideo / 100);
    }

    return result;
  }

  getVideoData = () => this.videoManager.getVideoData();

  videoValidator = () => this.videoManager.videoValidator();

  stopTranslate(): Promise<void> {
    if (this.stopTranslatePromise !== null) {
      return this.stopTranslatePromise;
    }

    const cleanup = async () => {
      cancelDeferredTranslationResumeImpl(this);
      getFreeLipSyncController(this).stop();
      this.activeTranslation = null;
      this.uiManager.votOverlayView?.overlayViewControls?.setShowDownloadTranslation(
        false,
      );
      this.downloadTranslation = null;
      this.hadAsyncWait = false;
      this.transformBtn("none", t("translateVideo"));

      const restoreVolume =
        typeof this.smartVolumeDuckingBaseline === "number"
          ? this.smartVolumeDuckingBaseline
          : this.volumeOnStart;

      stopSmartVolumeDuckingImpl(this, { restoreVolume });
      this.volumeOnStart = undefined;
      this.autoVolumeMutedOnStart = undefined;
      this.resetActionsAbortController("stopTranslate");
    };

    const inFlight = cleanup().finally(() => {
      if (this.stopTranslatePromise === inFlight) {
        this.stopTranslatePromise = null;
      }
    });

    this.stopTranslatePromise = inFlight;
    return inFlight;
  }

  waitForPendingStopTranslate(): Promise<void> {
    return this.stopTranslatePromise ?? RESOLVED_VOID_PROMISE;
  }

  updateTranslationErrorMsg(error: unknown, signal?: AbortSignal): void {
    if (signal?.aborted) return;
    this.transformBtn(
      "error",
      error instanceof VOTLocalizedError
        ? error.localizedMessage
        : getErrorMessage(error) || t("requestTranslationFailed"),
    );
  }

  afterUpdateTranslation(audioUrl) {
    const overlayView = this.uiManager.votOverlayView;
    const overlayViewControls = overlayView?.overlayViewControls;
    const isSuccess = overlayViewControls?.getStatus() === "success";
    if (overlayViewControls) {
      overlayViewControls.setShowTranslationVolume(isSuccess);
      this.resetVolumeLinkState(
        overlayViewControls.getVideoVolume(),
        overlayViewControls.getTranslationVolume(),
      );
    } else {
      this.volumeLinkState.initialized = false;
    }

    // Розпізнане наживо можна завантажити лише як субтитри: наперед його немає
    if (
      this.videoData &&
      !this.videoData.isStream &&
      !getLiveSpeech(this.activeSubtitles)
    ) {
      overlayViewControls?.setShowDownloadTranslation(true);
      this.downloadTranslation = {
        url: audioUrl,
        videoId: this.videoData.videoId,
      };
    }
    this.syncTranslationPlaybackVolume();
    if (this.data?.sendNotifyOnComplete && this.hadAsyncWait && isSuccess) {
      this.notifier.translationCompleted(globalThis.location.hostname);
      this.hadAsyncWait = false;
    }
  }

  updateTranslation = updateTranslationImpl;

  syncTranslationPlaybackVolume() {
    return syncTranslationPlaybackVolumeImpl.call(this);
  }

  translateFunc(
    VIDEO_ID: string,
    isStream: boolean,
    requestLang: string,
    responseLang: string,
  ): Promise<void> {
    return translateFuncImpl.call(
      this,
      VIDEO_ID,
      isStream,
      requestLang,
      sanitizeTargetLang(responseLang, "uk"),
    );
  }

  setupAudioSettings() {
    return setupAudioSettingsImpl.call(this);
  }

  applyManualVideoVolumeOverride(volume: number) {
    return applyManualVideoVolumeOverrideImpl.call(this, volume);
  }

  stopTranslation = async () => {
    this.translationOrchestrator?.reset();
    this.overlayVisibility?.cancel();
    await this.stopTranslate();
    this.syncVideoVolumeSlider();
  };

  handleSrcChanged = () => this.lifecycleController.handleSrcChanged();

  async replaceVideo(video: HTMLVideoElement): Promise<void> {
    if (this.video === video) return;

    cancelDeferredTranslationResumeImpl(this);
    getFreeLipSyncController(this).stop();
    this.abortController.abort();
    this.releaseExtraEvents();

    this.video = video;
    this.abortController = new AbortController();
    this.fullscreenHelper?.updateVideo(video);
    this.resetSubtitlesWidget();
    this.initExtraEvents();
  }

  async release() {
    this.initialized = false;
    try {
      await this.stopTranslation();
    } catch (err) {
      debug.log("[VideoHandler] stopTranslation failed during release", err);
    }
    this.lifecycleController?.teardown();
    this.abortController?.abort();
    this.abortController = new AbortController();

    this.fullscreenHelper?.destroy();
    this.fullscreenHelper = undefined;

    this.overlayVisibility?.release();
    this.releaseExtraEvents();
    if (this.hasSubtitlesWidget()) {
      this.subtitlesWidget?.release();
      this.subtitlesWidget = undefined;
    }
    this.interactionChecker?.destroy();
    this.uiManager.release();
  }

  collectReportInfo() {
    const info = getEnvironmentInfoImpl();
    const detectedLanguage = this.videoData?.detectedLanguage ?? "unknown";
    const responseLanguage = this.videoData?.responseLanguage ?? "unknown";
    const additionalInfo = `<details>
<summary>Autogenerated by VOT:</summary>
<ul>
  <li>OS: ${info.os}</li>
  <li>Browser: ${info.browser}</li>
  <li>Loader: ${info.loader}</li>
  <li>Script version: ${info.scriptVersion}</li>
  <li>URL: <code>${info.url}</code></li>
  <li>Lang: <code>${detectedLanguage}</code> -> <code>${responseLanguage}</code> (Lively voice: ${this.data?.useLivelyVoice ?? false})</li>
</ul>
</details>`;
    const template = "1-bug-report-en.yml";
    return {
      template,
      os: info.os,
      "script-version": info.scriptVersion,
      "additional-info": additionalInfo,
    };
  }

  releaseExtraEvents = releaseExtraEventsImpl;
}
