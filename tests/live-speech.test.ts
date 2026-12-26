import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const network = vi.hoisted(() => ({ delays: new Map<string, number>() }));

vi.mock("#modules/translateText/service.ts", () => ({
  translateLines: async ([text]: string[]) => {
    await new Promise((resolve) =>
      setTimeout(resolve, network.delays.get(text) ?? 100),
    );
    return [text.includes("untranslatable") ? undefined : `УКР(${text})`];
  },
}));

const { captureVideoStream } = await import("../src/utils/videoAudio");
const { CoveredRanges, LiveSpeechSubtitles } = await import(
  "../src/modules/freePipeline/liveSpeech"
);
const { getSpeechRecognition, toRecognitionLang } = await import(
  "../src/modules/freePipeline/speechRecognition"
);

class FakeRecognition {
  static sessions: FakeRecognition[] = [];
  static get last(): FakeRecognition {
    return FakeRecognition.sessions.at(-1) as FakeRecognition;
  }
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: never) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  state = "new";
  constructor() {
    FakeRecognition.sessions.push(this);
  }
  track: unknown;
  start(track: unknown) {
    this.track = track;
    this.state = "listening";
  }
  stop() {
    this.state = "stopped";
    setTimeout(() => this.onend?.(), 50);
  }
  abort() {
    this.state = "aborted";
  }
  say(...results: { text: string; isFinal?: boolean }[]) {
    this.onresult?.({
      results: results.map(({ text, isFinal = false }) => ({
        0: { transcript: text },
        isFinal,
      })),
    } as never);
  }
}

const EDGE_USER_AGENT =
  "Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0";

class FakeAudioContext {
  static open = 0;
  static last: FakeAudioContext;
  static allowed = true;
  state = FakeAudioContext.allowed ? "running" : "suspended";
  constructor() {
    FakeAudioContext.open += 1;
    FakeAudioContext.last = this;
  }
  createMediaStreamSource() {
    return { connect: () => undefined };
  }
  async resume() {}
  async close() {
    FakeAudioContext.open -= 1;
  }
}

class FakeVideo extends EventTarget {
  paused = false;
  ended = false;
  currentTime = 0;
  tracks = [{ readyState: "live" }];
  closest = () => null;
  captureStream() {
    return { getAudioTracks: () => this.tracks };
  }
  async play(toMs: number) {
    while (this.currentTime * 1000 < toMs) {
      this.currentTime += 0.25;
      this.dispatchEvent(new Event("timeupdate"));
      await vi.advanceTimersByTimeAsync(250);
    }
  }
  seek(ms: number) {
    this.currentTime = ms / 1000;
    this.dispatchEvent(new Event("seeking"));
  }
}

