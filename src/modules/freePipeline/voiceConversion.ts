import { estimatePitch, percentile } from "../../utils/pitch.ts";

export interface VoiceConversionTarget {
  /** The middle pitch of the resulting voice. */
  medianHz: number;
  /** Below 1 makes the vocal tract longer: the timbre of a bigger person. */
  formantRatio: number;
  /** 1 keeps the melody of the speech, below 1 makes it calmer. */
  melody: number;
}

interface PitchMark {
  position: number;
  period: number;
  voiced: boolean;
}

const ANALYSIS_HOP_SEC = 0.012;
const ANALYSIS_WINDOW_SEC = 0.045;
/** A clean synthetic voice does not need more, and it is twice as fast. */
const ANALYSIS_SAMPLE_RATE = 8000;
const UNVOICED_PERIOD_SEC = 0.006;
const MIN_CLARITY = 0.6;
/** Enough for a sound between two clear pieces of the same vowel. */
const MIN_CLARITY_INSIDE = 0.35;
const MAX_GAP_STEPS = 5;
const SILENCE_RMS = 0.004;
/** How far a grain reaches to both sides, in periods of the original voice. */
const GRAIN_REACH = 1.15;
/** How far the next vibration may be from its expected place, in periods. */
const MARK_SEARCH = 0.2;
/** Keeps the marks on the peaks when similar shapes would let them drift. */
const PEAK_WEIGHT = 0.1;
/** Holds an even rhythm where no shape repeats itself. */
const RHYTHM_WEIGHT = 0.3;
/** How far pieces of a slowed down noise are moved, in their periods. */
const NOISE_SHUFFLE = 0.45;

/** Joins pieces of one sound that differ only in how clear the pitch is. */
function fillGaps(pitch: Float32Array, clarity: Float32Array): void {
  let last = -1;
  for (let i = 0; i < pitch.length; i++) {
    if (pitch[i] === 0) continue;
    const gap = i - last - 1;
    if (last >= 0 && gap > 0 && gap <= MAX_GAP_STEPS) {
      const inside = clarity.subarray(last + 1, i);
      const change = pitch[i] / pitch[last];
      if (
        inside.every((value) => value >= MIN_CLARITY_INSIDE) &&
        change > 0.8 &&
        change < 1.25
      ) {
        for (let k = 1; k <= gap; k++) {
          pitch[last + k] = pitch[last] * change ** (k / (gap + 1));
        }
      }
    }
    last = i;
  }
}

/** The pitch of every analysis step in Hz, 0 where there is no voice. */
export function trackPitch(
  samples: Float32Array,
  sampleRate: number,
): Float32Array {
  const hop = Math.round(ANALYSIS_HOP_SEC * sampleRate);
  const window = Math.round(ANALYSIS_WINDOW_SEC * sampleRate);
  const raw = new Float32Array(Math.max(1, Math.ceil(samples.length / hop)));
  const clarity = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const start = Math.max(0, i * hop - (window >> 1));
    const frame = samples.subarray(start, start + window);
    let energy = 0;
    for (const value of frame) energy += value * value;
    if (Math.sqrt(energy / Math.max(1, frame.length)) < SILENCE_RMS) continue;
    const pitch = estimatePitch(frame, sampleRate, ANALYSIS_SAMPLE_RATE);
    if (!pitch) continue;
    clarity[i] = pitch.clarity;
    if (pitch.clarity >= MIN_CLARITY) raw[i] = pitch.hz;
  }

  // A median over the neighbours removes single octave errors
  const smooth = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 0) continue;
    const near = Array.from(raw.subarray(Math.max(0, i - 2), i + 3)).filter(
      (hz) => hz > 0,
    );
    smooth[i] = near.length >= 3 ? percentile(near, 0.5) : 0;
  }
  fillGaps(smooth, clarity);
  return smooth;
}

