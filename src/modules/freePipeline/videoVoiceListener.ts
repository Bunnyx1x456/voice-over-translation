import { getLoadedSegments } from "#utils/audioTap.ts";
import type { SoundSegment } from "#utils/mediaSegments.ts";
import { captureAudioTrack } from "#utils/videoAudio.ts";
import { estimatePitch } from "../../utils/pitch.ts";
import { measureTimbre } from "../../utils/voiceTimbre.ts";
import { decodeSegment } from "./loadedSound.ts";
import {
  type HeardVoice,
  judgeVoice,
  SpeakerVoiceHistory,
  type VoiceFrame,
} from "./speakerVoice.ts";
import {
  formatSpeakerDescriptor,
  parseSpeakerDescriptor,
  type SpeakerGender,
} from "./voices.ts";

const TICK_MS = 90;
const FRAME_SAMPLES = 2048;
/** Keeps 0.7 s of sound, so that nothing is lost when the page is busy. */
const BUFFER_SAMPLES = 16 * FRAME_SAMPLES;
const MIN_RMS = 0.01;
const MIN_CLARITY = 0.75;

/** Sound loaded in advance is analysed before it is heard. */
const AHEAD_SAMPLE_RATE = 48_000;
const AHEAD_HORIZON_SEC = 45;
const AHEAD_FRAMES_PER_TICK = 10;

/** How long a phrase may wait for the first sounds of a new person. */
const NEW_VOICE_WAIT_MS = 700;
const NEW_VOICE_CONFIDENCE = 0.8;
/** After this much speech of one person every pause is just a pause. */
const MONOLOGUE_FRAMES = 300;

/** The melody of one person changes less than the voices of two people. */
const SAME_PERSON_SEMITONES = 4;
const MIN_FRAMES_FOR_NEW_PERSON = 40;
const CERTAIN_FRAMES = 24;
const CERTAIN_CONFIDENCE = 1.5;
const MAX_PEOPLE = 4;

function semitonesBetween(a: number, b: number): number {
  return Math.abs(12 * Math.log2(a / b));
}

function measureFrame(
  samples: Float32Array,
  sampleRate: number,
  timeMs: number,
): VoiceFrame | null {
  let energy = 0;
  for (const value of samples) energy += value * value;
  if (Math.sqrt(energy / samples.length) < MIN_RMS) return null;

  const pitch = estimatePitch(samples, sampleRate);
  if (!pitch || pitch.clarity < MIN_CLARITY) return null;
  const timbre = measureTimbre(samples, sampleRate);
  return timbre && { ...timbre, timeMs, pitchHz: pitch.hz };
}

/** Keeps the same translation voice for the same person. */
export class VoiceCast {
  private readonly pitches: Record<SpeakerGender, number[]> = {
    male: [],
    female: [],
  };

  private readonly certain = new Set<SpeakerGender>();

  /** `true` if both men and women have certainly spoken in the video. */
  get isMixed(): boolean {
    return this.certain.size > 1;
  }

  clear(): void {
    this.pitches.male = [];
    this.pitches.female = [];
    this.certain.clear();
  }

  assign({ gender, pitchHz, confidence, frameCount }: HeardVoice): number {
    if (confidence >= CERTAIN_CONFIDENCE && frameCount >= CERTAIN_FRAMES) {
      this.certain.add(gender);
    }
    const people = this.pitches[gender];
    let closest = 0;
    for (let i = 1; i < people.length; i++) {
      if (
        semitonesBetween(people[i], pitchHz) <
        semitonesBetween(people[closest], pitchHz)
      ) {
        closest = i;
      }
    }
    const isNew =
      people.length === 0 ||
      (semitonesBetween(people[closest], pitchHz) > SAME_PERSON_SEMITONES &&
        frameCount >= MIN_FRAMES_FOR_NEW_PERSON &&
        people.length < MAX_PEOPLE);
    if (isNew) return people.push(pitchHz) - 1;

    people[closest] = people[closest] * 0.8 + pitchHz * 0.2;
    return closest;
  }
}

/**
 * Listens to the video while it plays and tells whose voice, a man's or a
 * woman's, a translated phrase needs.
 */
export class VideoVoiceListener {
  private readonly history = new SpeakerVoiceHistory();
  private readonly cast = new VoiceCast();
  private readonly buffer = new Float32Array(BUFFER_SAMPLES);
  /** The time of the audio context up to which the sound is analysed. */
  private heardUntilSec = 0;
  private video: HTMLVideoElement | null = null;
  private context: AudioContext | null = null;
  private track: MediaStreamTrack | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastSpeaker: string | null = null;
  private knownSegments = new WeakSet<SoundSegment>();
  private aheadSound: {
    startSec: number;
    samples: Float32Array;
    position: number;
  } | null = null;
  private isDecoding = false;

  private readonly forget = () => {
    this.knownSegments = new WeakSet();
    this.aheadSound = null;
    this.history.clear();
    this.cast.clear();
    this.lastSpeaker = null;
  };

  attach(video: HTMLVideoElement, context: AudioContext | null): void {
    this.detach();
    if (!context) return;
    this.forget();
    this.video = video;
    this.context = context;
    // The same element shows another video or an advertisement
    video.addEventListener("emptied", this.forget);
    this.timer = setInterval(() => this.listen(), TICK_MS);
  }

  detach(): void {
    clearInterval(this.timer);
    this.video?.removeEventListener("emptied", this.forget);
    this.disconnect();
    this.video = null;
    this.context = null;
  }

  /**
   * The speaker of a phrase by what has been heard so far. Without any sound it
   * is the last known one or, at the very beginning, the guess from the text.
   */
  speakerAt(endMs: number, fallbackSpeakerId?: string): string {
    const voice = this.history.voiceAt(endMs, this.cast.isMixed);
    return voice
      ? this.describe(voice, fallbackSpeakerId)
      : (this.lastSpeaker ?? fallbackSpeakerId ?? "male:0:0");
  }

