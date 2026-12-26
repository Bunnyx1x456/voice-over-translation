import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { isAdPlaying } from "#utils/videoAds.ts";
import type { ProcessedSubtitles, SubtitleLine } from "../../types/subtitles";
import type { VideoHandler } from "../../VideoHandler";
import { hasSpeakableText } from "./cueCleanup";
import {
  getSegmentedTranslatorForSubtitles,
  isFreeSubtitlesFor,
  resolveFreeTranslatedSubtitlesForVideo,
  type SegmentedSubtitleTranslator,
} from "./freeStt";
import {
  type ActivePlaybackHandle,
  hasNativeWebSpeechVoiceForLang,
  type LipSyncSettingsConfig,
  normalizeLipSyncSettings,
  prefetchCueAudio,
  speakCueWithBidirectionalFallback,
  synthesizeCueAudioWithBidirectionalFallback,
  unlockFreeTtsAudioContext,
} from "./freeTts";
import { getLiveSpeech, type LiveSpeechSubtitles } from "./liveSpeech";
import { VideoVoiceListener } from "./videoVoiceListener";
import { parseSpeakerDescriptor, type VoiceEngine } from "./voices";

export const FREE_TTS_URL_PREFIX = "vot-free://";

export function isFreeTtsUrl(url: unknown): url is string {
  return typeof url === "string" && url.startsWith(FREE_TTS_URL_PREFIX);
}

export function buildFreeTtsUrl(options: {
  videoId: string;
  requestLang: string;
  responseLang: string;
  useLivelyVoice: boolean;
}): string {
  const safeTarget = sanitizeTargetLang(options.responseLang, "uk");
  const mode = options.useLivelyVoice ? "live" : "standard";
  return `${FREE_TTS_URL_PREFIX}${encodeURIComponent(options.videoId)}/${encodeURIComponent(options.requestLang || "auto")}/${encodeURIComponent(safeTarget)}/${mode}`;
}

export function parseFreeTtsUrl(url: string): {
  videoId: string;
  requestLang: string;
  responseLang: string;
  useLivelyVoice: boolean;
} | null {
  if (!isFreeTtsUrl(url)) return null;
  const raw = url.slice(FREE_TTS_URL_PREFIX.length);
  const [
    videoId = "",
    requestLang = "auto",
    responseLang = "uk",
    mode = "live",
  ] = raw.split("/").map((part) => decodeURIComponent(part));
  return {
    videoId,
    requestLang,
    responseLang: sanitizeTargetLang(responseLang, "uk"),
    useLivelyVoice: mode === "live",
  };
}

/** A pause this long often means that somebody else is going to speak. */
const NEW_TURN_PAUSE_MS = 1800;
const MAX_LATE_START_MS = 1500;
const MAX_SKIPPED_MS = 4000;

export class FreeLipSyncController {
  private readonly videoHandler: VideoHandler;
  private readonly voiceListener = new VideoVoiceListener();
  private segmentedTranslator: SegmentedSubtitleTranslator | null = null;
  private liveSpeech: LiveSpeechSubtitles | null = null;
  private cues: SubtitleLine[] = [];
  private targetLang = "uk";
  private sourceLang = "auto";
  private preferEngine: VoiceEngine = "edge";
  private activeUrl = "";
  /** Lines, not their indexes: new ones may be inserted before them. */
  private activeCue: SubtitleLine | null = null;
  private spokenCue: SubtitleLine | null = null;
  private cueAbortController: AbortController | null = null;
  private speakingNow = false;
  private cueBusy = false;
  private cueBusySinceMs = 0;
  private storedVolume = 1.0;
  private needsNetworkPreload = false;
  private userPlaybackRate = 1.0;
  private appliedLipSyncVideoRate = 1.0;
  private isInternalRateChange = false;
  private readonly activePlaybackRef: { current: ActivePlaybackHandle | null } =
    {
      current: null,
    };
  private boundVideo: HTMLVideoElement | null = null;

  private readonly onVideoTimeUpdate = () => {
    this.syncToVideoTime("timeupdate");
  };

