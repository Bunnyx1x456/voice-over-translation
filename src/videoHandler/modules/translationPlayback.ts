import type { RequestLang, ResponseLang } from "@vot.js/shared/types/data";
import { getFreeLipSyncController } from "#modules/freePipeline/freeLipSyncPlayer.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import { notifyTranslationFailureIfNeeded } from "../../core/translationErrors";
import { t } from "../../localization/localizationProvider";
import { captureException } from "../../modules/telemetry/client";
import {
  getAudioFailureTags,
  getTranslationTags,
} from "../../modules/telemetry/context";
import type { VideoData } from "../../types/videoHandler";
import debug from "../../utils/debug";
import type { VideoHandler } from "../../VideoHandler";
import VOTLocalizedError from "../../VOTLocalizedError";
import {
  getIndexedSubtitleDescriptors,
  pickBestSubtitlesIndex,
} from "./subtitlesShared";
import {
  requestTranslationAudio,
  setTranslationCacheValue,
  type TranslationAudioResult,
  updateTranslationIfFresh,
  withStaleGuard,
} from "./translationShared";
import type {
  ActionContext,
  ApplyTranslationSourceResult,
} from "./translationTypes";

export function pauseVideoForTranslation(
  handler: VideoHandler,
): (() => void) | undefined {
  if (!handler.data?.autoPauseOnTranslate) return;
  if (handler.pausedByTranslation) return;
  if (handler.video.paused || handler.video.ended) return;

  handler.pausedByTranslation = true;
  const onPlay = () => {
    handler.pausedByTranslation = false;
  };
  handler.video.addEventListener("play", onPlay, { once: true });
  handler.video.pause();
  return () => handler.video.removeEventListener("play", onPlay);
}

function isPageHidden(): boolean {
  return (
    typeof document !== "undefined" && document.visibilityState === "hidden"
  );
}

function isVideoInPictureInPicture(handler: VideoHandler): boolean {
  return (
    typeof document !== "undefined" &&
    document.pictureInPictureElement === handler.video
  );
}

function playVideoAfterTranslation(handler: VideoHandler): void {
  handler.pausedByTranslation = false;
  if (!handler.hasActiveSource()) return;
  handler.video.play().catch((playErr) => {
    debug.log("[translateFunc] Failed to resume video", playErr);
  });
}

function deferResumeUntilPageVisible(handler: VideoHandler): void {
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => {
    controller.abort();
    if (handler.cancelDeferredTranslationResume === cancel) {
      handler.cancelDeferredTranslationResume = null;
    }
  };
  handler.cancelDeferredTranslationResume = cancel;

  handler.video.addEventListener(
    "play",
    () => {
      handler.pausedByTranslation = false;
      cancel();
    },
    { signal },
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (isPageHidden()) return;
      cancel();
      playVideoAfterTranslation(handler);
    },
    { signal },
  );
}

export function cancelDeferredTranslationResume(handler: VideoHandler): void {
  if (!handler.cancelDeferredTranslationResume) return;
  handler.cancelDeferredTranslationResume();
  handler.pausedByTranslation = false;
}

export function resumeVideoAfterTranslation(handler: VideoHandler): void {
  if (!handler.pausedByTranslation) return;
  handler.cancelDeferredTranslationResume?.();
  if (
    handler.hasActiveSource() &&
    isPageHidden() &&
    !isVideoInPictureInPicture(handler)
  ) {
    deferResumeUntilPageVisible(handler);
    return;
  }
  playVideoAfterTranslation(handler);
}