function setup() {
  const video = new FakeVideo();
  const live = new LiveSpeechSubtitles({
    video: video as unknown as HTMLVideoElement,
    Recognition: FakeRecognition as never,
    sourceLang: "en",
    targetLang: "uk",
    detectGender: () => null,
  });
  return { video, live, lines: live.subtitles.subtitles };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.sessions = [];
  FakeAudioContext.open = 0;
  FakeAudioContext.allowed = true;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("MediaStream", class {});
  vi.stubGlobal(
    "MediaStreamAudioDestinationNode",
    class {
      stream = { getAudioTracks: () => ["mono track"] };
    },
  );
  network.delays.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LiveSpeechSubtitles", () => {
  test("adds translated lines a moment after they were said", async () => {
    const { video, live, lines } = setup();
    const onUpdate = vi.fn();
    live.onUpdate = onUpdate;
    live.retain("voice");
    expect(FakeRecognition.last.lang).toBe("en-US");

    await video.play(3000);
    FakeRecognition.last.say({ text: "hello and welcome" });
    await video.play(5000);

    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("УКР(hello and welcome)");
    expect(lines[0].startMs).toBeGreaterThanOrEqual(3000);
    expect(lines[0].tokens.map((token) => token.text).join("")).toBe(
      lines[0].text,
    );
    expect(onUpdate).toHaveBeenCalled();
  });

  test("keeps the order of speech and never shows the original language", async () => {
    const { video, live, lines } = setup();
    network.delays.set("first phrase", 2000);
    live.retain("voice");
    await video.play(1000);
    const session = FakeRecognition.last;
    session.say({ text: "first phrase", isFinal: true });
    await video.play(1500);
    session.say(
      { text: "first phrase", isFinal: true },
      { text: "untranslatable", isFinal: true },
    );
    await video.play(2000);
    session.say(
      { text: "first phrase", isFinal: true },
      { text: "untranslatable", isFinal: true },
      { text: "third phrase", isFinal: true },
    );
    await video.play(6000);

    expect(lines.map((line) => line.text)).toEqual([
      "УКР(first phrase)",
      "УКР(third phrase)",
    ]);
    expect(lines[1].startMs).toBeGreaterThanOrEqual(
      lines[0].startMs + lines[0].durationMs,
    );
  });

  test("recognizes every part of the video once", async () => {
    const { video, live, lines } = setup();
    live.retain("voice");
    await video.play(4000);
    FakeRecognition.last.say({ text: "said at four seconds" });
    await video.play(10_000);
    const delayedStartMs = lines[0].startMs;

    video.seek(0);
    expect(FakeRecognition.last.state).toBe("aborted");
    expect(lines[0].startMs).toBeLessThan(delayedStartMs);
    await video.play(8000);
    expect(FakeRecognition.sessions).toHaveLength(1);
    await video.play(12_000);
    expect(FakeRecognition.sessions).toHaveLength(2);
    expect(lines).toHaveLength(1);
  });

  test("keeps the last words said before seeking", async () => {
    const { video, live, lines } = setup();
    live.retain("voice");
    await video.play(3000);
    FakeRecognition.last.say({ text: "these last words" });
    video.seek(60_000);
    await video.play(62_000);

    expect(lines.map((line) => line.text)).toEqual(["УКР(these last words)"]);
    expect(lines[0].startMs).toBeLessThan(3000);
  });

  test("listens only while somebody needs it and the video plays", async () => {
    const { video, live } = setup();
    live.retain("voice");
    live.retain("captions");
    await video.play(1000);
    live.release("voice");
    expect(FakeRecognition.last.state).toBe("listening");

    video.paused = true;
    video.dispatchEvent(new Event("pause"));
    expect(FakeRecognition.last.state).toBe("stopped");
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeRecognition.sessions).toHaveLength(1);

    video.paused = false;
    await video.play(2000);
    expect(FakeRecognition.sessions).toHaveLength(2);
    live.release("captions");
    expect(FakeRecognition.last.state).toBe("aborted");
    await video.play(4000);
    expect(FakeRecognition.sessions).toHaveLength(2);
  });

  test("restarts after silence", async () => {
    const { video, live } = setup();
    const onFailure = vi.fn();
    live.onFailure = onFailure;
    live.retain("voice");
    for (let i = 1; i <= 6; i++) {
      await video.play(i * 2000);
      FakeRecognition.last.onerror?.({ error: "no-speech" });
      FakeRecognition.last.onend?.();
    }
    await video.play(14_000);
    expect(FakeRecognition.sessions).toHaveLength(7);
    expect(onFailure).not.toHaveBeenCalled();
  });

  test.each([
    ["not-allowed", 1],
    ["network", 3],
  ])("gives up after %s", async (error, sessions) => {
    const { video, live } = setup();
    const onFailure = vi.fn();
    live.onFailure = onFailure;
    live.retain("voice");
    for (let i = 1; i <= sessions; i++) {
      expect(onFailure).not.toHaveBeenCalled();
      await video.play(i * 3000);
      FakeRecognition.last.onerror?.({ error });
      FakeRecognition.last.onend?.();
    }
    expect(onFailure).toHaveBeenCalledTimes(1);
    await video.play(20_000);
    expect(FakeRecognition.sessions).toHaveLength(sessions);
  });

  test("gives up when the video has no sound", async () => {
    const { video, live } = setup();
    video.tracks = [];
    const onFailure = vi.fn();
    live.onFailure = onFailure;
    live.retain("voice");
    await video.play(15_000);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(FakeRecognition.sessions).toHaveLength(0);
  });

  test("shares one captured stream, because a new one silences the previous", async () => {
    const { video, live } = setup();
    const capture = vi.spyOn(video, "captureStream");
    const element = video as unknown as HTMLVideoElement;
    expect(live.canCapture()).toBe(true);
    live.retain("voice");
    const stream = captureVideoStream(element);
    expect(captureVideoStream(element)).toBe(stream);
    expect(capture).toHaveBeenCalledTimes(1);

    video.tracks[0].readyState = "ended";
    captureVideoStream(element);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  test("listens to the newest track when the page shows another video", () => {
    const { video, live } = setup();
    const next = { readyState: "live" };
    video.tracks.push(next);
    live.retain("voice");
    expect(FakeRecognition.last.track).toBe(next);
  });

  test("gives Chrome the original sound and Edge a converted one", () => {
    const chrome = setup();
    chrome.live.retain("voice");
    expect(FakeRecognition.last.track).toBe(chrome.video.tracks[0]);
    expect(FakeAudioContext.open).toBe(0);

    vi.stubGlobal("navigator", { userAgent: EDGE_USER_AGENT });
    const edge = setup();
    edge.live.retain("voice");
    expect(FakeRecognition.last.track).toBe("mono track");
    expect(FakeAudioContext.open).toBe(1);
    edge.live.release("voice");
    expect(FakeAudioContext.open).toBe(0);
  });

  test("waits in Edge until the page is allowed to play sound", async () => {
    vi.stubGlobal("navigator", { userAgent: EDGE_USER_AGENT });
    const { video, live } = setup();
    FakeAudioContext.allowed = false;
    live.retain("voice");
    await video.play(1000);
    expect(FakeRecognition.sessions).toHaveLength(0);
    FakeAudioContext.last.state = "running";
    await video.play(1500);
    expect(FakeRecognition.sessions).toHaveLength(1);
  });

  test("reports protected videos as impossible to capture", () => {
    const { video, live } = setup();
    video.captureStream = () => {
      throw new DOMException("Cross-origin", "SecurityError");
    };
    expect(live.canCapture()).toBe(false);
  });
});

