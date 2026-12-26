/** Enough for the first four formants, which tell a man from a woman. */
const TIMBRE_SAMPLE_RATE = 12_000;
const PREDICTION_ORDER = 12;
const FORMANTS = 4;
const CEPSTRUM_SIZE = 6;
const PRE_EMPHASIS = 0.97;

export interface VoiceTimbre {
  /**
   * The average distance between formants in kHz: the longer the vocal tract,
   * the smaller it is. About 1.05 for men and 1.15 for women. `null` if the
   * formants are not clear.
   */
  formantSpacing: number | null;
  /** The general shape of the spectrum. */
  cepstrum: number[];
}

/** Low-pass filter and downsampling in one step. */
function downsample(samples: Float32Array, factor: number): Float32Array {
  if (factor <= 1) return samples;
  const half = factor * 8;
  const taps = new Float32Array(2 * half + 1);
  const cutoff = 0.9 / factor;
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const sinc =
      i === 0 ? cutoff : Math.sin(Math.PI * cutoff * i) / (Math.PI * i);
    taps[i + half] = sinc * (0.54 + 0.46 * Math.cos((Math.PI * i) / half));
    sum += taps[i + half];
  }
  const result = new Float32Array(
    Math.max(0, Math.floor((samples.length - 2 * half) / factor)),
  );
  for (let k = 0; k < result.length; k++) {
    let value = 0;
    for (let j = 0; j < taps.length; j++) {
      value += taps[j] * samples[k * factor + j];
    }
    result[k] = value / sum;
  }
  return result;
}

function autocorrelate(samples: Float32Array, lags: number): number[] {
  const size = samples.length;
  const windowed = new Float64Array(size);
  for (let i = 1; i < size; i++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size);
    windowed[i] = (samples[i] - PRE_EMPHASIS * samples[i - 1]) * hann;
  }
  const result: number[] = [];
  for (let lag = 0; lag <= lags; lag++) {
    let sum = 0;
    for (let i = lag; i < size; i++) sum += windowed[i] * windowed[i - lag];
    result.push(sum);
  }
  return result;
}

/** Linear prediction (Levinson–Durbin): a filter in the shape of the mouth. */
function predict(correlation: readonly number[]): number[] {
  let filter = [1];
  let error = correlation[0] * 1.0001;
  for (let i = 1; i < correlation.length; i++) {
    let sum = 0;
    for (let j = 0; j < i; j++) sum += filter[j] * correlation[i - j];
    const reflection = -sum / error;
    const previous = [...filter, 0];
    filter = previous.map((value, j) => value + reflection * previous[i - j]);
    error *= 1 - reflection * reflection;
  }
  return filter;
}

function toCepstrum(filter: readonly number[]): number[] {
  const cepstrum = [0];
  for (let m = 1; m <= CEPSTRUM_SIZE; m++) {
    let value = -filter[m];
    for (let k = 1; k < m; k++) value -= (k / m) * cepstrum[k] * filter[m - k];
    cepstrum.push(value);
  }
  return cepstrum.slice(1);
}

/** Roots of a polynomial that starts with 1 (Durand–Kerner). */
function findRoots(polynomial: readonly number[]): Array<[number, number]> {
  const degree = polynomial.length - 1;
  const roots = Array.from({ length: degree }, (_, i): [number, number] => {
    const angle = (2 * Math.PI * i) / degree + 0.4;
    return [0.9 * Math.cos(angle), 0.9 * Math.sin(angle)];
  });
  for (let step = 0; step < 60; step++) {
    let change = 0;
    for (let i = 0; i < degree; i++) {
      const [x, y] = roots[i];
      let re = 1;
      let im = 0;
      for (let k = 1; k <= degree; k++) {
        [re, im] = [re * x - im * y + polynomial[k], re * y + im * x];
      }
      let divisorRe = 1;
      let divisorIm = 0;
      for (let j = 0; j < degree; j++) {
        if (j === i) continue;
        const dx = x - roots[j][0];
        const dy = y - roots[j][1];
        [divisorRe, divisorIm] = [
          divisorRe * dx - divisorIm * dy,
          divisorRe * dy + divisorIm * dx,
        ];
      }
      const size = divisorRe * divisorRe + divisorIm * divisorIm || 1e-30;
      const stepRe = (re * divisorRe + im * divisorIm) / size;
      const stepIm = (im * divisorRe - re * divisorIm) / size;
      roots[i] = [x - stepRe, y - stepIm];
      change = Math.max(change, Math.abs(stepRe) + Math.abs(stepIm));
    }
    if (change < 1e-7) break;
  }
  return roots;
}

function measureFormantSpacing(
  filter: readonly number[],
  sampleRate: number,
): number | null {
  const formants = findRoots(filter)
    .filter(([, im]) => im > 1e-6)
    .map(([re, im]) => ({
      hz: (Math.atan2(im, re) * sampleRate) / (2 * Math.PI),
      width: (-Math.log(Math.hypot(re, im)) * sampleRate) / Math.PI,
    }))
    .filter(({ hz, width }) => hz > 180 && hz < 5300 && width < 600)
    .map(({ hz }) => hz)
    .sort((a, b) => a - b);
  if (formants.length < FORMANTS) return null;

  // Formants of an even tube lie at 0.5, 1.5, 2.5… of the spacing
  let product = 0;
  let norm = 0;
  for (let i = 0; i < FORMANTS; i++) {
    product += formants[i] * (i + 0.5);
    norm += (i + 0.5) ** 2;
  }
  return product / norm / 1000;
}

/** Describes the timbre of about 40 ms of a voiced sound. */
export function measureTimbre(
  samples: Float32Array,
  sampleRate: number,
): VoiceTimbre | null {
  const factor = Math.max(1, Math.round(sampleRate / TIMBRE_SAMPLE_RATE));
  const data = downsample(samples, factor);
  if (data.length < PREDICTION_ORDER * 8) return null;
  const correlation = autocorrelate(data, PREDICTION_ORDER);
  return describeTimbre(correlation, sampleRate / factor);
}

export function describeTimbre(
  correlation: readonly number[],
  sampleRate: number,
): VoiceTimbre | null {
  if (!(correlation[0] > 1e-9)) return null;
  const filter = predict(correlation);
  return {
    formantSpacing: measureFormantSpacing(filter, sampleRate),
    cepstrum: toCepstrum(filter),
  };
}
