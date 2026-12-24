import {
  type TranslatedVideoTranslationResponse,
  type VideoTranslationHelp,
  type VideoTranslationResponse,
  VideoTranslationStatus,
} from "@vot.js/core/types/providers/yandex";
import type { RequestLang, ResponseLang } from "@vot.js/shared/types/data";
import {
  buildFreeTtsUrl,
  getFreeLipSyncController,
} from "#modules/freePipeline/freeLipSyncPlayer.ts";
import { resolveFreeTranslatedSubtitlesForVideo } from "#modules/freePipeline/freeStt.ts";
import { unlockFreeTtsAudioContext } from "#modules/freePipeline/freeTts.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { AudioDownloader } from "../audioDownloader";
import { STREAM_TIMEOUT_MS } from "../audioDownloader/strategies/webAudioBridge";
import { t } from "../localization/localizationProvider";
import { openAuthWindow } from "../modules/auth/window";
import { captureException } from "../modules/telemetry/client";
import {
  getAudioFailureTags,
  getTranslationTags,
} from "../modules/telemetry/context";
import { deleteAccount } from "../stores/account";
import type {
  DownloadedAudioData,
  DownloadedPartialAudioData,
} from "../types/audioDownloader";
import type { VideoData } from "../types/videoHandler";
import {
  createAbortableDelay,
  createAbortableWaiter,
  NEVER_ABORTED_SIGNAL,
  throwIfAborted,
} from "../utils/abort";
import { hasAccountToken } from "../utils/account";
import debug from "../utils/debug";
import { getErrorMessage, isAbortError, makeAbortError } from "../utils/errors";
import type { VideoHandler } from "../VideoHandler";
import VOTLocalizedError from "../VOTLocalizedError";
import {
  getTranslationServerErrorMessage,
  isTranslationAuthError,
} from "./translationAuthError";
import { mapVotClientErrorForUi } from "./translationClientError";
import { notifyTranslationFailureIfNeeded } from "./translationErrors";
import { TranslationEtaCountdown } from "./translationEtaCountdown";
import { createTranslationPollState } from "./translationPollScheduler";

type TranslateVideoImplOptions = {
  disableLivelyVoice?: boolean;
  retryAttempt?: number;
  /** Called after the backend confirms the translation is still preparing. */
  onTranslationWaiting?: () => void;
};

function summarizeTranslationResponse(
  response: VideoTranslationResponse,
): Record<string, unknown> {
  return {
    status: response.status,
    translated: response.translated,
    remainingTime: response.remainingTime,
    translationId: response.translationId,
  };
}

export class VOTTranslationHandler {
  readonly videoHandler: VideoHandler;
  readonly audioDownloader: AudioDownloader;
  downloading: boolean;
  private readonly downloadSettlers = new Set<{
    resolve: () => void;
    reject: (error: Error) => void;
  }>();
  private readonly etaCountdown: TranslationEtaCountdown;
  private readonly pollState = createTranslationPollState();
  private readonly requestedFailAudio = new Set<string>();

  private audioRunSeq = 0;
  private audioRunController: AbortController | null = null;
  private readonly audioRunExternalUnlinks = new Map<AbortSignal, () => void>();
  private audioRunTranslationId: string | null = null;
  private audioRunVideoId: string | null = null;

  private linkAudioRunAbort(
    externalSignal: AbortSignal,
    controller: AbortController,
  ): void {
    if (externalSignal === NEVER_ABORTED_SIGNAL) return;
    if (this.audioRunExternalUnlinks.has(externalSignal)) return;
    if (externalSignal.aborted) {
      controller.abort(makeAbortError());
      return;
    }
    const onAbort = () => controller.abort(makeAbortError());
    externalSignal.addEventListener("abort", onAbort, { once: true });
    this.audioRunExternalUnlinks.set(externalSignal, () =>
      externalSignal.removeEventListener("abort", onAbort),
    );
  }

  private startAudioRun(
    externalSignal: AbortSignal,
    translationId: string,
    videoId: string,
  ): { signal: AbortSignal; runId: number } {
    this.audioRunSeq += 1;
    const runId = this.audioRunSeq;

    const existing = this.audioRunController;
    if (
      existing &&
      this.audioRunVideoId === videoId &&
      !existing.signal.aborted
    ) {
      this.linkAudioRunAbort(externalSignal, existing);
      this.audioRunTranslationId = translationId;
      return { signal: existing.signal, runId };
    }

    if (existing) {
      existing.abort(makeAbortError("New audio run started"));
      this.cleanupAudioRun();
    }
    const controller = new AbortController();
    this.audioRunController = controller;
    this.audioRunVideoId = videoId;
    this.audioRunTranslationId = translationId;
    this.linkAudioRunAbort(externalSignal, controller);
    return { signal: controller.signal, runId };
  }