  private readonly onVideoPlay = () => {
    this.syncToVideoTime("playing");
  };

  private readonly onVideoPause = () => {
    this.cancelCurrentUtterance();
  };

  private readonly onVideoSeeked = () => {
    this.cancelCurrentUtterance();
    this.resetCuePosition();
    const currentMs = (this.videoHandler.video?.currentTime || 0) * 1000;
    if (this.segmentedTranslator) {
      void this.segmentedTranslator
        .ensureTranslatedAtTimeMs(currentMs)
        .then(() => {
          if (this.activeUrl && this.boundVideo && !this.boundVideo.paused) {
            this.syncToVideoTime("seeked");
          }
        });
      return;
    }
    this.syncToVideoTime("seeked");
  };

  private readonly onVideoRateChange = () => {
    const video = this.videoHandler.video;
    if (!video) return;
    if (
      this.isInternalRateChange ||
      Math.abs(video.playbackRate - this.appliedLipSyncVideoRate) < 0.015
    ) {
      return;
    }
    this.userPlaybackRate = video.playbackRate > 0 ? video.playbackRate : 1.0;
    this.appliedLipSyncVideoRate = this.userPlaybackRate;
  };

  constructor(videoHandler: VideoHandler) {
    this.videoHandler = videoHandler;
  }

  get isActive(): boolean {
    return Boolean(this.activeUrl);
  }

  get isSpeakingCue(): boolean {
    return this.speakingNow;
  }

  get src(): string {
    return this.activeUrl;
  }

  get volume(): number {
    return this.storedVolume;
  }

  set volume(val: number) {
    this.storedVolume = Math.min(
      9,
      Math.max(0, Number.isFinite(val) ? val : 1),
    );
    if (this.activePlaybackRef.current) {
      this.activePlaybackRef.current.setVolume(this.storedVolume);
    }
  }

  private getLipSyncSettings(): LipSyncSettingsConfig {
    const data = this.videoHandler.data as
      | Partial<LipSyncSettingsConfig>
      | undefined;
    return normalizeLipSyncSettings(data);
  }

  private applyInternalVideoPlaybackRate(rate: number): void {
    const video = this.videoHandler.video;
    if (!video) return;
    const clamped = Math.min(4.0, Math.max(0.25, Number(rate.toFixed(3))));
    if (Math.abs(video.playbackRate - clamped) < 0.01) return;
    this.isInternalRateChange = true;
    this.appliedLipSyncVideoRate = clamped;
    try {
      video.playbackRate = clamped;
    } catch {
      // ignore
    } finally {
      setTimeout(() => {
        this.isInternalRateChange = false;
      }, 60);
    }
  }

  private restoreUserVideoPlaybackRate(): void {
    if (this.userPlaybackRate > 0) {
      this.applyInternalVideoPlaybackRate(this.userPlaybackRate);
    }
  }

  private attachVideoListeners(video: HTMLVideoElement): void {
    this.detachVideoListeners();
    this.boundVideo = video;
    this.userPlaybackRate = video.playbackRate > 0 ? video.playbackRate : 1.0;
    this.appliedLipSyncVideoRate = this.userPlaybackRate;
    video.addEventListener("timeupdate", this.onVideoTimeUpdate);
    video.addEventListener("playing", this.onVideoPlay);
    video.addEventListener("play", this.onVideoPlay);
    video.addEventListener("pause", this.onVideoPause);
    video.addEventListener("waiting", this.onVideoPause);
    video.addEventListener("ended", this.onVideoPause);
    video.addEventListener("seeked", this.onVideoSeeked);
    video.addEventListener("ratechange", this.onVideoRateChange);
  }

  private detachVideoListeners(): void {
    if (!this.boundVideo) return;
    this.restoreUserVideoPlaybackRate();
    this.boundVideo.removeEventListener("timeupdate", this.onVideoTimeUpdate);
    this.boundVideo.removeEventListener("playing", this.onVideoPlay);
    this.boundVideo.removeEventListener("play", this.onVideoPlay);
    this.boundVideo.removeEventListener("pause", this.onVideoPause);
    this.boundVideo.removeEventListener("waiting", this.onVideoPause);
    this.boundVideo.removeEventListener("ended", this.onVideoPause);
    this.boundVideo.removeEventListener("seeked", this.onVideoSeeked);
    this.boundVideo.removeEventListener("ratechange", this.onVideoRateChange);
    this.boundVideo = null;
  }