describe("speech recognition support", () => {
  const scope = (userAgent: string) =>
    ({
      navigator: { userAgent },
      webkitSpeechRecognition: FakeRecognition,
    }) as unknown as typeof globalThis;

  test.each([
    ["Mozilla/5.0 (Windows NT 10.0) Chrome/159.0.0.0 Safari/537.36", true],
    ["Mozilla/5.0 (Windows NT 10.0) Chrome/159.0.0.0 Edg/159.0.0.0", true],
    ["Mozilla/5.0 (Windows NT 10.0) Chrome/134.0.0.0 Safari/537.36", false],
    ["Mozilla/5.0 (Linux; Android 16) Chrome/159.0.0.0 Mobile", false],
    ["Mozilla/5.0 (Macintosh) Version/19.0 Safari/605.1.15", false],
  ])("%s", (userAgent, supported) => {
    expect(getSpeechRecognition(scope(userAgent)) !== null).toBe(supported);
  });

  test("adds a country to the language", () => {
    expect(toRecognitionLang("en")).toBe("en-US");
    expect(toRecognitionLang("uk")).toBe("uk-UA");
    expect(toRecognitionLang("auto")).toBe("en-US");
  });
});

test("CoveredRanges joins neighbouring ranges", () => {
  const ranges = new CoveredRanges();
  ranges.add(0, 1000);
  ranges.add(5000, 6000);
  expect(ranges.includes(3000)).toBe(false);
  ranges.add(1000, 5000);
  expect(ranges.includes(3000)).toBe(true);
  expect(ranges.includes(6000)).toBe(false);
});
