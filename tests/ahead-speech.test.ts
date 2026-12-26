import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const RATE = 16_000;
const speech = vi.hoisted(() => ({
  texts: [] as string[],
  heard: [] as number[],
}));

vi.mock("#modules/translateText/service.ts", () => ({
  translateLines: async ([text]: string[]) => [`УКР(${text})`],
}));
vi.mock("../src/modules/freePipeline/phraseRecognizer", async (original) => ({
  ...(await original<object>()),
  recognizePhrase: async (_: unknown, samples: Float32Array) => {
    speech.heard.push(samples.length);
    return speech.texts.shift() ?? "";
  },
}));

const { createSegmentParser } = await import("../src/utils/mediaSegments");
const { getLoadedSegments, installAudioTap } = await import(
  "../src/utils/audioTap"
);
const { LoadedSound } = await import("../src/modules/freePipeline/loadedSound");
const { cutSpeech } = await import("../src/modules/freePipeline/speechCutter");
const { findJoint, joinWords, splitAll, timeWords } = await import(
  "../src/modules/freePipeline/transcript"
);
const { AheadSpeech } = await import("../src/modules/freePipeline/aheadSpeech");
const { HeardText, RecognitionError } = await import(
  "../src/modules/freePipeline/phraseRecognizer"
);
const { LiveSpeechSubtitles } = await import(
  "../src/modules/freePipeline/liveSpeech"
);

type SoundSegment = ReturnType<
  NonNullable<ReturnType<typeof createSegmentParser>>["push"]
>[number];

const bytesOf = (...parts: (number | number[] | Uint8Array | string)[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string"
        ? [...part].map((char) => char.charCodeAt(0))
        : typeof part === "number"
          ? [part]
          : [...part],
    ),
  );

function element(id: number[], data: Uint8Array): Uint8Array {
  return bytesOf(id, 0x40 | (data.length >> 8), data.length & 0xff, data);
}
const CLUSTER_ID = [0x1f, 0x43, 0xb6, 0x75];
const block = (length: number) => element([0xa3], new Uint8Array(length));
const timecode = (ms: number) => element([0xe7], bytesOf(ms >> 8, ms & 0xff));
const webmHeader = bytesOf(
  element([0x1a, 0x45, 0xdf, 0xa3], bytesOf("webm")),
  [0x18, 0x53, 0x80, 0x67, 0x01, 255, 255, 255, 255, 255, 255, 255],
  element(
    [0x15, 0x49, 0xa9, 0x66],
    element([0x2a, 0xd7, 0xb1], bytesOf(0x0f, 0x42, 0x40)),
  ),
  element([0x16, 0x54, 0xae, 0x6b], bytesOf("opus")),
);

function box(type: string, ...data: (number[] | Uint8Array)[]): Uint8Array {
  const body = bytesOf(...data);
  const size = body.length + 8;
  return bytesOf(0, 0, size >> 8, size & 0xff, type, body);
}
const uint32 = (value: number) => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];

function pushInPieces(
  mime: string,
  data: Uint8Array,
  size: number,
): SoundSegment[] {
  const parser = createSegmentParser(mime);
  if (!parser) throw new Error("no parser");
  const found: SoundSegment[] = [];
  for (let at = 0; at < data.length; at += size) {
    found.push(...parser.push(data.slice(at, at + size)));
  }
  return found;
}

