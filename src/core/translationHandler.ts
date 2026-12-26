import type { RequestLang, ResponseLang } from "@vot.js/shared/types/data";
import {
  buildFreeTtsUrl,
  getFreeLipSyncController,
} from "#modules/freePipeline/freeLipSyncPlayer.ts";
import { resolveFreeTranslatedSubtitlesForVideo } from "#modules/freePipeline/freeStt.ts";
import { unlockFreeTtsAudioContext } from "#modules/freePipeline/freeTts.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { captureException } from "../modules/telemetry/client";
import { getTranslationTags } from "../modules/telemetry/context";
import type { VideoData } from "../types/videoHandler";
import { throwIfAborted } from "../utils/abort";
import { isAbortError } from "../utils/errors";
import type { VideoHandler } from "../VideoHandler";
import VOTLocalizedError from "../VOTLocalizedError";
import type { TranslationAudioResult } from "../videoHandler/modules/translationShared";
import { notifyTranslationFailureIfNeeded } from "./translationErrors";

/** Довша підготовка вважається очікуванням, про кінець якого варто сповістити. */
const LONG_PREPARATION_MS = 5000;

/**
 * Готує озвучку відео: субтитри (або розпізнане браузером мовлення) →
 * безкоштовний машинний переклад → безкоштовні голоси Edge та Chrome.
 */
export class VOTTranslationHandler {
  constructor(readonly videoHandler: VideoHandler) {}

  async translateVideo(
    videoData: VideoData,
    requestLang: RequestLang,
    responseLang: ResponseLang,
    signal: AbortSignal,
  ): Promise<TranslationAudioResult | null> {
    const { videoHandler } = this;
    // Браузер дозволяє звук лише під час кліку, тож до першого запиту
    unlockFreeTtsAudioContext(videoHandler.getAudioContext());
    const targetLang = sanitizeTargetLang(responseLang, "uk");
    const usedLivelyVoice =
      videoHandler.isLivelyVoiceAllowed(targetLang) &&
      videoHandler.data?.useLivelyVoice !== false;
    logger.log(
      `Translate video (requestLang: ${requestLang}, responseLang: ${targetLang})`,
      videoData,
    );

    const longPreparationTimer = setTimeout(() => {
      videoHandler.hadAsyncWait = true;
    }, LONG_PREPARATION_MS);
    try {
      throwIfAborted(signal);
      const subtitles = await resolveFreeTranslatedSubtitlesForVideo(
        videoHandler,
        requestLang,
        targetLang,
      );
      throwIfAborted(signal);
      if (!subtitles) {
        throw new VOTLocalizedError("VOTNothingToVoice");
      }

      videoHandler.activeSubtitles = subtitles;
      const url = buildFreeTtsUrl({
        videoId: videoData.videoId,
        requestLang,
        responseLang: targetLang,
        useLivelyVoice: usedLivelyVoice,
      });
      const activated = await getFreeLipSyncController(videoHandler).activate(
        url,
        subtitles,
      );
      throwIfAborted(signal);
      if (!activated) {
        throw new VOTLocalizedError("requestTranslationFailed");
      }
      return { url, usedLivelyVoice };
    } catch (err) {
      if (!isAbortError(err)) {
        this.reportFailure(err, videoData.videoId, {
          from: requestLang,
          to: targetLang,
        });
      }
      return null;
    } finally {
      clearTimeout(longPreparationTimer);
    }
  }

  private reportFailure(
    error: unknown,
    videoId: string,
    langs: { from: string; to: string },
  ): void {
    const { videoHandler } = this;
    logger.error("[Translation] translation failed", { videoId, error });
    captureException(error, {
      source: "translation",
      operation: "translateVideo",
      dedupeKey: videoId,
      tags: getTranslationTags(videoHandler, langs),
    });
    videoHandler.updateTranslationErrorMsg(error);
    videoHandler.hadAsyncWait = notifyTranslationFailureIfNeeded({
      aborted: Boolean(videoHandler.actionsAbortController?.signal?.aborted),
      notificationsEnabled: Boolean(videoHandler.data?.sendNotifyOnComplete),
      hadAsyncWait: videoHandler.hadAsyncWait,
      videoId,
      error,
      notify: (params) => videoHandler.notifier.translationFailed(params),
    });
  }
}
