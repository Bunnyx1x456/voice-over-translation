import { percentile } from "../../utils/pitch.ts";
import type { VoiceTimbre } from "../../utils/voiceTimbre.ts";

export interface VoiceFrame extends VoiceTimbre {
  /** The time in the video. */
  timeMs: number;
  pitchHz: number;
}

export interface HeardVoice {
  gender: "male" | "female";
  pitchHz: number;
  /** 0 is a guess; above 1 the gender is right in most cases. */
  confidence: number;
  frameCount: number;
}

/**
 * A logistic regression trained on 145 synthetic voices in 40 languages and on
 * 32 recordings of public speakers. Positive scores mean a woman.
 */
const WEIGHTS = {
  pitch: 3.836,
  formantSpacing: 13.04,
  cepstrum: [2.29, 0.156, 3.2, -4.962, 6.95, -3.019],
  bias: -48.028,
};
const AVERAGE_FORMANT_SPACING = 1.1;

const FRAME_SLOT_MS = 40;
const HISTORY_MS = 45_000;
const MIN_FRAMES = 8;

/**
 * Looking for the moment when another person started to speak: every step is
 * judged by the last frames, and a change of the voice has a price, so that a
 * single high or low word does not turn a man into a woman.
 */
const STEP_FRAMES = 6;
const STEP_WINDOW_FRAMES = 12;
const STEP_WEIGHT = 0.4;
const MAX_STEP_SCORE = 4;
/**
 * People get excited and speak higher: the longer one person has been speaking,
 * the more it takes to believe that this is somebody else.
 */
const MONOLOGUE_CHANGE_PRICE = 6;
const MONOLOGUE_FRAMES_PER_PRICE = 16;
const MAX_CHANGE_PRICE = 16;
/** After a question or a pause. */
const TURN_CHANGE_PRICE = 4;
const DIALOGUE_CHANGE_PRICE = 3;
/** How far from the beginning of a phrase the voice may be heard. */
const TURN_REACH_MS = 1500;

function medianFormantSpacing(frames: readonly VoiceFrame[]): number {
  const spacings = frames.flatMap(({ formantSpacing }) =>
    formantSpacing === null ? [] : [formantSpacing],
  );
  return spacings.length > 0
    ? percentile(spacings, 0.5)
    : AVERAGE_FORMANT_SPACING;
}

/** Men can speak higher than women, so the lower part of the range decides. */
export function judgeVoice(frames: readonly VoiceFrame[]): HeardVoice | null {
  if (frames.length < MIN_FRAMES) return null;
  const pitches = frames.map((frame) => frame.pitchHz);
  let score =
    WEIGHTS.bias +
    WEIGHTS.pitch * Math.log2(percentile(pitches, 0.25)) +
    WEIGHTS.formantSpacing * medianFormantSpacing(frames);
  WEIGHTS.cepstrum.forEach((weight, i) => {
    let sum = 0;
    for (const frame of frames) sum += frame.cepstrum[i];
    score += (weight * sum) / frames.length;
  });
  return {
    gender: score > 0 ? "female" : "male",
    pitchHz: percentile(pitches, 0.5),
    confidence: Math.abs(score),
    frameCount: frames.length,
  };
}

/** Remembers how the voices in a video sound and tells who speaks when. */
export class SpeakerVoiceHistory {
  /** Repeated listening replaces the old frames instead of adding new ones. */
  private readonly frames = new Map<number, VoiceFrame>();
  private readonly turns = new Set<number>();

  get size(): number {
    return this.frames.size;
  }

  add(frame: VoiceFrame): void {
    this.frames.set(Math.round(frame.timeMs / FRAME_SLOT_MS), frame);
  }

  /** Another person may speak from this moment: after a question or a pause. */
  expectTurn(timeMs: number): void {
    this.turns.add(Math.round(timeMs));
  }

  clear(): void {
    this.frames.clear();
    this.turns.clear();
  }

  between(fromMs: number, toMs: number): VoiceFrame[] {
    const result: VoiceFrame[] = [];
    const last = Math.round(toMs / FRAME_SLOT_MS);
    for (let i = Math.round(fromMs / FRAME_SLOT_MS); i <= last; i++) {
      const frame = this.frames.get(i);
      if (frame) result.push(frame);
    }
    return result;
  }

  /** The person who was speaking at the given moment, judged by the past. */
  voiceAt(timeMs: number, isDialogue = false): HeardVoice | null {
    const frames = this.between(timeMs - HISTORY_MS, timeMs);
    const turns = [...this.turns];
    const start = findLastTurn(frames, (from, to) => {
      if (isDialogue) return DIALOGUE_CHANGE_PRICE;
      const startMs = frames[from].timeMs - TURN_REACH_MS;
      const endMs = frames[to].timeMs;
      return turns.some((turn) => turn > startMs && turn < endMs)
        ? TURN_CHANGE_PRICE
        : Math.min(
            MAX_CHANGE_PRICE,
            MONOLOGUE_CHANGE_PRICE + from / MONOLOGUE_FRAMES_PER_PRICE,
          );
    });
    return judgeVoice(frames.slice(start));
  }
}

/** The index of the first frame of the person who speaks last (Viterbi). */
function findLastTurn(
  frames: readonly VoiceFrame[],
  getChangePrice: (from: number, to: number) => number,
): number {
  let man = { score: 0, start: 0 };
  let woman = { score: 0, start: 0 };
  const firstEnd = MIN_FRAMES + ((frames.length - MIN_FRAMES) % STEP_FRAMES);
  for (let end = firstEnd; end <= frames.length; end += STEP_FRAMES) {
    const start = Math.max(0, end - STEP_WINDOW_FRAMES);
    const voice = judgeVoice(frames.slice(start, end));
    if (!voice) continue;
    const strength = STEP_WEIGHT * Math.min(MAX_STEP_SCORE, voice.confidence);
    const step = voice.gender === "female" ? strength : -strength;
    const changePrice = getChangePrice(end - STEP_FRAMES, end - 1);
    const next = (same: typeof man, other: typeof man, gain: number) =>
      other.score - changePrice > same.score
        ? {
            score: other.score - changePrice + gain,
            start: end - STEP_FRAMES,
          }
        : { score: same.score + gain, start: same.start };
    [man, woman] = [next(man, woman, -step), next(woman, man, step)];
  }
  return man.score >= woman.score ? man.start : woman.start;
}
