import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubtitleDescriptor, SubtitleLine } from "../src/types/subtitles";
import type { VideoHandler } from "../src/VideoHandler";

type SpokenCue = { text: string; atMs: number };

const network = vi.hoisted(() => ({
  online: true,
  captions: [] as unknown[],
  requests: 0,
}));
const spoken = vi.hoisted(() => [] as { text: string; atMs: number }[]);
const synthesized = vi.hoisted(() => [] as string[]);
const clock = vi.hoisted(() => ({ videoMs: 0 }));

const toUkrainian = (text: string) => `УКР(${text})`;

vi.mock("#utils/gm.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/gm")>()),
  GM_fetch: vi.fn(async (input: string, init: { body?: string } = {}) => {
    const url = String(input);
    if (url.includes("captions.test")) {
      return Response.json(network.captions);
    }
    network.requests += 1;
    if (!network.online) return new Response("Too Many Requests", { status: 429 });
    if (url.includes("translatetext")) {
      const texts = JSON.parse(init.body ?? "[]") as string[];
      return Response.json(
        texts.map((text) => ({ translations: [{ text: toUkrainian(text) }] })),
      );
    }
    if (url.includes("/translate_a/single")) {
      const q = new URL(url).searchParams.get("q") ?? "";
      return Response.json([
        [[q.split("\n ||| \n").map(toUkrainian).join("\n ||| \n")]],
      ]);
    }
    return new Response("Not Found", { status: 404 });
  }),
}));

vi.mock("../src/modules/freePipeline/freeTts", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/modules/freePipeline/freeTts")
  >()),
  hasNativeWebSpeechVoiceForLang: async () => true,
  unlockFreeTtsAudioContext: () => undefined,
  synthesizeCueAudioWithBidirectionalFallback: async (text: string) => {
    synthesized.push(text);
    return { audioBytes: new Uint8Array(8), engine: "edge" };
  },
  speakCueWithBidirectionalFallback: async (options: {
    text: string;
    signal?: AbortSignal;
    onStart?: (plan: unknown) => void;
    onEnd?: () => void;
  }) => {
    spoken.push({ text: options.text, atMs: clock.videoMs });
    options.onStart?.({ fallbackStage: 1, recommendedVideoRate: 1 });
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        options.onEnd?.();
        resolve(ok);
      };
      options.signal?.addEventListener("abort", () => finish(false));
      setTimeout(() => finish(true), 1000);
    });
  },
}));

const { getFreeLipSyncController, buildFreeTtsUrl } = await import(
  "../src/modules/freePipeline/freeLipSyncPlayer"
);
const { resolveFreeTranslatedSubtitlesForVideo } = await import(
  "../src/modules/freePipeline/freeStt"
);

class FakeVideo extends EventTarget {
  paused = false;
  ended = false;
  playbackRate = 1;
  currentTime = 0;
  closest = () => null;
}

const line = (
  text: string,
  startMs: number,
  durationMs: number,
): SubtitleLine => ({ text, startMs, durationMs, speakerId: "0", tokens: [] });

const lecture = (cueCount: number) =>
  Array.from({ length: cueCount }, (_, i) =>
    line(`This is lecture sentence number ${i}.`, i * 4000, 3500),
  );

let videoCounter = 0;

function createHandler(captions: SubtitleLine[]) {
  network.captions = { format: "json", subtitles: captions } as never;
  videoCounter += 1;
  const video = new FakeVideo();
  const descriptor: SubtitleDescriptor = {
    source: "vot",
    format: "json",
    language: "en",
    url: `https://captions.test/${videoCounter}`,
  };
  const videoId = `video-${videoCounter}`;
  const handler = {
    video,
    site: { host: "custom" },
    videoData: { videoId, subtitles: [descriptor] },
    subtitles: [],
    data: {},
    activeSubtitles: null,
    getAudioContext: () => undefined,
  } as unknown as VideoHandler;
  const url = buildFreeTtsUrl({
    videoId,
    requestLang: "en",
    responseLang: "uk",
    useLivelyVoice: true,
  });
  return { handler, video, url };
}

async function play(video: FakeVideo, fromMs: number, toMs: number) {
  for (let ms = fromMs; ms < toMs; ms += 250) {
    clock.videoMs = ms;
    video.currentTime = ms / 1000;
    video.dispatchEvent(new Event("timeupdate"));
    await vi.advanceTimersByTimeAsync(250);
  }
}

async function seek(video: FakeVideo, ms: number) {
  clock.videoMs = ms;
  video.currentTime = ms / 1000;
  video.dispatchEvent(new Event("seeked"));
  await vi.advanceTimersByTimeAsync(0);
}

const untranslated = (cues: SpokenCue[]) =>
  cues.filter((cue) => !cue.text.startsWith("УКР("));

