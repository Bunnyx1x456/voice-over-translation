import { getFreeLipSyncController } from "#modules/freePipeline/freeLipSyncPlayer.ts";
import { getNowMs } from "#utils/environment.ts";
import { clamp } from "#utils/number.ts";
import {
  DEFAULT_AUTO_VOLUME,
  DEFAULT_SMART_DUCKING_STRENGTH,
} from "../../config/config";
import { browserInfo } from "../../utils/browserInfo";
import debug from "../../utils/debug";
import { snapVolume01 } from "../../utils/volume";
import type { VideoHandler } from "../../VideoHandler";
import {
  computeSmartDuckingStep,
  initSmartDuckingRuntime,
  SMART_DUCKING_DEFAULT_CONFIG,
  type SmartDuckingRuntime,
} from "./ducking";
import type { StopSmartVolumeDuckingOptions } from "./translationTypes";

type AutoVolumeMode = "off" | "classic" | "smart";

const SMART_DUCKING_TICK_MS = SMART_DUCKING_DEFAULT_CONFIG.tickMs;
/** Умовна гучність голосу: реальний рівень TTS браузер не повідомляє. */
const SPEAKING_CUE_RMS = 0.35;

function getAutoVolumeMode(handler: VideoHandler): AutoVolumeMode {
  if (!handler.data?.enabledAutoVolume) {
    return "off";
  }
  if (handler.data?.syncVolume) {
    return "classic";
  }
  return (handler.data?.enabledSmartDucking ?? true) ? "smart" : "classic";
}

function readSmartDuckingRuntime(handler: VideoHandler): SmartDuckingRuntime {
  return {
    isDucked: handler.smartVolumeIsDucked,
    speechGateOpen: handler.smartVolumeSpeechGateOpen,
    rmsEnvelope: handler.smartVolumeRmsEnvelope,
    baseline: handler.smartVolumeDuckingBaseline,
    lastApplied: handler.smartVolumeLastApplied,
    lastTickAt: handler.smartVolumeLastTickAt,
    lastSoundAt: handler.smartVolumeLastSoundAt,
    rmsMissingSinceAt: handler.smartVolumeRmsMissingSinceAt,
  };
}

function writeSmartDuckingRuntime(
  handler: VideoHandler,
  runtime: SmartDuckingRuntime,
): void {
  handler.smartVolumeIsDucked = runtime.isDucked;
  handler.smartVolumeSpeechGateOpen = runtime.speechGateOpen;
  handler.smartVolumeRmsEnvelope = runtime.rmsEnvelope;
  handler.smartVolumeDuckingBaseline = runtime.baseline;
  handler.smartVolumeLastApplied = runtime.lastApplied;
  handler.smartVolumeLastTickAt = runtime.lastTickAt;
  handler.smartVolumeLastSoundAt = runtime.lastSoundAt;
  handler.smartVolumeRmsMissingSinceAt = runtime.rmsMissingSinceAt;
}

function restoreAutoVolumeMute(handler: VideoHandler): void {
  if (typeof handler.autoVolumeMutedOnStart !== "boolean") {
    return;
  }

  try {
    handler.setVideoMuted(handler.autoVolumeMutedOnStart);
  } catch {
    // ignore
  }
  handler.autoVolumeMutedOnStart = undefined;
}

export function stopSmartVolumeDucking(
  handler: VideoHandler,
  options: StopSmartVolumeDuckingOptions = {},
): void {
  const { restoreVolume } = options;

  if (handler.smartVolumeDuckingInterval !== undefined) {
    clearTimeout(handler.smartVolumeDuckingInterval);
    handler.smartVolumeDuckingInterval = undefined;
  }

  const baseline =
    typeof restoreVolume === "number"
      ? restoreVolume
      : (handler.smartVolumeDuckingBaseline ?? handler.volumeOnStart);

  if (
    typeof baseline === "number" &&
    (typeof restoreVolume === "number" || handler.smartVolumeIsDucked)
  ) {
    try {
      handler.setVideoVolume(baseline);
    } catch {
      // ignore
    }
  }
  restoreAutoVolumeMute(handler);

  writeSmartDuckingRuntime(handler, initSmartDuckingRuntime());
}

function scheduleNextSmartDuckingTick(handler: VideoHandler): void {
  if (typeof globalThis === "undefined") return;
  if (handler.smartVolumeDuckingInterval === undefined) return;

  handler.smartVolumeDuckingInterval = globalThis.setTimeout(() => {
    if (handler.smartVolumeDuckingInterval === undefined) return;

    try {
      smartDuckingTick(handler);
    } catch (err) {
      debug.log("[SmartDucking] tick failed, stopping smart ducking", err);
      stopSmartVolumeDucking(handler);
      return;
    }

    if (handler.smartVolumeDuckingInterval === undefined) return;
    scheduleNextSmartDuckingTick(handler);
  }, SMART_DUCKING_TICK_MS);
}

function startSmartVolumeDucking(handler: VideoHandler): void {
  if (typeof globalThis === "undefined") return;
  if (handler.smartVolumeDuckingInterval !== undefined) return;
  if (getAutoVolumeMode(handler) !== "smart") return;

  const currentVideoVolume = handler.getVideoVolume();
  const baseline =
    typeof handler.smartVolumeDuckingBaseline === "number"
      ? handler.smartVolumeDuckingBaseline
      : currentVideoVolume;

  const runtime = initSmartDuckingRuntime(baseline);
  if (
    Number.isFinite(currentVideoVolume) &&
    Number.isFinite(baseline) &&
    currentVideoVolume <
      baseline - SMART_DUCKING_DEFAULT_CONFIG.externalBaselineDelta01
  ) {
    const now = getNowMs();
    runtime.isDucked = true;
    runtime.speechGateOpen = true;
    runtime.lastApplied = currentVideoVolume;
    runtime.lastSoundAt = now;
  }

  writeSmartDuckingRuntime(handler, runtime);

  handler.smartVolumeDuckingInterval = globalThis.setTimeout(() => {}, 0);
  clearTimeout(handler.smartVolumeDuckingInterval);
  scheduleNextSmartDuckingTick(handler);
}

