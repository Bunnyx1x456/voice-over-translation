import { describe, expect, test } from "vitest";
import {
  judgeVoice,
  SpeakerVoiceHistory,
  type VoiceFrame,
} from "../src/modules/freePipeline/speakerVoice";
import { VoiceCast } from "../src/modules/freePipeline/videoVoiceListener";
import {
  convertVoice,
  findPitchMarks,
  medianPitch,
  trackPitch,
} from "../src/modules/freePipeline/voiceConversion";
import { getGoogleVoiceConversion } from "../src/modules/freePipeline/voices";
import { estimatePitch } from "../src/utils/pitch";
import { measureTimbre } from "../src/utils/voiceTimbre";

const SAMPLE_RATE = 48_000;
const FRAME_SAMPLES = 2048;

interface Voice {
  pitchHz: number;
  /** The distance between formants: smaller for a longer vocal tract. */
  formantSpacingHz: number;
}
const MAN: Voice = { pitchHz: 115, formantSpacingHz: 1000 };
const HIGH_MAN: Voice = { pitchHz: 175, formantSpacingHz: 1010 };
const WOMAN: Voice = { pitchHz: 215, formantSpacingHz: 1190 };

/** Vibrations of the vocal cords that go through four resonators. */
function speak(voice: Voice, seconds: number): Float32Array {
  const samples = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  let phase = 0;
  for (let i = 0; i < samples.length; i++) {
    const melody = 1 + 0.12 * Math.sin((2 * Math.PI * 1.7 * i) / SAMPLE_RATE);
    phase += (voice.pitchHz * melody) / SAMPLE_RATE;
    if (phase >= 1) {
      phase -= 1;
      samples[i] = 1;
    }
  }
  let previous = 0;
  for (let i = 0; i < samples.length; i++) {
    previous = samples[i] + 0.97 * previous;
    samples[i] = previous;
  }
  for (let formant = 0; formant < 4; formant++) {
    const hz = voice.formantSpacingHz * (formant + 0.5);
    const radius = Math.exp((-Math.PI * (70 + 30 * formant)) / SAMPLE_RATE);
    const a = 2 * radius * Math.cos((2 * Math.PI * hz) / SAMPLE_RATE);
    const b = -radius * radius;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < samples.length; i++) {
      const y = (1 - a - b) * samples[i] + a * y1 + b * y2;
      y2 = y1;
      y1 = y;
      samples[i] = y;
    }
  }
  const peak = samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
  return samples.map((x) => (x / peak) * 0.5);
}

function listen(samples: Float32Array, fromMs = 0, stepMs = 45): VoiceFrame[] {
  const frames: VoiceFrame[] = [];
  const step = Math.round((stepMs / 1000) * SAMPLE_RATE);
  for (let at = 0; at + FRAME_SAMPLES <= samples.length; at += step) {
    const frame = samples.subarray(at, at + FRAME_SAMPLES);
    const pitch = estimatePitch(frame, SAMPLE_RATE);
    const timbre = measureTimbre(frame, SAMPLE_RATE);
    if (!pitch || !timbre) continue;
    frames.push({
      ...timbre,
      pitchHz: pitch.hz,
      timeMs: fromMs + (at / SAMPLE_RATE) * 1000,
    });
  }
  return frames;
}

function averageFormantSpacing(samples: Float32Array): number {
  const spacings = listen(samples).flatMap(
    ({ formantSpacing }) => formantSpacing ?? [],
  );
  return spacings.reduce((sum, x) => sum + x, 0) / spacings.length;
}

function hear(...turns: Array<[Voice, number]>): SpeakerVoiceHistory {
  const history = new SpeakerVoiceHistory();
  let startMs = 0;
  for (const [voice, seconds] of turns) {
    for (const frame of listen(speak(voice, seconds), startMs)) {
      history.add(frame);
    }
    startMs += seconds * 1000;
  }
  return history;
}