  private cleanupAudioRun(): void {
    for (const unlink of this.audioRunExternalUnlinks.values()) {
      unlink();
    }
    this.audioRunExternalUnlinks.clear();
    this.audioRunController = null;
    this.audioRunTranslationId = null;
    this.audioRunVideoId = null;
  }

  private finishAudioRun(runId: number): void {
    if (runId !== this.audioRunSeq) return;
    this.cleanupAudioRun();
  }

  private uploadResumeState: {
    videoId: string;
    fileId: string;
    lastSuccessfulChunkId: number;
    failed: boolean;
  } | null = null;

  constructor(videoHandler: VideoHandler) {
    this.videoHandler = videoHandler;
    this.audioDownloader = new AudioDownloader();
    this.downloading = false;
    this.etaCountdown = new TranslationEtaCountdown(
      (message, signal, options) =>
        this.videoHandler.updateTranslationErrorMsg(message, signal, options),
    );

    this.audioDownloader
      .addEventListener("downloadedAudio", this.onDownloadedAudio)
      .addEventListener("downloadedPartialAudio", this.onDownloadedPartialAudio)
      .addEventListener("downloadAudioError", this.onDownloadAudioError);
  }

  private readonly onDownloadedAudio = async (
    translationId: string,
    data: DownloadedAudioData,
  ) => {
    debug.log("downloadedAudio", data);
    if (!this.downloading) {
      debug.log("skip downloadedAudio");
      return;
    }
    if (translationId !== this.audioRunTranslationId) {
      debug.log("skip stale downloadedAudio", { translationId });
      return;
    }
    const runId = this.audioRunSeq;
    const signal = this.audioRunController?.signal ?? NEVER_ABORTED_SIGNAL;

    const { videoId, fileId, audioData } = data;
    const videoUrl = this.getCanonicalUrl(videoId);
    try {
      await this.retryAudioUpload(
        (timeoutMs) =>
          this.videoHandler.votClient.provider.requestVtransAudio(
            videoUrl,
            translationId,
            {
              audioFile: audioData,
              fileId,
            },
            undefined as never,
            {},
            { timeout: timeoutMs },
          ),
        signal,
      );
    } catch (error) {
      if (isAbortError(error) && signal.aborted) {
        return;
      }
      debug.error("Failed to upload downloaded audio", error);
      this.reportAudioFailure(error, "uploadAudio", "upload", videoId);
      this.finishDownloadFailure(
        error instanceof Error
          ? error
          : new Error("Audio downloader failed while uploading full audio"),
        runId,
      );
      return;
    }
    this.audioDownloader.clearCachedAudio(videoId);
    this.finishDownloadSuccess(runId);
  };

  private readonly onDownloadedPartialAudio = async (
    translationId: string,
    data: DownloadedPartialAudioData,
  ) => {
    debug.log("downloadedPartialAudio", data);
    if (!this.downloading) {
      debug.log("skip downloadedPartialAudio");
      return;
    }
    if (translationId !== this.audioRunTranslationId) {
      debug.log("skip stale downloadedPartialAudio", { translationId });
      return;
    }
    const runId = this.audioRunSeq;
    const signal = this.audioRunController?.signal ?? NEVER_ABORTED_SIGNAL;

    const { audioData, fileId, videoId, amount, version, index } = data;
    const videoUrl = this.getCanonicalUrl(videoId);
    const resume = this.uploadResumeState;
    if (
      resume?.failed &&
      resume.videoId === videoId &&
      resume.fileId === fileId &&
      index <= resume.lastSuccessfulChunkId
    ) {
      return;
    }
    try {
      await this.retryAudioUpload(
        (timeoutMs) =>
          this.videoHandler.votClient.provider.requestVtransAudio(
            videoUrl,
            translationId,
            {
              audioFile: audioData,
              chunkId: index,
            },
            {
              audioPartsLength: amount ?? 0,
              fileId,
              version,
            },
            {},
            { timeout: timeoutMs },
          ),
        signal,
      );
      this.uploadResumeState = {
        videoId,
        fileId,
        lastSuccessfulChunkId: index,
        failed: false,
      };
    } catch (error) {
      if (isAbortError(error) && signal.aborted) {
        return;
      }
      this.reportAudioFailure(error, "uploadAudio", "upload", videoId);
      this.uploadResumeState = {
        videoId,
        fileId,
        lastSuccessfulChunkId:
          this.uploadResumeState?.videoId === videoId
            ? this.uploadResumeState.lastSuccessfulChunkId
            : index - 1,
        failed: true,
      };
      this.finishDownloadFailure(
        new VOTLocalizedError("VOTRetryTranslation"),
        runId,
      );
      return;
    }

    if (amount !== undefined && index === amount - 1) {
      this.uploadResumeState = null;
      this.audioDownloader.clearCachedAudio(videoId);
      this.finishDownloadSuccess(runId);
    }
  };