  private resetCuePosition(): void {
    this.activeCue = null;
    this.spokenCue = null;
  }

  private indexOfCue(cue: SubtitleLine | null): number {
    return cue ? this.cues.indexOf(cue) : -1;
  }

  private cancelCurrentUtterance(): void {
    // Скидаємо контролер до abort(): він синхронно викликає onEnd, який інакше
    // сприйняв би скасування за природне завершення репліки.
    const abortController = this.cueAbortController;
    this.cueAbortController = null;
    abortController?.abort();
    this.speakingNow = false;
    this.cueBusy = false;
    this.cueBusySinceMs = 0;
    this.restoreUserVideoPlaybackRate();
    if (this.activePlaybackRef.current) {
      try {
        this.activePlaybackRef.current.stop();
      } catch {
        // ignore
      }
      this.activePlaybackRef.current = null;
    }
    if (typeof globalThis.speechSynthesis !== "undefined") {
      try {
        globalThis.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  private preloadAroundIndex(startIdx: number): void {
    if (!this.needsNetworkPreload || this.cues.length === 0) return;
    const base = Math.max(0, startIdx);
    for (let i = base; i < Math.min(this.cues.length, base + 6); i++) {
      if (
        this.segmentedTranslator &&
        !this.segmentedTranslator.isCueTranslated(i)
      ) {
        continue;
      }
      const c = this.cues[i];
      if (this.startsNewTurn(i)) {
        this.voiceListener.expectTurn(this.getSpokenRange(c)[0]);
      }
      prefetchCueAudio(
        c.text,
        this.targetLang,
        this.getSpeaker(c),
        this.preferEngine,
      );
    }
  }

  private findUpcomingCueIndex(): number {
    const currentMs = (this.videoHandler.video?.currentTime || 0) * 1000;
    return Math.max(
      0,
      this.cues.findIndex((c) => c.startMs + c.durationMs >= currentMs),
    );
  }

  /** Phrases recognized ahead appear while the video plays. */
  private preloadUpcomingCues(): void {
    if (this.boundVideo) this.preloadAroundIndex(this.findUpcomingCueIndex());
  }

  /**
   * Speech that starts in the middle of a phrase stays behind the video for a
   * long time, so it is better to start with the next one if it is near.
   */
  private isTooLateFor(cueIndex: number, currentMs: number): boolean {
    const cue = this.cues[cueIndex];
    const next = this.cues[cueIndex + 1];
    return (
      next !== undefined &&
      currentMs - cue.startMs > MAX_LATE_START_MS &&
      next.startMs - currentMs < MAX_SKIPPED_MS
    );
  }

  /** When the phrase sounds in the video: the captionless ones are late. */
  private getSpokenRange(cue: SubtitleLine): [number, number] {
    const { startMs, durationMs } = this.liveSpeech?.getSpokenTime(cue) ?? cue;
    return [startMs, startMs + durationMs];
  }

  private getSpeaker(cue: SubtitleLine): string {
    const [, endMs] = this.getSpokenRange(cue);
    return this.voiceListener.speakerAt(endMs, cue.speakerId);
  }

  private startsNewTurn(cueIndex: number): boolean {
    const cue = this.cues[cueIndex];
    const previous = this.cues[cueIndex - 1];
    if (!previous) return true;
    const [startMs] = this.getSpokenRange(cue);
    const [, previousEndMs] = this.getSpokenRange(previous);
    return (
      startMs - previousEndMs > NEW_TURN_PAUSE_MS ||
      /[?？]\s*$/u.test(previous.text) ||
      parseSpeakerDescriptor(cue.speakerId).globalId !==
        parseSpeakerDescriptor(previous.speakerId).globalId
    );
  }

  async activate(
    freeUrl: string,
    preloadedSubtitles?: ProcessedSubtitles | null,
  ): Promise<boolean> {
    const parsed = parseFreeTtsUrl(freeUrl);
    if (!parsed) {
      return false;
    }

    unlockFreeTtsAudioContext(this.videoHandler.getAudioContext());
    this.stop();
    // Voices are recognized better if they are heard while the translation loads
    this.voiceListener.attach(
      this.videoHandler.video,
      this.videoHandler.getAudioContext(),
    );
    this.activeUrl = freeUrl;
    this.sourceLang = parsed.requestLang;
    this.targetLang = parsed.responseLang;
    this.preferEngine = parsed.useLivelyVoice ? "edge" : "chrome";

    const resolvedSubs = isFreeSubtitlesFor(
      preloadedSubtitles,
      parsed.videoId,
      this.targetLang,
    )
      ? preloadedSubtitles
      : await resolveFreeTranslatedSubtitlesForVideo(
          this.videoHandler,
          this.sourceLang,
          this.targetLang,
        ).catch((err: unknown) => {
          this.voiceListener.detach();
          throw err;
        });

    const liveSpeech = getLiveSpeech(resolvedSubs);
    if (!resolvedSubs || (resolvedSubs.subtitles.length === 0 && !liveSpeech)) {
      logger.warn("[FreeLipSyncController] No subtitles found for free TTS");
      this.voiceListener.detach();
      this.activeUrl = "";
      return false;
    }

    this.cues = resolvedSubs.subtitles;
    this.segmentedTranslator = getSegmentedTranslatorForSubtitles(resolvedSubs);
    this.liveSpeech = liveSpeech;
    if (liveSpeech) {
      liveSpeech.retain("voice");
      liveSpeech.onInsert = () => this.preloadUpcomingCues();
      await liveSpeech.waitUntilReady();
      if (this.liveSpeech !== liveSpeech) return false;
    }
    this.videoHandler.activeSubtitles = resolvedSubs;
    this.needsNetworkPreload = !(await hasNativeWebSpeechVoiceForLang(
      this.targetLang,
    ));

    if (this.needsNetworkPreload) {
      const firstUpcoming = this.findUpcomingCueIndex();
      this.preloadAroundIndex(firstUpcoming);
      const firstCue = this.cues[firstUpcoming];
      if (
        firstCue &&
        this.segmentedTranslator?.isCueTranslated(firstUpcoming) !== false
      ) {
        await Promise.race([
          synthesizeCueAudioWithBidirectionalFallback(
            firstCue.text,
            this.targetLang,
            this.getSpeaker(firstCue),
            this.preferEngine,
            1.0,
          ),
          new Promise((r) => setTimeout(r, 900)),
        ]);
      }
    }

    this.attachVideoListeners(this.videoHandler.video);
    if (!this.videoHandler.video.paused && !this.videoHandler.video.ended) {
      this.syncToVideoTime("playing");
    }

    return true;
  }

  private findCueIndexAtMs(timeMs: number, leadInAllowanceMs = 80): number {
    let low = 0;
    let high = this.cues.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const cue = this.cues[mid];
      const cueStart = cue.startMs;
      const cueEnd = cue.startMs + cue.durationMs;
      if (timeMs < cueStart - leadInAllowanceMs) {
        high = mid - 1;
      } else if (timeMs > cueEnd) {
        low = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  }

  syncToVideoTime(
    mode:
      | "play"
      | "playing"
      | "pause"
      | "waiting"
      | "ended"
      | "seeked"
      | "ratechange"
      | "timeupdate" = "timeupdate",
  ): void {
    const video = this.videoHandler.video;
    if (!video || !this.activeUrl) return;

    if (
      mode === "pause" ||
      mode === "waiting" ||
      mode === "ended" ||
      video.paused ||
      video.ended ||
      isAdPlaying(video)
    ) {
      this.cancelCurrentUtterance();
      return;
    }

    if (this.cues.length === 0) return;

    const lipSyncSettings = this.getLipSyncSettings();
    const earlyLeadInAllowanceMs =
      lipSyncSettings.ttsLipSyncTolerance < 0
        ? Math.min(600, Math.abs(lipSyncSettings.ttsLipSyncTolerance) * 10)
        : 80;

    const currentMs = video.currentTime * 1000;
    let translationReady: Promise<void> | undefined;
    if (this.segmentedTranslator) {
      const segMins = (
        this.videoHandler.data as
          | { translationSegmentMinutes?: number }
          | undefined
      )?.translationSegmentMinutes;
      this.segmentedTranslator.setSegmentDurationMinutes(segMins);
      translationReady =
        this.segmentedTranslator.ensureTranslatedAtTimeMs(currentMs);
    }

    let cueIndex = this.findCueIndexAtMs(currentMs, earlyLeadInAllowanceMs);
    const activeCueIndex = this.indexOfCue(this.activeCue);

    if (
      !this.cueBusy &&
      activeCueIndex >= 0 &&
      activeCueIndex + 1 < this.cues.length
    ) {
      const nextSequential = this.cues[activeCueIndex + 1];
      const tailWindowMs =
        lipSyncSettings.ttsLipSyncTolerance > 0
          ? 1000 + lipSyncSettings.ttsLipSyncTolerance * 18
          : 1200;
      if (
        currentMs >= nextSequential.startMs - earlyLeadInAllowanceMs &&
        currentMs <=
          nextSequential.startMs + nextSequential.durationMs + tailWindowMs
      ) {
        cueIndex = activeCueIndex + 1;
      }
    }

    if (cueIndex === -1 || this.cues[cueIndex] === this.spokenCue) {
      return;
    }
    if (activeCueIndex < 0 && this.isTooLateFor(cueIndex, currentMs)) {
      return;
    }

    if (cueIndex === activeCueIndex && this.cueBusy) {
      return;
    }

    if (mode === "timeupdate" && this.cueBusy) {
      const busyElapsed = Date.now() - this.cueBusySinceMs;
      if (this.speakingNow ? busyElapsed < 30000 : busyElapsed < 5000) {
        this.preloadAroundIndex(cueIndex);
        return;
      }
    }

    const translator = this.segmentedTranslator;
    if (translator && !translator.isCueTranslated(cueIndex)) {
      void translationReady?.then(() => {
        if (
          translator === this.segmentedTranslator &&
          translator.isCueTranslated(cueIndex) &&
          this.boundVideo &&
          !this.boundVideo.paused &&
          !this.cueBusy
        ) {
          this.syncToVideoTime("timeupdate");
        }
      });
      return;
    }

    const cue = this.cues[cueIndex];
    if (!hasSpeakableText(cue.text)) {
      return;
    }
    const nextCue =
      cueIndex + 1 < this.cues.length ? this.cues[cueIndex + 1] : undefined;
    const slotEndMs = nextCue
      ? Math.max(cue.startMs + cue.durationMs, nextCue.startMs)
      : cue.startMs + Math.max(cue.durationMs, 2500);
    const slotDurationMs = Math.max(500, slotEndMs - cue.startMs);
    const elapsedInCueMs = Math.max(0, currentMs - cue.startMs);

    if (
      !lipSyncSettings.ttsAdaptiveSpeed &&
      elapsedInCueMs > slotDurationMs * 0.92 &&
      slotDurationMs > 900
    ) {
      return;
    }

    this.cancelCurrentUtterance();
    this.activeCue = cue;
    this.cueBusy = true;
    this.cueBusySinceMs = Date.now();
    this.preloadAroundIndex(cueIndex + 1);

    const abortController = new AbortController();
    this.cueAbortController = abortController;

    const speak = (speakerId: string) => {
      cue.speakerId = speakerId;
      this.speakCue(
        cue,
        speakerId,
        slotEndMs,
        lipSyncSettings,
        abortController,
      );
    };
    const [spokenFromMs, spokenToMs] = this.getSpokenRange(cue);
    if (
      this.voiceListener.shouldHearOut(
        spokenFromMs,
        spokenToMs,
        this.startsNewTurn(cueIndex),
      )
    ) {
      void this.voiceListener
        .hearOut(
          spokenFromMs,
          spokenToMs,
          cue.speakerId,
          abortController.signal,
        )
        .then((speakerId) => {
          if (!abortController.signal.aborted) speak(speakerId);
        });
    } else {
      speak(this.getSpeaker(cue));
    }
  }

  private speakCue(
    cue: SubtitleLine,
    speakerId: string,
    slotEndMs: number,
    lipSyncSettings: LipSyncSettingsConfig,
    abortController: AbortController,
  ): void {
    const currentMs = this.videoHandler.video.currentTime * 1000;
    const effectiveDurationMs = Math.max(
      400,
      slotEndMs - Math.max(cue.startMs, currentMs),
    );

    void speakCueWithBidirectionalFallback(
      {
        text: cue.text,
        targetLang: this.targetLang,
        speakerId,
        preferEngine: this.preferEngine,
        durationMs: effectiveDurationMs,
        videoPlaybackRate: this.userPlaybackRate,
        volume: this.storedVolume,
        lipSyncSettings,
        audioContext: this.videoHandler.getAudioContext(),
        signal: abortController.signal,
        onStart: (timingInfo) => {
          if (this.cueAbortController === abortController) {
            this.speakingNow = true;
            if (
              lipSyncSettings.ttsSlowDownVideo &&
              timingInfo.fallbackStage >= 2
            ) {
              this.applyInternalVideoPlaybackRate(
                timingInfo.recommendedVideoRate,
              );
            } else {
              this.restoreUserVideoPlaybackRate();
            }
          }
        },
        onEnd: () => {
          if (this.cueAbortController === abortController) {
            this.speakingNow = false;
            this.cueBusy = false;
            this.spokenCue = cue;
            this.restoreUserVideoPlaybackRate();
            if (this.activeUrl && this.boundVideo && !this.boundVideo.paused) {
              this.syncToVideoTime("timeupdate");
            }
          }
        },
      },
      this.activePlaybackRef,
    ).then((ok) => {
      if (!ok && this.cueAbortController === abortController) {
        this.speakingNow = false;
        this.cueBusy = false;
        this.restoreUserVideoPlaybackRate();
      }
    });
  }

  async exportSynthesizedTrackBlob(
    onProgress?: (progressPercent: number) => void,
    signal?: AbortSignal,
  ): Promise<Blob | null> {
    if (this.cues.length === 0) return null;
    const chunks: Uint8Array[] = [];
    const total = this.cues.length;

    for (let i = 0; i < total; i += 1) {
      if (signal?.aborted) return null;
      if (
        this.segmentedTranslator &&
        !this.segmentedTranslator.isCueTranslated(i)
      ) {
        await this.segmentedTranslator.requireCueTranslation(i);
      }
      const cue = this.cues[i];
      const synthesized = await synthesizeCueAudioWithBidirectionalFallback(
        cue.text,
        this.targetLang,
        this.getSpeaker(cue),
        this.preferEngine,
        1.0,
        signal,
      );
      if (synthesized?.audioBytes) {
        chunks.push(synthesized.audioBytes);
      }
      onProgress?.(Math.round(((i + 1) / total) * 100));
    }

    if (chunks.length === 0) return null;
    return new Blob(chunks, { type: "audio/mpeg" });
  }

  stop(): void {
    this.cancelCurrentUtterance();
    this.segmentedTranslator?.stop();
    this.segmentedTranslator = null;
    if (this.liveSpeech) {
      this.liveSpeech.onInsert = undefined;
      this.liveSpeech.release("voice");
      this.liveSpeech = null;
    }
    this.detachVideoListeners();
    this.voiceListener.detach();
    this.activeUrl = "";
    this.resetCuePosition();
    this.cues = [];
  }
}

const controllerByVideoHandler = new WeakMap<
  VideoHandler,
  FreeLipSyncController
>();

export function getFreeLipSyncController(
  videoHandler: VideoHandler,
): FreeLipSyncController {
  let ctrl = controllerByVideoHandler.get(videoHandler);
  if (!ctrl) {
    ctrl = new FreeLipSyncController(videoHandler);
    controllerByVideoHandler.set(videoHandler, ctrl);
  }
  return ctrl;
}
