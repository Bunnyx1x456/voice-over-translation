import { percentile } from "../../utils/pitch.ts";

export const FRAME_SEC = 0.02;
/** Bass of the music would hide the pauses between words. */
const BASS_HZ = 250;
const SILENCE_DB = -52;
/** Pauses are this much quieter than speech. */
const PAUSE_BELOW_SPEECH_DB = 22;
const PAUSE_ABOVE_NOISE_DB = 6;
/** The first and the last sounds of a phrase may be as quiet as a pause. */
const MARGIN_SEC = 0.15;
/** The longer a phrase already is, the shorter pause ends it. */
const PAUSES: readonly { afterSec: number; pauseSec: number }[] = [
  { afterSec: 5, pauseSec: 0.16 },
  { afterSec: 3, pauseSec: 0.3 },
  { afterSec: 1, pauseSec: 0.55 },
  { afterSec: 0, pauseSec: 1 },
];
/** Where to look for the quietest moment if there was no pause at all. */
const FORCED_CUT_AFTER_SEC = 4.5;
const QUIET_FRAMES = 5;

export const MAX_PHRASE_SEC = 8.5;
/** With this much sound a phrase and the silence before it always fit. */
export const CUT_WINDOW_SEC = MAX_PHRASE_SEC + 3;

export interface SpeechCut {
  /** Sound before this moment holds nothing more to recognize. */
  endSec: number;
  /** When somebody speaks, or `null` if it was silent all the time. */
  speech: { startSec: number; endSec: number } | null;
  /** There was no pause, so the cut may be in the middle of a sentence. */
  isForced: boolean;
}

function measureLoudness(samples: Float32Array, sampleRate: number): number[] {
  const frame = Math.round(FRAME_SEC * sampleRate);
  const decay = Math.exp((-2 * Math.PI * BASS_HZ) / sampleRate);
  const loudness: number[] = [];
  let previous = 0;
  let value = 0;
  for (let at = 0; at + frame <= samples.length; at += frame) {
    let energy = 0;
    for (let i = at; i < at + frame; i++) {
      value = decay * (value + samples[i] - previous);
      previous = samples[i];
      energy += value * value;
    }
    loudness.push(10 * Math.log10(energy / frame + 1e-9));
  }
  return loudness;
}

function getThreshold(loudness: readonly number[]): number {
  return Math.max(
    SILENCE_DB,
    Math.min(
      percentile(loudness, 0.95) - PAUSE_BELOW_SPEECH_DB,
      percentile(loudness, 0.1) + PAUSE_ABOVE_NOISE_DB,
    ),
  );
}

/** The numbers of the frames in which somebody speaks. */
export function findLoudFrames(
  samples: Float32Array,
  sampleRate: number,
): number[] {
  const loudness = measureLoudness(samples, sampleRate);
  const threshold = getThreshold(loudness);
  return [...loudness.keys()].filter((i) => loudness[i] > threshold);
}

/**
 * Finds the first phrase in the sound: from the first loud moment to a pause.
 * All times are counted from the beginning of the sound. `null` if more sound
 * is needed to tell where the phrase ends.
 */
export function cutSpeech(
  samples: Float32Array,
  sampleRate: number,
  { isLast = false, maxSec = MAX_PHRASE_SEC } = {},
): SpeechCut | null {
  const loudness = measureLoudness(samples, sampleRate);
  const totalSec = samples.length / sampleRate;
  if (loudness.length === 0) return isLast ? silence(totalSec) : null;

  const threshold = getThreshold(loudness);
  const isLoud = (frame: number) => loudness[frame] > threshold;

  let first = 0;
  while (first < loudness.length && !isLoud(first)) first += 1;
  if (first === loudness.length) {
    // A phrase may begin right after the end of this sound
    return silence(isLast ? totalSec : Math.max(0, totalSec - MARGIN_SEC));
  }

  const startSec = Math.max(0, first * FRAME_SEC - MARGIN_SEC);
  const finish = (
    lastLoudFrame: number,
    endSec: number,
    isForced = false,
  ): SpeechCut => ({
    endSec,
    isForced,
    speech: {
      startSec,
      endSec: Math.min(endSec, (lastLoudFrame + 1) * FRAME_SEC + MARGIN_SEC),
    },
  });

  let lastLoud = first;
  for (let frame = first; frame < loudness.length; frame++) {
    if (isLoud(frame)) {
      lastLoud = frame;
      const lengthSec = (frame - first) * FRAME_SEC;
      if (lengthSec >= maxSec) {
        const cut = findQuietest(loudness, first, frame, maxSec);
        return finish(cut, cut * FRAME_SEC, true);
      }
      continue;
    }
    const spokenSec = (lastLoud - first) * FRAME_SEC;
    const pauseSec = (frame - lastLoud) * FRAME_SEC;
    const enough = PAUSES.find(({ afterSec }) => spokenSec >= afterSec);
    if (enough && pauseSec >= enough.pauseSec) {
      return finish(lastLoud, (lastLoud + frame + 1) * 0.5 * FRAME_SEC);
    }
  }
  return isLast ? finish(lastLoud, totalSec) : null;
}

function silence(endSec: number): SpeechCut {
  return { endSec, speech: null, isForced: false };
}

/** A word is least likely to sound in the quietest moment. */
function findQuietest(
  loudness: readonly number[],
  first: number,
  last: number,
  maxSec: number,
): number {
  const after = Math.min(FORCED_CUT_AFTER_SEC, maxSec / 2);
  let best = last;
  let bestLoudness = Number.POSITIVE_INFINITY;
  for (
    let frame = first + Math.round(after / FRAME_SEC);
    frame + QUIET_FRAMES <= last;
    frame++
  ) {
    let sum = 0;
    for (let i = 0; i < QUIET_FRAMES; i++) sum += loudness[frame + i];
    if (sum < bestLoudness) {
      bestLoudness = sum;
      best = frame + Math.floor(QUIET_FRAMES / 2);
    }
  }
  return best;
}