export function medianPitch(
  samples: Float32Array,
  sampleRate: number,
): number | null {
  const voiced = Array.from(trackPitch(samples, sampleRate)).filter(
    (hz) => hz > 0,
  );
  return voiced.length >= 8 ? percentile(voiced, 0.5) : null;
}

/** How alike two pieces of the waveform are: 1 for the same shape. */
function similarity(
  samples: Float32Array,
  a: number,
  b: number,
  half: number,
): number {
  let product = 0;
  let energyA = 1e-9;
  let energyB = 1e-9;
  for (let k = -half; k <= half; k += 2) {
    const x = samples[a + k] ?? 0;
    const y = samples[b + k] ?? 0;
    product += x * y;
    energyA += x * x;
    energyB += y * y;
  }
  return product / Math.sqrt(energyA * energyB);
}

/**
 * One mark per vibration of the vocal cords. The first mark of a sound stands
 * on its highest peak, every next one where the waveform repeats itself: the
 * highest peak of a vibration may change its place, and marks that follow it
 * would make the voice rough.
 */
export function findPitchMarks(
  samples: Float32Array,
  sampleRate: number,
  pitch: Float32Array,
): PitchMark[] {
  const hop = Math.round(ANALYSIS_HOP_SEC * sampleRate);
  const unvoicedPeriod = Math.round(UNVOICED_PERIOD_SEC * sampleRate);
  let highest = 0;
  let lowest = 0;
  for (const value of samples) {
    if (value > highest) highest = value;
    else if (value < lowest) lowest = value;
  }
  const polarity = highest >= -lowest ? 1 : -1;

  const marks: PitchMark[] = [];
  const addUnvoiced = (from: number, to: number) => {
    for (let at = from; at < to; at += unvoicedPeriod) {
      marks.push({ position: at, period: unvoicedPeriod, voiced: false });
    }
  };

  let done = 0;
  for (let step = 0; step < pitch.length; step++) {
    if (pitch[step] === 0) continue;
    const firstStep = step;
    while (step + 1 < pitch.length && pitch[step + 1] > 0) step += 1;
    const lastStep = step;
    const start = Math.max(done, Math.round((firstStep - 0.5) * hop));
    const end = Math.min(samples.length, Math.round((lastStep + 0.5) * hop));
    const periodAt = (position: number) => {
      const at = Math.min(lastStep, Math.max(firstStep, position / hop));
      const left = Math.floor(at);
      const right = Math.min(lastStep, left + 1);
      const hz = pitch[left] + (pitch[right] - pitch[left]) * (at - left);
      return sampleRate / hz;
    };

    let anchor = start;
    for (let i = start; i < end; i++) {
      if (samples[i] * polarity > samples[anchor] * polarity) anchor = i;
    }
    const follow = (from: number, direction: 1 | -1): number => {
      const period = periodAt(from);
      const half = Math.round(period * 0.6);
      const expected = Math.round(from + direction * period);
      const reach = Math.round(period * MARK_SEARCH);
      let peak = 1e-6;
      for (let i = expected - reach; i <= expected + reach; i++) {
        peak = Math.max(peak, (samples[i] ?? 0) * polarity);
      }
      const rate = (at: number) =>
        similarity(samples, from, at, half) -
        RHYTHM_WEIGHT * ((at - expected) / reach) ** 2 +
        (PEAK_WEIGHT * (samples[at] ?? 0) * polarity) / peak;
      let best = expected;
      let bestRate = rate(expected);
      const compare = (at: number) => {
        const value = rate(at);
        if (value > bestRate) {
          bestRate = value;
          best = at;
        }
      };
      for (let shift = 3; shift <= reach; shift += 3) {
        compare(expected - shift);
        compare(expected + shift);
      }
      const middle = best;
      for (const shift of [-2, -1, 1, 2]) compare(middle + shift);
      return best;
    };

    const positions = [anchor];
    for (let at = follow(anchor, -1); at >= start; at = follow(at, -1)) {
      positions.unshift(at);
    }
    for (let at = follow(anchor, 1); at < end; at = follow(at, 1)) {
      positions.push(at);
    }
    addUnvoiced(done, positions[0] - unvoicedPeriod / 2);
    for (const position of positions) {
      marks.push({ position, period: periodAt(position), voiced: true });
    }
    done = Math.max(end, positions[positions.length - 1] + unvoicedPeriod);
  }
  addUnvoiced(done, samples.length);
  return marks;
}