describe("createSegmentParser", () => {
  test.each([7, 64, 5000])("finds clusters of WebM by %i bytes", (size) => {
    const first = element(CLUSTER_ID, bytesOf(timecode(0), block(300)));
    const second = element(CLUSTER_ID, bytesOf(timecode(10_001), block(90)));
    const found = pushInPieces(
      'audio/webm; codecs="opus"',
      bytesOf(webmHeader, first, second),
      size,
    );
    expect(found.map(({ startSec }) => startSec)).toEqual([0, 10.001]);
    expect(found[1].bytes).toEqual(second);
    expect(found[1].init).toEqual(found[0].init);
    expect(String.fromCharCode(...found[0].init)).toContain("opus");
  });

  test("ends a cluster of an unknown length where the next one begins", () => {
    const open = (ms: number) =>
      bytesOf(
        CLUSTER_ID,
        [0x01, 255, 255, 255, 255, 255, 255, 255],
        timecode(ms),
        block(20),
      );
    const found = pushInPieces(
      "audio/webm",
      bytesOf(webmHeader, open(1000), open(2000), open(3000)),
      11,
    );
    expect(found.map(({ startSec }) => startSec)).toEqual([1, 2]);
  });

  test("finds fragments of MP4", () => {
    const header = bytesOf(
      box("ftyp", bytesOf("iso5")),
      box(
        "moov",
        box(
          "trak",
          box("mdia", box("mdhd", new Uint8Array(12), uint32(48_000))),
        ),
      ),
    );
    const fragment = (time: number) =>
      bytesOf(
        box(
          "moof",
          box("traf", box("tfdt", [1, 0, 0, 0], uint32(0), uint32(time))),
        ),
        box("mdat", new Uint8Array(50)),
      );
    const found = pushInPieces(
      "audio/mp4; codecs=mp4a.40.2",
      bytesOf(header, fragment(0), fragment(240_000)),
      13,
    );
    expect(found.map(({ startSec }) => startSec)).toEqual([0, 5]);
    expect(found[1].init).toEqual(header);
    expect(found[1].bytes).toEqual(fragment(240_000));
  });

  test("ignores pictures and sound mixed with them", () => {
    expect(createSegmentParser('video/webm; codecs="vp9"')).toBeNull();
    expect(createSegmentParser("video/mp4")).toBeNull();
  });
});

describe("installAudioTap", () => {
  function createPage() {
    class FakeSourceBuffer {
      timestampOffset = 0;
      mode = "segments";
      appended: unknown[] = [];
      appendBuffer(data: unknown) {
        this.appended.push(data);
      }
      abort() {}
    }
    class FakeMediaSource {
      addSourceBuffer(_type: string) {
        return new FakeSourceBuffer();
      }
    }
    let count = 0;
    const page = {
      MediaSource: FakeMediaSource,
      SourceBuffer: FakeSourceBuffer,
      URL: { createObjectURL: (_: unknown) => `blob:${++count}` },
    };
    vi.stubGlobal("MediaSource", FakeMediaSource);
    installAudioTap(page as never);
    return page;
  }
  const cluster = (ms: number, length = 10) =>
    element(CLUSTER_ID, bytesOf(timecode(ms), block(length)));

  test("keeps the sound of every source apart and in order", () => {
    const page = createPage();
    const open = () => {
      const source = new page.MediaSource();
      const src = page.URL.createObjectURL(source);
      const sound = source.addSourceBuffer("audio/webm");
      source.addSourceBuffer("video/webm").appendBuffer(bytesOf(webmHeader));
      return { src, source, sound };
    };
    const ad = open();
    const video = open();
    ad.sound.appendBuffer(bytesOf(webmHeader, cluster(0)));
    video.sound.appendBuffer(bytesOf(webmHeader, cluster(20_000)).buffer);
    video.sound.appendBuffer(cluster(10_000));
    video.sound.appendBuffer(cluster(20_000, 30));

    const read = (src: string) =>
      getLoadedSegments({ src } as HTMLVideoElement, page as never);
    expect(read(video.src).map(({ startSec }) => startSec)).toEqual([10, 20]);
    expect(read(video.src)[1].bytes).toEqual(cluster(20_000, 30));
    expect(read(ad.src)).toHaveLength(1);
    expect(read("https://example.com/video.mp4")).toEqual([]);
    expect(video.sound.appended).toHaveLength(3);
  });

  test("does not break the player when the stream is not what it says", () => {
    const { sound } = (() => {
      const page = createPage();
      return { sound: new page.MediaSource().addSourceBuffer("audio/mp4") };
    })();
    expect(() =>
      sound.appendBuffer(new Uint8Array(40).fill(255)),
    ).not.toThrow();
    expect(() => sound.appendBuffer(null as never)).not.toThrow();
  });
});

const segment = (startSec: number, lengthSec: number) =>
  ({
    startSec,
    init: new Uint8Array(),
    bytes: new Uint8Array(Math.round(lengthSec * 100)),
  }) satisfies SoundSegment;