describe("estimatePitch", () => {
  test.each([80, 115, 175, 215, 330])("finds %i Hz", (pitchHz) => {
    const samples = speak({ pitchHz, formantSpacingHz: 1050 }, 0.2);
    const pitch = estimatePitch(
      samples.subarray(0, FRAME_SAMPLES),
      SAMPLE_RATE,
    );
    expect(pitch?.hz).toBeGreaterThan(pitchHz * 0.85);
    expect(pitch?.hz).toBeLessThan(pitchHz * 1.15);
  });

  test("hears no voice in silence", () => {
    const silence = new Float32Array(FRAME_SAMPLES);
    expect(estimatePitch(silence, SAMPLE_RATE)).toBeNull();
    expect(measureTimbre(silence, SAMPLE_RATE)).toBeNull();
  });
});

describe("measureTimbre", () => {
  test.each([MAN, HIGH_MAN, WOMAN])("measures formants of %o", (voice) => {
    const average = averageFormantSpacing(speak(voice, 0.5));
    expect(average * 1000).toBeGreaterThan(voice.formantSpacingHz * 0.93);
    expect(average * 1000).toBeLessThan(voice.formantSpacingHz * 1.07);
  });
});

describe("recognizing the speaker", () => {
  test.each([
    ["male", MAN],
    ["female", WOMAN],
  ] as const)("hears a %s voice", (gender, voice) => {
    expect(judgeVoice(listen(speak(voice, 2)))?.gender).toBe(gender);
  });

  test("does not judge by a fragment of a word", () => {
    expect(judgeVoice(listen(speak(MAN, 0.2)))).toBeNull();
  });

  test("notices that another person speaks", () => {
    const history = hear([MAN, 6], [WOMAN, 5], [MAN, 5]);
    expect(history.voiceAt(5500, true)?.gender).toBe("male");
    expect(history.voiceAt(9500, true)?.gender).toBe("female");
    expect(history.voiceAt(15_500, true)?.gender).toBe("male");
  });

  test("believes in a new person sooner after a question or a pause", () => {
    const history = hear([MAN, 6], [WOMAN, 3]);
    expect(history.voiceAt(9000)?.gender).toBe("male");
    history.expectTurn(6000);
    expect(history.voiceAt(9000)?.gender).toBe("female");
  });

  test("an excited phrase does not turn a man into a woman", () => {
    const excited: Voice = { pitchHz: 260, formantSpacingHz: 1060 };
    const history = hear([MAN, 8], [excited, 2], [MAN, 3]);
    for (let timeMs = 1000; timeMs <= 13_000; timeMs += 500) {
      expect(history.voiceAt(timeMs)?.gender).toBe("male");
    }
  });

  test("knows nothing about the places that were not played", () => {
    const history = hear([MAN, 4]);
    expect(history.voiceAt(120_000)).toBeNull();
    history.clear();
    expect(history.voiceAt(3000)).toBeNull();
  });

  test("repeated listening does not add new evidence", () => {
    const history = new SpeakerVoiceHistory();
    const frames = listen(speak(MAN, 1));
    for (const frame of frames) history.add(frame);
    const { size } = history;
    for (const frame of frames) history.add(frame);
    expect(history.size).toBe(size);
  });
});

describe("VoiceCast", () => {
  const voice = (
    gender: "male" | "female",
    pitchHz: number,
    frameCount = 60,
  ) => ({ gender, pitchHz, frameCount, confidence: 3 });

  test("keeps the voice of a person whose melody changes", () => {
    const cast = new VoiceCast();
    expect(cast.assign(voice("male", 110))).toBe(0);
    expect(cast.assign(voice("male", 125))).toBe(0);
    expect(cast.assign(voice("male", 104))).toBe(0);
  });

  test("gives another voice to another person of the same gender", () => {
    const cast = new VoiceCast();
    cast.assign(voice("male", 100));
    expect(cast.assign(voice("male", 170, 10))).toBe(0);
    expect(cast.assign(voice("male", 170))).toBe(1);
    expect(cast.assign(voice("male", 101))).toBe(0);
  });

  test("knows when both men and women speak", () => {
    const cast = new VoiceCast();
    cast.assign(voice("male", 100));
    expect(cast.isMixed).toBe(false);
    cast.assign(voice("female", 210));
    expect(cast.isMixed).toBe(true);
  });
});