/** Numbers from -1 to 1 without a pattern, the same for the same phrase. */
function scatter(index: number): number {
  return (Math.sin(index * 12.9898) * 43758.5453) % 1;
}

/**
 * Turns the voice into another one and changes its tempo (TD-PSOLA): the
 * vibrations of the vocal cords are cut out one by one and laid out again with
 * a new distance (pitch) and length (timbre).
 */
export function convertVoice(
  samples: Float32Array,
  sampleRate: number,
  target: VoiceConversionTarget,
  tempo = 1,
): Float32Array {
  const output = new Float32Array(
    Math.max(1, Math.round(samples.length / tempo)),
  );
  const pitch = trackPitch(samples, sampleRate);
  const voiced = Array.from(pitch).filter((hz) => hz > 0);
  if (voiced.length === 0) {
    for (let i = 0; i < output.length; i++) {
      output[i] = samples[Math.min(samples.length - 1, Math.round(i * tempo))];
    }
    return output;
  }
  const sourceMedian = percentile(voiced, 0.5);
  const marks = findPitchMarks(samples, sampleRate, pitch);
  const ratio = target.formantRatio;

  let markIndex = 0;
  let position = 0;
  let noiseCount = 0;
  while (position < output.length) {
    const wanted = position * tempo;
    while (
      markIndex + 1 < marks.length &&
      Math.abs(marks[markIndex + 1].position - wanted) <=
        Math.abs(marks[markIndex].position - wanted)
    ) {
      markIndex += 1;
    }
    const mark = marks[markIndex];
    let center = mark.position;
    let reach = mark.period;
    let step = mark.period / ratio;
    let gain = 1;
    if (mark.voiced) {
      const hz =
        target.medianHz *
        (sampleRate / mark.period / sourceMedian) ** target.melody;
      reach *= GRAIN_REACH;
      step = sampleRate / hz;
      // Fewer vibrations per second must not make vowels quieter than noises
      gain = Math.sqrt((step * ratio) / mark.period);
    } else if (tempo < ratio) {
      // The same piece of a noise twice in a row sounds like a tone
      noiseCount += 1;
      center = wanted + scatter(noiseCount) * NOISE_SHUFFLE * mark.period;
    }
    // Consonants have no pitch, but their timbre has to match the vowels
    const half = reach / ratio;
    const from = Math.max(0, Math.ceil(position - half));
    const to = Math.min(output.length - 1, Math.floor(position + half));
    for (let i = from; i <= to; i++) {
      const offset = (i - position) * ratio;
      const at = center + offset;
      const index = Math.floor(at);
      if (index < 1 || index + 2 >= samples.length) continue;
      const t = at - index;
      const a = samples[index - 1];
      const b = samples[index];
      const c = samples[index + 1];
      const d = samples[index + 2];
      // A straight line between samples would add ringing false tones
      const value =
        b +
        0.5 *
          t *
          (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
      output[i] +=
        gain * value * (0.5 + 0.5 * Math.cos((Math.PI * offset) / reach));
    }
    position += step;
  }

  let before = 0;
  let after = 0;
  let peak = 0;
  for (const value of samples) before += value * value;
  for (const value of output) {
    after += value * value;
    peak = Math.max(peak, Math.abs(value));
  }
  const loudness = Math.sqrt(
    before / samples.length / Math.max(1e-9, after / output.length),
  );
  // Cutting off the peaks would add a harsh sound
  const gain = Math.min(loudness, 0.98 / Math.max(1e-9, peak));
  for (let i = 0; i < output.length; i++) output[i] *= gain;
  return output;
}