describe("LoadedSound", () => {
  /** Every sample holds the time when it sounds. */
  const decode = async ({ startSec, bytes }: SoundSegment) =>
    Float32Array.from(
      { length: (bytes.length / 100) * RATE },
      (_, i) => startSec + i / RATE,
    );

  test("joins pieces and stops where nothing is loaded", async () => {
    const sound = new LoadedSound(
      () => [segment(0, 10), segment(10.001, 5), segment(30, 5)],
      decode,
    );
    const piece = await sound.read(8, 20);
    expect((piece?.samples.length ?? 0) / RATE).toBeCloseTo(7, 1);
    expect(piece?.samples[4 * RATE]).toBeCloseTo(12, 1);
    expect(await sound.read(20, 5)).toBeNull();
  });

  test("keeps the time when a decoder loses the beginning of a piece", async () => {
    const sound = new LoadedSound(
      () => [segment(0, 1), segment(1.08, 1), segment(2.16, 1)],
      decode,
    );
    const piece = await sound.read(0, 3);
    expect(piece?.samples[1.04 * RATE]).toBe(0);
    expect(piece?.samples[2.5 * RATE]).toBeCloseTo(2.5, 2);
  });

  test("tells that the sound is protected", async () => {
    const sound = new LoadedSound(
      () => [segment(0, 10)],
      () => Promise.reject(new Error("cannot decode")),
    );
    await expect(sound.read(0, 5)).rejects.toThrow();
    expect(sound.isUnreadable).toBe(true);
  });
});

/** A voice in the given moments and a much quieter noise between them. */
function voice(lengthSec: number, ...spoken: [number, number][]) {
  let seed = 1;
  return Float32Array.from({ length: lengthSec * RATE }, (_, i) => {
    const sec = i / RATE;
    seed = (seed * 16_807) % 2_147_483_647;
    const noise = (seed / 2_147_483_647 - 0.5) * 0.004;
    const isSpoken = spoken.some(([from, to]) => sec >= from && sec < to);
    return noise + (isSpoken ? 0.3 * Math.sin(2 * Math.PI * 600 * sec) : 0);
  });
}

describe("cutSpeech", () => {
  test("ends a phrase on a pause", () => {
    const cut = cutSpeech(voice(11, [1, 4.5], [5.2, 9]), RATE);
    expect(cut?.isForced).toBe(false);
    expect(cut?.speech?.startSec).toBeCloseTo(0.85, 1);
    expect(cut?.speech?.endSec).toBeCloseTo(4.65, 1);
    expect(cut?.endSec).toBeGreaterThan(4.5);
    expect(cut?.endSec).toBeLessThan(5.2);
  });

  test("ignores short pauses inside a short phrase", () => {
    const cut = cutSpeech(voice(8, [0.5, 1.2], [1.5, 2.6], [4, 7]), RATE);
    expect(cut?.speech?.endSec).toBeCloseTo(2.75, 1);
  });

  test("cuts speech without pauses and tells about it", () => {
    const cut = cutSpeech(voice(11, [0, 11]), RATE, { maxSec: 3.5 });
    expect(cut?.isForced).toBe(true);
    expect(cut?.endSec).toBeLessThanOrEqual(3.6);
  });

  test("waits for more sound unless it is the last one", () => {
    const unfinished = voice(3, [1, 3]);
    expect(cutSpeech(unfinished, RATE)).toBeNull();
    expect(
      cutSpeech(unfinished, RATE, { isLast: true })?.speech,
    ).not.toBeNull();
    expect(cutSpeech(voice(5), RATE)?.speech).toBeNull();
  });
});

describe("transcript", () => {
  const words = (text: string, startSec: number) =>
    text.split(" ").map((word, i) => ({
      text: word,
      startSec: startSec + i * 0.5,
      endSec: startSec + i * 0.5 + 0.4,
    }));

  test("spreads words over the moments with speech", () => {
    const sound = voice(6, [1, 2], [4, 5]);
    const timed = timeWords("aaaa bbbb cccc dddd", "en", sound, RATE, 100);
    expect(timed.map(({ text }) => text).join(" ")).toBe("aaaa bbbb cccc dddd");
    expect(timed[0].startSec).toBeCloseTo(101, 1);
    expect(timed[2].startSec).toBeCloseTo(104, 1);
    expect(timed[3].endSec).toBeCloseTo(105, 1);
    expect(timeWords("слово", "uk", voice(2), RATE, 0).length).toBeLessThan(2);
  });

  test("finds words that were heard twice", () => {
    const joint = findJoint(
      words("able to figure out control", 10),
      words("figure out controlled powered flight", 11),
      12,
    );
    expect(joint).toEqual({ keep: 4, skip: 2 });
  });

  test("uses the time when nothing repeats", () => {
    const joint = findJoint(
      words("one two three", 0),
      words("four five six", 1),
      1.1,
    );
    expect(joint).toEqual({ keep: 2, skip: 0 });
  });

  test("keeps sentences whole and cuts the ones that are too long", () => {
    const phrases = splitAll([
      ...words("Yes. This is the first long sentence.", 0),
      ...words("and then it goes on, without any end at all or even a", 20),
      ...words("pause for a very long time indeed", 26.5),
    ]);
    const texts = phrases.map((phrase) => joinWords(phrase, "en"));
    expect(texts[0]).toBe("Yes. This is the first long sentence.");
    expect(texts.length).toBeGreaterThan(2);
    for (const phrase of phrases) {
      const length = phrase[phrase.length - 1].endSec - phrase[0].startSec;
      expect(length).toBeLessThanOrEqual(9);
    }
  });

  test("writes Chinese without spaces", () => {
    const timed = timeWords("你好 世界", "zh", voice(2, [0, 2]), RATE, 0);
    expect(joinWords(timed, "zh")).toBe("你好世界");
  });
});