async function requestApplyAndCacheTranslation(
  self: VideoHandler,
  options: {
    videoData: VideoData;
    requestLang: RequestLang;
    responseLang: ResponseLang;
    actionContext: ActionContext;
    cacheKey: string;
    cacheVideoId: string;
    cacheRequestLang: string;
    cacheResponseLang: string;
    onBeforeCache?: (result: TranslationAudioResult) => Promise<void> | void;
    onTranslationWaiting?: () => void;
  },
): Promise<TranslationAudioResult | null> {
  const safeResponseLang = sanitizeTargetLang(options.responseLang, "uk");
  const translateRes = await requestTranslationAudio(self.translationHandler, {
    videoData: options.videoData,
    requestLang: options.requestLang,
    responseLang: safeResponseLang,
    signal: self.actionsAbortController.signal,
    onTranslationWaiting: options.onTranslationWaiting,
  });
  if (!translateRes) return null;

  const updated = await updateTranslationIfFresh({
    url: translateRes.url,
    actionContext: options.actionContext,
    usedLivelyVoice: translateRes.usedLivelyVoice,
    isActionStale: (ctx) => self.isActionStale(ctx),
    updateTranslation: (url, ctx, usedLivelyVoice) =>
      self.updateTranslation(url, ctx, usedLivelyVoice),
  });
  if (!updated) return null;

  if (options.onBeforeCache) {
    await options.onBeforeCache(translateRes);
  }

  setTranslationCacheValue({
    cacheKey: options.cacheKey,
    setTranslation: (key, value) =>
      self.cacheManager.setTranslation(key, value),
    videoId: options.cacheVideoId,
    requestLang: options.cacheRequestLang,
    responseLang: safeResponseLang,
    fallbackUrl: translateRes.url,
    downloadTranslationUrl: self.downloadTranslation?.url,
    usedLivelyVoice: translateRes.usedLivelyVoice,
  });

  return translateRes;
}

async function applyTranslationSource(
  handler: VideoHandler,
  sourceUrl: string,
  actionContext?: ActionContext,
): Promise<ApplyTranslationSourceResult> {
  const controller = getFreeLipSyncController(handler);
  try {
    if (
      controller.src !== sourceUrl &&
      !(await controller.activate(sourceUrl, handler.activeSubtitles))
    ) {
      throw new VOTLocalizedError("requestTranslationFailed");
    }
    if (handler.isActionStale(actionContext)) {
      controller.stop();
      return { status: "stale" };
    }
    if (!handler.video.paused) {
      controller.syncToVideoTime("playing");
    }
    return { status: "success" };
  } catch (error) {
    return { status: "error", error };
  }
}

function getTranslationActiveVoiceLabel(usedLivelyVoice?: boolean): string {
  return t(usedLivelyVoice ? "VOTLiveVoicesTitle" : "VOTStandardVoicesTitle");
}

export async function updateTranslation(
  this: VideoHandler,
  audioUrl: string,
  actionContext?: ActionContext,
  usedLivelyVoice = this.data?.useLivelyVoice !== false,
): Promise<void> {
  await this.waitForPendingStopTranslate();
  if (this.isActionStale(actionContext)) return;
  const applyResult = await applyTranslationSource(
    this,
    audioUrl,
    actionContext,
  );
  if (applyResult.status === "stale") return;

  if (applyResult.status === "error") {
    captureException(applyResult.error, {
      source: "audio",
      operation: "loadTranslationAudio",
      dedupeKey: this.videoData?.videoId,
      redactedMessage: "Translation audio failed to load",
      tags: {
        ...getTranslationTags(this),
        ...getAudioFailureTags(applyResult.error, "playback"),
      },
    });
    this.updateTranslationErrorMsg(applyResult.error);
    return;
  }

  this.clearVolumeLinkState();
  this.setupAudioSettings();
  this.transformBtn("success", getTranslationActiveVoiceLabel(usedLivelyVoice));
  this.afterUpdateTranslation(audioUrl);
}

export function syncTranslationPlaybackVolume(this: VideoHandler): void {
  const volume =
    this.uiManager.votOverlayView?.overlayViewControls?.getTranslationVolume() ??
    this.data?.defaultVolume ??
    100;
  getFreeLipSyncController(this).volume = volume / 100;
}

