/** The range of human speech, from a deep male voice to a child. */
export const MIN_VOICE_HZ = 65;
export const MAX_VOICE_HZ = 420;

const WORKING_SAMPLE_RATE = 12_000;
/** A lower peak this close to the best one is the real period, not its multiple. */
const FIRST_PEAK_RATIO = 0.88;

export interface PitchEstimate {
  hz: number;
  /** How periodic the sound is: 1 is a pure tone, below 0.5 is noise. */
  clarity: number;
}

/** Averages neighbouring samples: enough of a low-pass filter to find a pitch. */
export function decimate(samples: Float32Array, factor: number): Float32Array {
  if (factor <= 1) return samples;
  const result = new Float32Array(Math.floor(samples.length / factor));
  for (let i = 0; i < result.length; i++) {
    let sum = 0;
    for (let k = 0; k < factor; k++) sum += samples[i * factor + k];
    result[i] = sum / factor;
  }
  return result;
}

/**
 * The pitch of a short piece of sound (McLeod's normalized autocorrelation).
 * `null` for silence and for sounds without a pitch in the range of a voice.
 */
export function estimatePitch(
  samples: Float32Array,
  sampleRate: number,
  workingSampleRate = WORKING_SAMPLE_RATE,
): PitchEstimate | null {
  const factor = Math.max(1, Math.floor(sampleRate / workingSampleRate));
  const data = decimate(samples, factor);
  const rate = sampleRate / factor;
  const minLag = Math.max(2, Math.floor(rate / MAX_VOICE_HZ));
  const maxLag = Math.min(data.length >> 1, Math.ceil(rate / MIN_VOICE_HZ) + 1);
  if (maxLag - minLag < 3) return null;

  const correlation = new Float32Array(maxLag + 1);
  let best = 0;
  for (let lag = minLag - 1; lag <= maxLag; lag++) {
    let product = 0;
    let energy = 0;
    for (let i = 0; i + lag < data.length; i++) {
      const a = data[i];
      const b = data[i + lag];
      product += a * b;
      energy += a * a + b * b;
    }
    correlation[lag] = energy > 1e-9 ? (2 * product) / energy : 0;
  }

  const isPeak = (lag: number) =>
    correlation[lag] > correlation[lag - 1] &&
    correlation[lag] >= correlation[lag + 1];
  for (let lag = minLag; lag < maxLag; lag++) {
    if (isPeak(lag)) best = Math.max(best, correlation[lag]);
  }
  if (best <= 0) return null;

  for (let lag = minLag; lag < maxLag; lag++) {
    if (!isPeak(lag) || correlation[lag] < best * FIRST_PEAK_RATIO) continue;
    const before = correlation[lag - 1];
    const peak = correlation[lag];
    const after = correlation[lag + 1];
    const curve = before - 2 * peak + after;
    const shift = curve === 0 ? 0 : (before - after) / (2 * curve);
    return { hz: rate / (lag + shift), clarity: peak };
  }
  return null;
}

/** The value below which the given share of the numbers lies. */
export function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * share;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}