test("HeardText keeps the words that Chrome drops in the middle", () => {
  const heard = new HeardText();
  const update = (...texts: string[]) =>
    heard.update(
      texts.map((transcript) => ({
        0: { transcript },
        isFinal: false,
      })) as never,
    );
  update("on how I");
  update("on how I thought the world", "worked and even");
  update("the way");
  update("the way in which I operate");
  expect(heard.text).toBe(
    "on how I thought the world worked and even the way in which I operate",
  );
});

describe("AheadSpeech", () => {
  function setup(lengthSec: number, ...spoken: [number, number][]) {
    const samples = voice(lengthSec, ...spoken);
    const state = { nowSec: 0, loadedSec: lengthSec, isEmpty: false };
    const calls: {
      seconds: number;
      signal: AbortSignal;
      answer: (text: string) => void;
      fail: (error: Error) => void;
    }[] = [];
    const phrases: { text: string; startMs: number; durationMs: number }[] = [];
    const ahead = new AheadSpeech({
      sound: {
        get isEmpty() {
          return state.isEmpty;
        },
        isUnreadable: false,
        read: async (fromSec: number, wantedSec: number) => {
          const part = samples.subarray(
            Math.round(fromSec * RATE),
            Math.round(Math.min(state.loadedSec, fromSec + wantedSec) * RATE),
          );
          return part.length > 0 ? { startSec: fromSec, samples: part } : null;
        },
      } as never,
      lang: "en",
      getTimeSec: () => state.nowSec,
      getDurationSec: () => lengthSec,
      recognize: (sound, signal) =>
        new Promise((resolve, reject) => {
          calls.push({
            seconds: sound.length / RATE,
            signal,
            answer: resolve,
            fail: reject,
          });
        }),
      onPhrase: (phrase) => phrases.push(phrase),
    });
    const settle = async () => {
      for (let i = 0; i < 40; i++) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const tick = async () => {
      ahead.update();
      await settle();
    };
    return { ahead, state, calls, phrases, tick, settle };
  }

  test("recognizes several phrases at once and gives their real time", async () => {
    const { ahead, calls, phrases, tick, settle } = setup(
      30,
      [2, 5],
      [8, 11],
      [15, 18],
    );
    await tick();
    expect(calls).toHaveLength(3);
    expect(ahead.isReady(3)).toBe(false);
    calls[2].answer("The third one.");
    calls[0].answer("The first one.");
    calls[1].answer("The second one.");
    await settle();
    const found = phrases.toSorted((a, b) => a.startMs - b.startMs);
    expect(found.map(({ text }) => text)).toEqual([
      "The first one.",
      "The second one.",
      "The third one.",
    ]);
    [2, 8, 15].forEach((startSec, i) => {
      expect(found[i].startMs / 1000).toBeCloseTo(startSec, 0);
      expect(found[i].durationMs / 1000).toBeCloseTo(3, 0);
    });
    expect(ahead.isReady(3)).toBe(true);
    expect(ahead.isReady(25)).toBe(true);
    await tick();
    expect(calls).toHaveLength(3);
  });

  test("joins a sentence that was cut in two", async () => {
    const { calls, phrases, tick, settle } = setup(14, [0, 4]);
    await tick();
    expect(calls).toHaveLength(2);
    calls[0].answer("we were able to figure out");
    await settle();
    calls[1].answer("figure out how it works.");
    await settle();
    expect(phrases.map(({ text }) => text).join(" ")).toBe(
      "we were able to figure out how it works.",
    );
  });

  test("does not wait for the end of a sentence that already sounds", async () => {
    const { calls, phrases, state, tick, settle } = setup(14, [0, 4]);
    state.nowSec = 0.2;
    await tick();
    calls[0].answer("we were able to figure");
    await settle();
    expect(phrases).toHaveLength(1);
  });

  test("drops work that is not needed after a jump in time", async () => {
    const { ahead, calls, state, tick } = setup(
      200,
      [2, 5],
      [8, 11],
      [150, 153],
    );
    await tick();
    expect(calls).toHaveLength(2);
    state.nowSec = 148;
    ahead.skipTo(148);
    expect(calls.map(({ signal }) => signal.aborted)).toEqual([true, true]);
    await tick();
    expect(calls).toHaveLength(3);
    expect(ahead.covers(151)).toBe(true);
    expect(ahead.covers(9)).toBe(false);
  });

  test("tries again and gives up when the browser cannot recognize", async () => {
    const { ahead, calls, tick, settle } = setup(30, [2, 5]);
    await tick();
    calls[0].fail(new RecognitionError("network-changed"));
    await settle();
    expect(calls).toHaveLength(2);
    expect(ahead.isUsable).toBe(true);
    calls[1].fail(new RecognitionError("not-allowed"));
    await settle();
    expect(ahead.isUsable).toBe(false);
  });
});

describe("LiveSpeechSubtitles with loaded sound", () => {
  class FakeVideo extends EventTarget {
    paused = false;
    ended = false;
    currentTime = 0;
    duration = 60;
    isAd = false;
    closest = () => (this.isAd ? {} : null);
    captureStream = () => ({
      getAudioTracks: () => [{ readyState: "live" }],
    });
  }
  const recognitions: unknown[] = [];

  function setup(...spoken: [number, number][]) {
    const video = new FakeVideo();
    const samples = voice(60, ...spoken);
    const sound = new LoadedSound(
      () => [segment(0, 60)],
      async () => samples,
    );
    const live = new LiveSpeechSubtitles({
      video: video as unknown as HTMLVideoElement,
      Recognition: class {
        constructor() {
          recognitions.push(this);
        }
        start() {}
        stop() {}
        abort() {}
      } as never,
      sourceLang: "ru",
      targetLang: "uk",
      detectGender: () => null,
      loadedSound: sound,
    });
    return { video, live, lines: live.subtitles.subtitles };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    speech.texts = [];
    speech.heard = [];
    recognitions.length = 0;
    vi.stubGlobal(
      "AudioContext",
      class {
        state = "running";
        async resume() {}
        async close() {}
      },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("has translated lines before they sound", async () => {
    speech.texts = ["Первая фраза.", "Вторая фраза."];
    const { video, live, lines } = setup([3, 6], [10, 13]);
    const onInsert = vi.fn();
    live.onInsert = onInsert;
    live.retain("voice");
    const ready = live.waitUntilReady();
    await vi.advanceTimersByTimeAsync(1000);
    await ready;
    expect(video.currentTime).toBe(0);
    expect(lines.map(({ text }) => text)).toEqual([
      "УКР(Первая фраза.)",
      "УКР(Вторая фраза.)",
    ]);
    expect(lines[0].startMs / 1000).toBeCloseTo(3, 0);
    expect(lines[1].startMs / 1000).toBeCloseTo(10, 0);
    expect(onInsert).toHaveBeenCalledTimes(2);
    expect(recognitions).toHaveLength(0);
    live.release("voice");
  });

  test("keeps the translation after a jump in time", async () => {
    speech.texts = ["Первая фраза.", "Вторая фраза."];
    const { video, live, lines } = setup([3, 6], [10, 13]);
    live.retain("voice");
    await vi.advanceTimersByTimeAsync(1000);
    const before = structuredClone(lines);
    video.currentTime = 9;
    video.dispatchEvent(new Event("seeking"));
    expect(lines).toEqual(before);
    live.release("voice");
  });

  test("recognizes nothing while an ad is shown", async () => {
    const { video, live } = setup([3, 6]);
    video.isAd = true;
    live.retain("voice");
    await vi.advanceTimersByTimeAsync(10_000);
    video.dispatchEvent(new Event("timeupdate"));
    expect(speech.heard).toHaveLength(0);
    expect(recognitions).toHaveLength(0);
    video.isAd = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(speech.heard).toHaveLength(1);
    live.release("voice");
  });
});