  private readonly onDownloadAudioError = async (
    translationId: string,
    videoId: string,
    signInSuggested = false,
  ) => {
    if (!this.downloading) {
      return;
    }
    if (translationId !== this.audioRunTranslationId) {
      return;
    }
    const runId = this.audioRunSeq;
    const videoUrl = this.getCanonicalUrl(videoId);

    const shouldUseFallback =
      this.videoHandler.site.host === "youtube" &&
      Boolean(this.videoHandler.data?.useAudioDownload);

    if (signInSuggested || !shouldUseFallback) {
      this.finishDownloadFailure(
        new VOTLocalizedError(
          signInSuggested
            ? "VOTYouTubeSignInSuggested"
            : "VOTFailedDownloadAudio",
        ),
        runId,
      );
      return;
    }

    try {
      if (!this.requestedFailAudio.has(videoUrl)) {
        await this.videoHandler.votClient.provider.requestVtransFailAudio(
          videoUrl,
        );
        await this.videoHandler.votClient.provider.requestVtransAudio(
          videoUrl,
          translationId,
          {
            audioFile: new Uint8Array(0),
            fileId: `fallback-empty-audio:video-translation:${videoId}`,
          },
        );

        this.requestedFailAudio.add(videoUrl);
      }

      this.finishDownloadSuccess(runId);
    } catch (error) {
      this.reportAudioFailure(
        error,
        "uploadFallbackAudio",
        "fallback",
        videoId,
      );
      this.finishDownloadFailure(
        new VOTLocalizedError("VOTFailedDownloadAudio"),
        runId,
      );
    }
  };

  private reportAudioFailure(
    error: unknown,
    operation: string,
    stage: string,
    videoId: string,
  ): void {
    captureException(error, {
      source: "audio",
      operation,
      dedupeKey: videoId,
      redactedMessage: "Audio request failed",
      tags: {
        ...getTranslationTags(this.videoHandler),
        ...getAudioFailureTags(error, stage),
      },
    });
  }

  private finishDownloadSuccess(runId?: number) {
    if (runId !== undefined && runId !== this.audioRunSeq) return;
    this.downloading = false;
    this.settleDownloadWaiters();
  }

  private finishDownloadFailure(error: Error, runId?: number) {
    if (runId !== undefined && runId !== this.audioRunSeq) return;
    this.downloading = false;
    this.settleDownloadWaiters(error);
  }

  private getCanonicalUrl(videoId: string) {
    return `https://youtu.be/${videoId}`;
  }

  private static readonly AUDIO_UPLOAD_MAX_RETRIES = 5;
  private static readonly AUDIO_UPLOAD_RETRY_DELAY_MS = 1500;
  private static readonly AUDIO_UPLOAD_TIMEOUTS_MS = [15_000, 20_000, 30_000];

