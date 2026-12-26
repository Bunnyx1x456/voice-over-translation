import { getLoadedSegments } from "../../utils/audioTap.ts";
import type { SoundSegment } from "../../utils/mediaSegments.ts";

/** The rate that speech recognizers of both Chrome and Edge understand. */
export const SPEECH_SAMPLE_RATE = 16_000;
/** Decoders may lose the very beginning of a piece, up to 80 ms of Opus. */
const MAX_JOINT_GAP_SEC = 0.25;
const MAX_DECODED = 8;

export interface SoundPiece {
  startSec: number;
  samples: Float32Array;
}

export async function decodeSegment(
  { init, bytes }: SoundSegment,
  sampleRate: number,
): Promise<Float32Array> {
  const file = new Uint8Array(init.length + bytes.length);
  file.set(init);
  file.set(bytes, init.length);
  const context = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await context.decodeAudioData(file.buffer);
  const mono = audio.getChannelData(0).slice();
  for (let channel = 1; channel < audio.numberOfChannels; channel++) {
    const other = audio.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] += other[i];
  }
  if (audio.numberOfChannels > 1) {
    for (let i = 0; i < mono.length; i++) mono[i] /= audio.numberOfChannels;
  }
  return mono;
}

/** Reads the sound that the page has already loaded, ahead of the playback. */
export class LoadedSound {
  /** `true` once a piece turned out to be protected or in an unknown format. */
  isUnreadable = false;
  private readonly decoded = new Map<SoundSegment, Promise<Float32Array>>();

  constructor(
    private readonly getSegments: () => readonly SoundSegment[],
    private readonly decode = (segment: SoundSegment) =>
      decodeSegment(segment, SPEECH_SAMPLE_RATE),
  ) {}

  static of(video: HTMLVideoElement): LoadedSound {
    return new LoadedSound(() => getLoadedSegments(video));
  }

  get isEmpty(): boolean {
    return this.getSegments().length === 0;
  }

  /**
   * Continuous sound from the given moment. It is shorter than `lengthSec` if
   * no more has been loaded and `null` if there is nothing at that moment.
   */
  async read(fromSec: number, lengthSec: number): Promise<SoundPiece | null> {
    const segments = this.getSegments();
    let index = segments.findLastIndex(
      ({ startSec }) => startSec <= fromSec + MAX_JOINT_GAP_SEC,
    );
    if (index < 0) return null;

    const samples = new Float32Array(
      Math.round(lengthSec * SPEECH_SAMPLE_RATE),
    );
    let filled = 0;
    for (; index < segments.length && filled < samples.length; index++) {
      const segment = segments[index];
      const atSec = fromSec + filled / SPEECH_SAMPLE_RATE;
      if (segment.startSec > atSec + MAX_JOINT_GAP_SEC) break;
      const sound = await this.getDecoded(segment);
      const offset = Math.round(
        (atSec - segment.startSec) * SPEECH_SAMPLE_RATE,
      );
      // The lost sound becomes silence, so that the rest keeps its time
      if (offset < 0) filled = Math.min(samples.length, filled - offset);
      const skip = Math.max(0, offset);
      const part = sound.subarray(skip, skip + samples.length - filled);
      samples.set(part, filled);
      filled += part.length;
    }
    return filled > 0
      ? { startSec: fromSec, samples: samples.subarray(0, filled) }
      : null;
  }

  private getDecoded(segment: SoundSegment): Promise<Float32Array> {
    const known = this.decoded.get(segment);
    if (known) return known;
    const sound = this.decode(segment).catch((err: unknown) => {
      this.isUnreadable = true;
      throw err;
    });
    this.decoded.set(segment, sound);
    for (const old of this.decoded.keys()) {
      if (this.decoded.size <= MAX_DECODED) break;
      this.decoded.delete(old);
    }
    return sound;
  }
}