export async function translateFunc(
  this: VideoHandler,
  VIDEO_ID: string,
  _isStream: boolean,
  requestLang: string,
  responseLang: string,
): Promise<void> {
  await this.waitForPendingStopTranslate();
  await this.videoValidator();

  if (this.actionsAbortController?.signal?.aborted) {
    this.resetActionsAbortController("translateFunc");
  }
  const overlayView = this.uiManager.votOverlayView;
  if (!overlayView?.overlayViewControls) {
    return;
  }
  overlayView.overlayViewControls.setIsLoading(true);
  this.volumeOnStart = this.getVideoVolume();
  if (!VIDEO_ID) {
    this.updateTranslationErrorMsg(
      new VOTLocalizedError("VOTNoVideoIDFound"),
      this.actionsAbortController.signal,
    );
    return;
  }
  const videoData = this.videoData;
  if (!videoData) {
    this.updateTranslationErrorMsg(
      new VOTLocalizedError("VOTNoVideoIDFound"),
      this.actionsAbortController.signal,
    );
    return;
  }

  const safeResponseLang = sanitizeTargetLang(responseLang, "uk");
  const cacheKey = this.getTranslationCacheKey(
    VIDEO_ID,
    requestLang,
    safeResponseLang,
  );
  const activeKey = `video_${cacheKey}`;

  if (this.activeTranslation?.key === activeKey) {
    await this.activeTranslation.promise;
    return;
  }

  this.hadAsyncWait = false;

  const actionContext: ActionContext = {
    gen: this.actionsGeneration,
    videoId: VIDEO_ID,
  };

  let cleanupPauseListener: (() => void) | undefined;

  const translationPromise = (async () => {
    if (this.isActionStale(actionContext)) {
      return;
    }
    const reqLang = requestLang as RequestLang;
    const resLang = safeResponseLang as ResponseLang;
    const applyTranslationUrl = async (
      url: string,
      usedLivelyVoice?: boolean,
    ) => await this.updateTranslation(url, actionContext, usedLivelyVoice);
    const cachedEntry = this.cacheManager.getTranslation(cacheKey);
    if (cachedEntry?.url) {
      const applied = await withStaleGuard(
        actionContext,
        (ctx) => this.isActionStale(ctx),
        () => applyTranslationUrl(cachedEntry.url, cachedEntry.useLivelyVoice),
      );
      if (!applied) return;
      return;
    }

    await requestApplyAndCacheTranslation(this, {
      videoData,
      requestLang: reqLang,
      responseLang: resLang,
      actionContext,
      cacheKey,
      cacheVideoId: VIDEO_ID,
      cacheRequestLang: requestLang,
      cacheResponseLang: safeResponseLang,
      onTranslationWaiting: () => {
        cleanupPauseListener = pauseVideoForTranslation(this);
      },
      onBeforeCache: () => {
        const preferredSubtitleLanguage = this.getPreferredSubtitlesLanguage(
          videoData.detectedLanguage,
          safeResponseLang,
        );
        if (!preferredSubtitleLanguage) {
          return;
        }
        const subsCacheKey = this.videoData
          ? this.getSubtitlesCacheKey(
              VIDEO_ID,
              this.videoData.detectedLanguage,
              preferredSubtitleLanguage,
            )
          : null;
        const cachedSubs = subsCacheKey
          ? this.cacheManager.getSubtitles(subsCacheKey)
          : null;
        const hasMatchingSubtitle =
          Array.isArray(cachedSubs) &&
          pickBestSubtitlesIndex(
            getIndexedSubtitleDescriptors(cachedSubs),
            videoData.detectedLanguage,
            preferredSubtitleLanguage,
          ) != null;
        if (!hasMatchingSubtitle) {
          if (subsCacheKey) this.cacheManager.deleteSubtitles(subsCacheKey);
          this.subtitles = [];
          this.subtitlesCacheKey = null;
        }
      },
    });
  })();

  this.activeTranslation = {
    key: activeKey,
    promise: translationPromise,
  };

  try {
    return await translationPromise;
  } catch (err) {
    captureException(err, {
      source: "playback",
      operation: "translateFunc",
      dedupeKey: VIDEO_ID,
      tags: getTranslationTags(this, {
        from: requestLang,
        to: safeResponseLang,
      }),
    });
    this.hadAsyncWait = notifyTranslationFailureIfNeeded({
      aborted: this.actionsAbortController.signal.aborted,
      notificationsEnabled: Boolean(this.data?.sendNotifyOnComplete),
      hadAsyncWait: this.hadAsyncWait,
      videoId: VIDEO_ID,
      error: err,
      notify: (params) => this.notifier.translationFailed(params),
    });
    throw err;
  } finally {
    if (this.activeTranslation?.promise === translationPromise) {
      this.activeTranslation = null;
    }
    if (!this.activeTranslation) {
      cleanupPauseListener?.();
      resumeVideoAfterTranslation(this);
    }

    const isLoading =
      this.uiManager.votOverlayView.overlayViewControls?.getIsLoading();
    if (!this.activeTranslation && isLoading && !this.hasActiveSource()) {
      this.transformBtn("none", t("translateVideo"));
    }
  }
}