describe("converting the Google voice", () => {
  test("only when its gender is wrong", () => {
    expect(getGoogleVoiceConversion("female:0:0", 197)).toBeNull();
    expect(getGoogleVoiceConversion("male:0:0", 127)).toBeNull();
    expect(getGoogleVoiceConversion("male:0:0", null)).toBeNull();
    expect(getGoogleVoiceConversion("male:0:0", 197)?.medianHz).toBeLessThan(
      130,
    );
    expect(
      getGoogleVoiceConversion("female:0:0", 127)?.medianHz,
    ).toBeGreaterThan(180);
  });

  test.each([
    ["male", WOMAN],
    ["female", MAN],
  ] as const)("makes the voice %s", (gender, original) => {
    const source = speak(original, 2);
    const target = getGoogleVoiceConversion(`${gender}:0:0`, original.pitchHz);
    if (!target) throw new Error("The voice has to be converted");
    const converted = convertVoice(source, SAMPLE_RATE, target);

    const pitch = medianPitch(converted, SAMPLE_RATE) ?? 0;
    expect(Math.abs(pitch / target.medianHz - 1)).toBeLessThan(0.08);

    const spacing = averageFormantSpacing(converted);
    const originalSpacing = averageFormantSpacing(source);
    if (gender === "male") expect(spacing).toBeLessThan(originalSpacing - 0.1);
    else expect(spacing).toBeGreaterThan(originalSpacing + 0.1);
  });

  test.each([0.8, 1, 1.5])("changes the tempo to %f", (tempo) => {
    const source = speak(WOMAN, 1);
    const target = { medianHz: 112, formantRatio: 0.84, melody: 0.75 };
    const converted = convertVoice(source, SAMPLE_RATE, target, tempo);
    expect(converted.length).toBe(Math.round(source.length / tempo));
    const pitch = medianPitch(converted, SAMPLE_RATE) ?? 0;
    expect(Math.abs(pitch / 112 - 1)).toBeLessThan(0.1);
    expect(converted.every((x) => Math.abs(x) <= 1)).toBe(true);
  });

  test("keeps an even rhythm when the highest peak changes its place", () => {
    // Every vibration has two peaks, and now one is higher, now the other
    const period = 240;
    const source = new Float32Array(SAMPLE_RATE);
    for (let i = 0; i < source.length; i++) {
      const cycle = Math.floor(i / period);
      const phase = i % period;
      const first = 0.5 + 0.04 * Math.sin(cycle * 0.7);
      const second = 0.5 - 0.04 * Math.sin(cycle * 0.7);
      source[i] =
        first * Math.exp(-(((phase - 60) / 16) ** 2)) +
        second * Math.exp(-(((phase - 104) / 16) ** 2)) -
        0.12;
    }
    const pitch = trackPitch(source, SAMPLE_RATE);
    const marks = findPitchMarks(source, SAMPLE_RATE, pitch).filter(
      (mark) => mark.voiced,
    );
    expect(marks.length).toBeGreaterThan(150);
    const steps = marks
      .slice(1)
      .map((mark, i) => mark.position - marks[i].position);
    expect(Math.max(...steps)).toBeLessThanOrEqual(period + 6);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(period - 6);
  });

  test("does not turn a slow noise into a tone", () => {
    let seed = 7;
    const noise = () => {
      seed = (seed * 48271) % 2147483647;
      return (seed / 2147483647 - 0.5) * 0.4;
    };
    const vowel = speak(WOMAN, 1);
    const source = new Float32Array(vowel.length * 3).map(noise);
    source.set(vowel);
    const target = { medianHz: 112, formantRatio: 0.84, melody: 0.9 };
    const converted = convertVoice(source, SAMPLE_RATE, target, 0.5);
    const hiss = converted.subarray(converted.length / 2);
    let energy = 0;
    for (const value of hiss) energy += value * value;
    let strongest = 0;
    for (let lag = 24; lag < SAMPLE_RATE / 80; lag++) {
      let product = 0;
      for (let i = lag; i < hiss.length; i++)
        product += hiss[i] * hiss[i - lag];
      strongest = Math.max(strongest, Math.abs(product) / energy);
    }
    expect(strongest).toBeLessThan(0.2);
  });
});