function smartDuckingTick(handler: VideoHandler): void {
  if (browserInfo.browser?.name === "Safari") {
    const targetVolume =
      clamp(handler.data?.autoVolume ?? DEFAULT_AUTO_VOLUME, 0, 100) / 100;

    handler.setVideoVolume(targetVolume, {
      preserveYoutubeVolumeStorage: true,
    });
    return;
  }

  if (getAutoVolumeMode(handler) !== "smart") {
    setupAudioSettings.call(handler);
    return;
  }

  const freeCtrl = getFreeLipSyncController(handler);
  const audioIsPlaying = freeCtrl.isSpeakingCue && freeCtrl.volume > 0.001;
  const rms = audioIsPlaying ? SPEAKING_CUE_RMS : 0;

  const now = getNowMs();
  const currentVideoVolume = handler.getVideoVolume();

  const hostVideo = handler.video;
  const hostVideoActive = !(hostVideo && (hostVideo.paused || hostVideo.ended));
  const duckingStrength =
    clamp(
      handler.data?.smartDuckingStrength ?? DEFAULT_SMART_DUCKING_STRENGTH,
      0,
      100,
    ) / 100;

  const decision = computeSmartDuckingStep(
    {
      nowMs: now,
      translationActive: handler.hasActiveSource(),
      enabledAutoVolume: true,
      smartEnabled: true,
      audioIsPlaying,
      rms,
      currentVideoVolume,
      hostVideoActive,
      duckingStrength01: duckingStrength,
      volumeOnStart: handler.volumeOnStart,
    },
    readSmartDuckingRuntime(handler),
    SMART_DUCKING_DEFAULT_CONFIG,
  );

  switch (decision.kind) {
    case "stop":
      stopSmartVolumeDucking(handler, {
        restoreVolume: decision.restoreVolume,
      });
      return;
    case "apply":
      handler.setVideoVolume(decision.volume01, {
        preserveYoutubeVolumeStorage: true,
      });
      writeSmartDuckingRuntime(handler, decision.runtime);
      return;
    case "noop":
      writeSmartDuckingRuntime(handler, decision.runtime);
      return;
    default:
      throw new TypeError("Unhandled smart ducking decision");
  }
}

export function setupAudioSettings(this: VideoHandler) {
  if (typeof this.data?.defaultVolume === "number") {
    getFreeLipSyncController(this).volume = this.data.defaultVolume / 100;
  }

  const autoVolumeMode = getAutoVolumeMode(this);

  if (autoVolumeMode === "off") {
    stopSmartVolumeDucking(this, {
      restoreVolume: this.smartVolumeDuckingBaseline ?? this.volumeOnStart,
    });
    return;
  }

  if (!this.hasActiveSource()) {
    return;
  }

  if (autoVolumeMode === "smart") {
    restoreAutoVolumeMute(this);
    startSmartVolumeDucking(this);
    return;
  }

  const autoVolume = this.data.autoVolume ?? DEFAULT_AUTO_VOLUME;
  const targetVolume = Number.isNaN(autoVolume)
    ? Number.NaN
    : clamp(autoVolume, 0, 100) / 100;

  if (targetVolume === 0) {
    if (this.smartVolumeDuckingInterval !== undefined) {
      clearTimeout(this.smartVolumeDuckingInterval);
      this.smartVolumeDuckingInterval = undefined;
    }

    if (typeof this.smartVolumeDuckingBaseline !== "number") {
      this.smartVolumeDuckingBaseline = this.getVideoVolume();
    }
    if (typeof this.autoVolumeMutedOnStart !== "boolean") {
      this.autoVolumeMutedOnStart = Boolean(this.isMuted());
    }

    this.setVideoVolume(0, { preserveYoutubeVolumeStorage: true });
    this.setVideoMuted(true);
    writeSmartDuckingRuntime(
      this,
      initSmartDuckingRuntime(this.smartVolumeDuckingBaseline),
    );
    this.smartVolumeIsDucked = true;
    return;
  }

  restoreAutoVolumeMute(this);

  if (this.smartVolumeDuckingInterval !== undefined) {
    clearTimeout(this.smartVolumeDuckingInterval);
    this.smartVolumeDuckingInterval = undefined;
  }

  if (typeof this.smartVolumeDuckingBaseline !== "number") {
    this.smartVolumeDuckingBaseline = this.getVideoVolume();
  }

  const baseline = this.smartVolumeDuckingBaseline ?? this.getVideoVolume();
  const nextVolume = Math.min(baseline, targetVolume);
  this.setVideoVolume(nextVolume, { preserveYoutubeVolumeStorage: true });

  writeSmartDuckingRuntime(
    this,
    initSmartDuckingRuntime(this.smartVolumeDuckingBaseline),
  );
  this.smartVolumeIsDucked = true;
}

export function applyManualVideoVolumeOverride(
  this: VideoHandler,
  volume01: number,
): void {
  if (!this.data?.enabledAutoVolume || !this.hasActiveSource()) {
    return;
  }

  const nextVolume = snapVolume01(volume01);
  this.smartVolumeDuckingBaseline = nextVolume;
  this.smartVolumeLastApplied = nextVolume;
}