  private async retryAudioUpload<T>(
    fn: (timeoutMs: number) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const maxRetries = VOTTranslationHandler.AUDIO_UPLOAD_MAX_RETRIES;
    const delayMs = VOTTranslationHandler.AUDIO_UPLOAD_RETRY_DELAY_MS;
    const timeouts = VOTTranslationHandler.AUDIO_UPLOAD_TIMEOUTS_MS;
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      throwIfAborted(signal);
      const timeoutMs = timeouts[Math.min(attempt, timeouts.length - 1)];
      try {
        return await fn(timeoutMs);
      } catch (error) {
        if (signal.aborted) {
          throw isAbortError(error) ? error : makeAbortError();
        }
        lastError = error;
        if (attempt === maxRetries) {
          throw error;
        }
        await createAbortableDelay(delayMs, signal);
      }
    }
    throw lastError;
  }

  private isLivelyVoiceUnavailableError(value: unknown): boolean {
    if (isTranslationAuthError(value)) {
      return false;
    }

    const msg = getErrorMessage(value);
    return !!msg && msg.toLowerCase().includes("обычная озвучка");
  }

  private async scheduleRetry<T>(
    fn: () => Promise<T>,
    delayMs: number,
    signal: AbortSignal,
  ): Promise<T> {
    await createAbortableDelay(delayMs, signal, {
      onScheduled: (timeoutId) => {
        this.videoHandler.autoRetry = timeoutId;
      },
    });
    return await fn();
  }

  private getRetryDelayMs(
    retryAttempt: number,
    remainingTimeSeconds: number | null = 0,
    status?: unknown,
  ): number {
    return this.pollState.nextDelayMs({
      retryAttempt,
      remainingTimeSeconds,
      status,
    });
  }

  /**
   * Безкоштовний пайплайн перекладу та озвучування (Web Speech API Chrome <-> Edge + безкоштовний MT/STT + lip-sync + multi-voice).
   * Використовується для української мови ('uk') та всіх інших мов, або як миттєвий безкоштовний fallback без облікових записів.
   */
  private async tryFreeWebSpeechPipeline(
    videoData: VideoData,
    requestLang: RequestLang,
    safeResponseLang: ResponseLang,
    useLivelyVoice: boolean,
    signal: AbortSignal,
  ): Promise<
    (TranslatedVideoTranslationResponse & { usedLivelyVoice: boolean }) | null
  > {
    throwIfAborted(signal);
    const resolvedSubs = await resolveFreeTranslatedSubtitlesForVideo(
      this.videoHandler,
      requestLang,
      safeResponseLang,
    );
    throwIfAborted(signal);

    if (!resolvedSubs || resolvedSubs.subtitles.length === 0) {
      return null;
    }

    this.videoHandler.yandexSubtitles = resolvedSubs;

    const freeUrl = buildFreeTtsUrl({
      videoId: videoData.videoId,
      requestLang,
      responseLang: safeResponseLang,
      useLivelyVoice,
    });

    const controller = getFreeLipSyncController(this.videoHandler);
    const activated = await controller.activate(freeUrl, resolvedSubs);
    if (!activated) {
      return null;
    }

    this.etaCountdown.stop();
    return {
      translated: true,
      url: freeUrl,
      status: VideoTranslationStatus.FINISHED,
      remainingTime: 0,
      translationId: `free-${videoData.videoId}-${safeResponseLang}`,
      usedLivelyVoice: useLivelyVoice,
    };
  }

  private async handleTranslationUiError(uiError: unknown): Promise<void> {
    if (!(uiError instanceof VOTLocalizedError)) return;

    if (uiError.unlocalizedMessage === "VOTYandexTokenExpired") {
      await deleteAccount(this.videoHandler);
      await openAuthWindow();
    } else if (uiError.unlocalizedMessage === "VOTAccountRequired") {
      await openAuthWindow();
    }
  }

  async translateVideoImpl(
    videoData: VideoData,
    requestLang: RequestLang,
    responseLang: ResponseLang,
    translationHelp: VideoTranslationHelp[] | null = null,
    shouldSendFailedAudio = false,
    signal = NEVER_ABORTED_SIGNAL,
    options: TranslateVideoImplOptions = {},
  ): Promise<
    (TranslatedVideoTranslationResponse & { usedLivelyVoice: boolean }) | null
  > {
    // Браузер дозволяє звук лише під час кліку, тож до першого запиту
    unlockFreeTtsAudioContext(this.videoHandler.getAudioContext());
    // Гарантуємо, що цільова мова ніколи не є російською ('ru')
    const safeResponseLang = sanitizeTargetLang(responseLang, "uk");
    const { disableLivelyVoice = false, retryAttempt = 0 } = options;
    if (retryAttempt === 0) this.pollState.reset();
    clearTimeout(this.videoHandler.autoRetry);
    this.finishDownloadSuccess();

    const useLivelyVoicePreferred =
      !disableLivelyVoice &&
      this.videoHandler.isLivelyVoiceAllowed(safeResponseLang) &&
      this.videoHandler.data?.useLivelyVoice !== false;

    logger.log(
      `Translate video (requestLang: ${requestLang}, responseLang: ${safeResponseLang})`,
      videoData,
    );

    // 1. Для української мови ('uk') та всіх мов поза базовим списком використовуємо безкоштовний WebSpeech/Edge/Chrome пайплайн одразу
    const isDirectFreeTarget =
      (videoData.duration ?? 0) > 14400 ||
      (safeResponseLang !== ("en" as ResponseLang) &&
        safeResponseLang !== ("kk" as ResponseLang));

    if (isDirectFreeTarget) {
      try {
        const freeResult = await this.tryFreeWebSpeechPipeline(
          videoData,
          requestLang,
          safeResponseLang,
          useLivelyVoicePreferred,
          signal,
        );
        if (freeResult) {
          return freeResult;
        }
      } catch (freeErr) {
        if (isAbortError(freeErr)) {
          this.etaCountdown.stop();
          return null;
        }
        debug.warn("[Translation] Direct free pipeline error:", freeErr);
      }
    }

    let livelyDisabled = disableLivelyVoice;
    let translationResponse: VideoTranslationResponse | undefined;

    try {
      throwIfAborted(signal);
      await this.videoHandler.ensureProxySettingsResolved();
      throwIfAborted(signal);

      const livelyVoiceAllowed =
        this.videoHandler.isLivelyVoiceAllowed(safeResponseLang);
      const translationAttempt =
        await this.requestTranslationWithLivelyFallback({
          videoData,
          requestLang,
          responseLang: safeResponseLang,
          translationHelp,
          shouldSendFailedAudio,
          livelyDisabled,
          livelyVoiceAllowed,
        });
      livelyDisabled = translationAttempt.livelyDisabled;
      const useLivelyVoice = translationAttempt.useLivelyVoice;
      const res = translationAttempt.response;
      translationResponse = res;

      if (!res) {
        throw new Error("Failed to get translation response");
      }

      if (
        isTranslationAuthError(res, {
          hasAccountToken: hasAccountToken(this.videoHandler.data?.account),
        })
      ) {
        // Замість вимоги платного чи авторизованого облікового запису перемикаємося на безкоштовний WebSpeech Chrome/Edge пайплайн
        const freeFallback = await this.tryFreeWebSpeechPipeline(
          videoData,
          requestLang,
          safeResponseLang,
          useLivelyVoicePreferred,
          signal,
        );
        if (freeFallback) {
          return freeFallback;
        }
        throw mapVotClientErrorForUi(
          res,
          hasAccountToken(this.videoHandler.data?.account),
        );
      }

      throwIfAborted(signal);

      if (
        res.translated &&
        (res.status === VideoTranslationStatus.FINISHED ||
          res.remainingTime < 1)
      ) {
        this.etaCountdown.stop();
        return { ...res, usedLivelyVoice: useLivelyVoice };
      }

      const message = res.message ?? t("translationTakeFewMinutes");
      if (res.remainingTime > 0) {
        options.onTranslationWaiting?.();
        await this.etaCountdown.sync(res.remainingTime, signal, {
          countLongWaitOnFirstRender: true,
        });
      } else {
        this.etaCountdown.stop();
        await this.videoHandler.updateTranslationErrorMsg(message, signal);
      }

      if (
        res.status === VideoTranslationStatus.AUDIO_REQUESTED &&
        this.videoHandler.isYouTubeHosts()
      ) {
        this.videoHandler.hadAsyncWait = true;
        this.downloading = true;
        const { signal: audioSignal, runId } = this.startAudioRun(
          signal,
          res.translationId,
          videoData.videoId,
        );

        const audioProducer = this.audioDownloader.runAudioDownload(
          videoData.videoId,
          res.translationId,
          audioSignal,
          requestLang,
        );
        try {
          await Promise.all([
            this.waitForAudioDownloadCompletion(audioSignal, STREAM_TIMEOUT_MS),
            audioProducer,
          ]);
        } finally {
          if (runId === this.audioRunSeq) {
            this.downloading = false;
          }
          void audioProducer.then(
            () => this.finishAudioRun(runId),
            () => this.finishAudioRun(runId),
          );
        }

        return await this.translateVideoImpl(
          videoData,
          requestLang,
          safeResponseLang,
          translationHelp,
          true,
          signal,
          {
            disableLivelyVoice: livelyDisabled,
            retryAttempt,
            onTranslationWaiting: options.onTranslationWaiting,
          },
        );
      }
    } catch (err) {
      if (isAbortError(err)) {
        this.etaCountdown.stop();
        return null;
      }

      // Будь-яка помилка зовнішнього сервера автоматично перехоплюється безкоштовним WebSpeech (Chrome <-> Edge) пайплайном
      try {
        const fallbackFree = await this.tryFreeWebSpeechPipeline(
          videoData,
          requestLang,
          safeResponseLang,
          useLivelyVoicePreferred,
          signal,
        );
        if (fallbackFree) {
          return fallbackFree;
        }
      } catch {
        // ignore fallback error and report below
      }

      this.etaCountdown.stop();
      const uiError = mapVotClientErrorForUi(
        err,
        hasAccountToken(this.videoHandler.data?.account),
      );
      logger.error("[Translation] translation failed", {
        videoId: videoData.videoId,
        retryAttempt,
        error: err,
        mappedError: uiError,
      });

      if (
        !isTranslationAuthError(err, {
          hasAccountToken: hasAccountToken(this.videoHandler.data?.account),
        })
      ) {
        captureException(err, {
          source: "translation",
          operation: "translateVideo",
          dedupeKey: videoData.videoId,
          tags: getTranslationTags(this.videoHandler, {
            from: requestLang,
            to: safeResponseLang,
          }),
        });
      }

      await this.handleTranslationUiError(uiError);
      await this.videoHandler.updateTranslationErrorMsg(
        getTranslationServerErrorMessage(uiError) ?? uiError,
        signal,
      );

      this.videoHandler.hadAsyncWait = notifyTranslationFailureIfNeeded({
        aborted: Boolean(
          this.videoHandler.actionsAbortController?.signal?.aborted,
        ),
        translateApiErrorsEnabled: Boolean(
          this.videoHandler.data?.translateAPIErrors,
        ),
        hadAsyncWait: this.videoHandler.hadAsyncWait,
        videoId: videoData.videoId,
        error: err,
        notify: (params) =>
          this.videoHandler.notifier.translationFailed(params),
      });
      return null;
    }

    this.videoHandler.hadAsyncWait = true;

    const retryDelayMs = this.getRetryDelayMs(
      retryAttempt,
      translationResponse?.remainingTime ?? null,
      translationResponse?.status,
    );

    return this.scheduleRetry(
      () =>
        this.translateVideoImpl(
          videoData,
          requestLang,
          safeResponseLang,
          translationHelp,
          shouldSendFailedAudio,
          signal,
          {
            disableLivelyVoice: livelyDisabled,
            retryAttempt: retryAttempt + 1,
            onTranslationWaiting: options.onTranslationWaiting,
          },
        ),
      retryDelayMs,
      signal,
    );
  }

  stopTranslationEtaCountdown(): void {
    this.etaCountdown.stop();
  }

  private async requestTranslationWithLivelyFallback({
    videoData,
    requestLang,
    responseLang,
    translationHelp,
    shouldSendFailedAudio,
    livelyDisabled,
    livelyVoiceAllowed,
  }: {
    videoData: VideoData;
    requestLang: RequestLang;
    responseLang: ResponseLang;
    translationHelp: VideoTranslationHelp[] | null;
    shouldSendFailedAudio: boolean;
    livelyDisabled: boolean;
    livelyVoiceAllowed: boolean;
  }): Promise<{
    response?: VideoTranslationResponse;
    useLivelyVoice: boolean;
    livelyDisabled: boolean;
  }> {
    let useLivelyVoice =
      !livelyDisabled &&
      livelyVoiceAllowed &&
      this.videoHandler.data?.useLivelyVoice !== false;

    while (true) {
      try {
        const response = await this.videoHandler.votClient.translateVideo({
          videoData,
          requestLang,
          responseLang,
          translationHelp,
          extraOpts: {
            useLivelyVoice,
            videoTitle: this.videoHandler.videoData?.title,
          },
          shouldSendFailedAudio,
        });

        if (
          !useLivelyVoice ||
          response.translated ||
          !this.isLivelyVoiceUnavailableError(response)
        ) {
          return { response, useLivelyVoice, livelyDisabled };
        }
      } catch (err) {
        if (!useLivelyVoice || !this.isLivelyVoiceUnavailableError(err)) {
          throw err;
        }
      }

      livelyDisabled = true;
      useLivelyVoice = false;
    }
  }

  private waitForAudioDownloadCompletion(
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<void> {
    if (!this.downloading) {
      return Promise.resolve();
    }

    const { promise, settle } = createAbortableWaiter(signal, timeoutMs);
    this.downloadSettlers.add(settle);
    return promise.finally(() => {
      this.downloadSettlers.delete(settle);
    });
  }

  private settleDownloadWaiters(error?: Error) {
    if (!this.downloadSettlers.size) {
      return;
    }

    const settlers = Array.from(this.downloadSettlers);
    this.downloadSettlers.clear();
    for (const settle of settlers) {
      if (error) {
        settle.reject(error);
      } else {
        settle.resolve();
      }
    }
  }
}