  /** Another person may start to speak at this moment. */
  expectTurn(timeMs: number): void {
    this.history.expectTurn(timeMs);
  }

  /** Whether it is worth hearing a new person out before translating them. */
  shouldHearOut(startMs: number, endMs: number, isNewTurn: boolean): boolean {
    if (isNewTurn) this.history.expectTurn(startMs);
    if (!this.analyser || this.context?.state !== "running") return false;
    // The phrase is over: nothing more will be heard
    if (this.video && this.video.currentTime * 1000 > endMs) return false;
    if (this.judgeTurn(startMs, endMs)) return false;
    if (!this.history.voiceAt(endMs, this.cast.isMixed)) return true;
    return (
      isNewTurn && (this.cast.isMixed || this.history.size < MONOLOGUE_FRAMES)
    );
  }

  async hearOut(
    startMs: number,
    endMs: number,
    fallbackSpeakerId?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const deadline = performance.now() + NEW_VOICE_WAIT_MS;
    while (!signal?.aborted && performance.now() < deadline) {
      const voice = this.judgeTurn(startMs, endMs);
      if (voice) return this.describe(voice, fallbackSpeakerId);
      await new Promise((resolve) => setTimeout(resolve, TICK_MS));
    }
    return this.speakerAt(endMs, fallbackSpeakerId);
  }

  private judgeTurn(startMs: number, endMs: number): HeardVoice | null {
    const voice = judgeVoice(this.history.between(startMs, endMs));
    return voice && voice.confidence >= NEW_VOICE_CONFIDENCE ? voice : null;
  }

  private describe(voice: HeardVoice, fallbackSpeakerId?: string): string {
    this.lastSpeaker = formatSpeakerDescriptor(
      voice.gender,
      this.cast.assign(voice),
      parseSpeakerDescriptor(fallbackSpeakerId).globalId,
    );
    return this.lastSpeaker;
  }

  private listen(): void {
    const { video, context } = this;
    if (!video || !context) return;
    this.listenAhead(video);
    if (context.state !== "running") return;
    if (video.paused || video.seeking) {
      this.heardUntilSec = context.currentTime;
      return;
    }
    try {
      const track = captureAudioTrack(video);
      if (track !== this.track) this.connect(context, track);
      this.analyseNewSound(context, video);
    } catch {
      // The sound is protected: only the text can tell who speaks
      this.detach();
    }
  }

  /** A little at a time, so that the page stays quick. */
  private listenAhead(video: HTMLVideoElement): void {
    const sound = this.aheadSound;
    if (sound) {
      for (let i = 0; i < AHEAD_FRAMES_PER_TICK; i++) {
        const end = sound.position + FRAME_SAMPLES;
        if (end > sound.samples.length) {
          this.aheadSound = null;
          return;
        }
        const frame = measureFrame(
          sound.samples.subarray(sound.position, end),
          AHEAD_SAMPLE_RATE,
          (sound.startSec + sound.position / AHEAD_SAMPLE_RATE) * 1000,
        );
        if (frame) this.history.add(frame);
        sound.position = end;
      }
      return;
    }
    if (this.isDecoding) return;

    const segments = getLoadedSegments(video);
    const nowSec = video.currentTime;
    const next = segments.find(
      (segment, i) =>
        !this.knownSegments.has(segment) &&
        segment.startSec < nowSec + AHEAD_HORIZON_SEC &&
        (segments[i + 1]?.startSec ?? Number.POSITIVE_INFINITY) > nowSec,
    );
    if (!next) return;
    this.knownSegments.add(next);
    const known = this.knownSegments;
    this.isDecoding = true;
    void decodeSegment(next, AHEAD_SAMPLE_RATE)
      .then((samples) => {
        if (known !== this.knownSegments) return;
        this.aheadSound = { startSec: next.startSec, samples, position: 0 };
      })
      // Protected sound is still heard while it plays
      .catch(() => undefined)
      .finally(() => {
        this.isDecoding = false;
      });
  }

  private analyseNewSound(
    { currentTime, sampleRate }: AudioContext,
    video: HTMLVideoElement,
  ): void {
    if (!this.analyser) return;
    const frameSec = FRAME_SAMPLES / sampleRate;
    const maxFrames = BUFFER_SAMPLES / FRAME_SAMPLES;
    const newFrames = Math.floor((currentTime - this.heardUntilSec) / frameSec);
    const frames = Math.min(newFrames, maxFrames);
    if (frames <= 0) return;
    this.heardUntilSec = currentTime;

    const nowMs = video.currentTime * 1000;
    const frameMs = frameSec * 1000 * video.playbackRate;
    this.analyser.getFloatTimeDomainData(this.buffer);
    for (let age = frames; age > 0; age--) {
      const start = BUFFER_SAMPLES - age * FRAME_SAMPLES;
      const samples = this.buffer.subarray(start, start + FRAME_SAMPLES);
      const frame = measureFrame(samples, sampleRate, nowMs - age * frameMs);
      if (frame) this.history.add(frame);
    }
  }

  private connect(context: AudioContext, track: MediaStreamTrack | null): void {
    this.disconnect();
    if (!track) return;
    this.track = track;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = BUFFER_SAMPLES;
    this.heardUntilSec = context.currentTime;
    this.source = context.createMediaStreamSource(new MediaStream([track]));
    this.source.connect(this.analyser);
  }

  private disconnect(): void {
    this.source?.disconnect();
    this.analyser?.disconnect();
    this.source = null;
    this.analyser = null;
    this.track = null;
  }
}