beforeEach(() => {
  vi.useFakeTimers();
  network.online = true;
  network.requests = 0;
  spoken.length = 0;
  synthesized.length = 0;
  clock.videoMs = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("free voice-over of long videos", () => {
  it("keeps speaking the target language past the instant boot window", async () => {
    const { handler, video, url } = createHandler(lecture(600));
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    await play(video, 0, 600 * 4000);
    controller.stop();

    expect(spoken.length).toBeGreaterThan(590);
    expect(untranslated(spoken)).toEqual([]);
  });

  it("translates the subtitles shown on screen past the boot window", async () => {
    const { handler, video, url } = createHandler(lecture(300));
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    await play(video, 0, 200 * 4000);
    controller.stop();

    const shown = handler.activeSubtitles?.subtitles[150];
    expect(shown?.text).toMatch(/^УКР\(/u);
    expect(shown?.tokens.map((token) => token.text).join("")).toBe(shown?.text);
  });

  it("stays silent instead of reading the original when translation fails, then recovers", async () => {
    const { handler, video, url } = createHandler(lecture(600));
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    network.online = false;
    await seek(video, 1_600_000);
    await play(video, 1_600_000, 1_660_000);
    expect(untranslated(spoken)).toEqual([]);
    expect(network.requests).toBeLessThan(40);

    network.online = true;
    spoken.length = 0;
    await play(video, 1_660_000, 1_760_000);
    controller.stop();
    expect(spoken.length).toBeGreaterThan(10);
    expect(untranslated(spoken)).toEqual([]);
  });

  it("does not reuse original-language subtitles picked in the menu as voice-over text", async () => {
    const { handler, video, url } = createHandler(lecture(200));
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url, {
      format: "json",
      subtitles: lecture(200),
    });
    await play(video, 0, 40_000);
    controller.stop();

    expect(spoken.length).toBeGreaterThan(5);
    expect(untranslated(spoken)).toEqual([]);
  });

  it("continues translating after the voice-over is switched off and on again", async () => {
    const { handler, video, url } = createHandler(lecture(600));
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    await play(video, 0, 8000);
    controller.stop();
    spoken.length = 0;
    await controller.activate(url, handler.activeSubtitles);
    await seek(video, 2_000_000);
    await play(video, 2_000_000, 2_040_000);
    controller.stop();

    expect(spoken.length).toBeGreaterThan(5);
    expect(untranslated(spoken)).toEqual([]);
  });

  it("waits out a translation outage while exporting the audio track", async () => {
    const { handler, url } = createHandler(lecture(300));
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    network.online = false;
    setTimeout(() => {
      network.online = true;
    }, 5000);
    const exported = controller.exportSynthesizedTrackBlob();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await exported).not.toBeNull();
    controller.stop();

    expect(synthesized).toHaveLength(300);
    expect(synthesized.filter((text) => !text.startsWith("УКР("))).toEqual([]);
  });

  it("splits unpunctuated auto-captions into speakable cues", async () => {
    const words = Array.from({ length: 3000 }, (_, i) => `word${i}`).join(" ");
    const { handler } = createHandler([line(words, 0, 1_200_000)]);
    const subs = await resolveFreeTranslatedSubtitlesForVideo(
      handler,
      "en",
      "uk",
    );
    const lengths = subs?.subtitles.map((cue) => cue.text.length) ?? [];
    expect(lengths.length).toBeGreaterThan(50);
    expect(Math.max(...lengths)).toBeLessThan(220);
  });
});

describe("subtitle track selection", () => {
  it("translates the real track, not the free-subtitles placeholder", async () => {
    const { handler } = createHandler(lecture(5));
    handler.videoData?.subtitles?.unshift({
      source: "vot",
      format: "json",
      language: "uk",
      url: "vot-free-subs://video/auto/uk",
    });
    const subtitles = await resolveFreeTranslatedSubtitlesForVideo(
      handler,
      "en",
      "uk",
    );

    expect(subtitles?.subtitles[0].text).toMatch(/^УКР\(/u);
  });
});

describe("music cues", () => {
  it("announces one long music cue once and then waits for speech", async () => {
    const { handler, video, url } = createHandler([
      line("[MUSIC PLAYING]", 0, 45_000),
      line("Hello and welcome to the course.", 45_000, 4000),
    ]);
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    await play(video, 0, 50_000);
    controller.stop();

    expect(spoken).toHaveLength(2);
    expect(spoken[0].text).toContain("MUSIC PLAYING");
    expect(spoken[1].text).toContain("Hello and welcome");
    expect(Math.abs(spoken[1].atMs - 45_000)).toBeLessThanOrEqual(250);
  });

  it("collapses a run of repeated music cues", async () => {
    const { handler, video, url } = createHandler([
      ...Array.from({ length: 30 }, (_, i) => line("[Music]", i * 5000, 4800)),
      line("Now the lecture begins.", 150_000, 4000),
      line("[Music]", 156_000, 4000),
      line("Second sentence here.", 162_000, 4000),
    ]);
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    await play(video, 0, 168_000);
    controller.stop();

    expect(spoken.map((cue) => cue.text)).toEqual([
      "УКР([Music])",
      "УКР(Now the lecture begins.)",
      "УКР(Second sentence here.)",
    ]);
  });

  it("does not read a music tag embedded in speech", async () => {
    const { handler, video, url } = createHandler([
      line("[MUSIC] Welcome to the show, everyone.", 0, 3500),
    ]);
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    await play(video, 0, 3500);
    controller.stop();

    expect(spoken.map((cue) => cue.text)).toEqual([
      "УКР(Welcome to the show, everyone.)",
    ]);
  });

  it("speaks a short phrase only once and replays it after a seek", async () => {
    const { handler, video, url } = createHandler([
      line("Pause for a while.", 0, 10_000),
    ]);
    const controller = getFreeLipSyncController(handler);
    await controller.activate(url);
    await play(video, 0, 9000);
    expect(spoken).toHaveLength(1);
    await seek(video, 1000);
    await play(video, 1000, 3000);
    controller.stop();
    expect(spoken).toHaveLength(2);
  });
});
