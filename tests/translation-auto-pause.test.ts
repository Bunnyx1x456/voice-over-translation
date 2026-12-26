import { describe, expect, test } from "vitest";

import {
  cancelDeferredTranslationResume,
  pauseVideoForTranslation,
  resumeVideoAfterTranslation,
} from "../src/videoHandler/modules/translationPlayback";
import { requestTranslationAudio } from "../src/videoHandler/modules/translationShared";

type FakeListenerOptions = { once?: boolean; signal?: AbortSignal };

function createFakeEventTarget() {
  const listeners = new Map<string, Map<() => void, boolean>>();
  const forType = (type: string) => {
    let map = listeners.get(type);
    if (!map) {
      map = new Map();
      listeners.set(type, map);
    }
    return map;
  };
  return {
    addEventListener(
      type: string,
      listener: () => void,
      options?: FakeListenerOptions,
    ) {
      if (options?.signal?.aborted) return;
      forType(type).set(listener, Boolean(options?.once));
      options?.signal?.addEventListener("abort", () =>
        forType(type).delete(listener),
      );
    },
    removeEventListener(type: string, listener: () => void) {
      forType(type).delete(listener);
    },
    emit(type: string) {
      for (const [listener, once] of [...forType(type)]) {
        if (once) forType(type).delete(listener);
        listener();
      }
    },
    listenerCount(type: string) {
      return forType(type).size;
    },
  };
}

function createFakeVideo() {
  const target = createFakeEventTarget();
  const video = {
    ...target,
    paused: false,
    ended: false,
    pauseCalls: 0,
    playCalls: 0,
    pause() {
      video.pauseCalls += 1;
      video.paused = true;
    },
    play() {
      video.playCalls += 1;
      video.paused = false;
      return Promise.resolve();
    },
  };
  return video;
}

function createPlaybackHandler() {
  return {
    data: { autoPauseOnTranslate: true },
    video: createFakeVideo(),
    pausedByTranslation: false,
    cancelDeferredTranslationResume: null as (() => void) | null,
    hasActiveSource: () => true,
  };
}

function installFakeDocument(visibilityState: "visible" | "hidden") {
  const target = createFakeEventTarget();
  const fakeDocument = Object.assign(target, {
    visibilityState,
    pictureInPictureElement: undefined as unknown,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: fakeDocument,
  });
  return {
    document: fakeDocument,
    setVisibility(next: "visible" | "hidden") {
      fakeDocument.visibilityState = next;
      fakeDocument.emit("visibilitychange");
    },
    restore() {
      Reflect.deleteProperty(globalThis, "document");
    },
  };
}

const videoData = { videoId: "video", duration: 10 };

describe("translation auto-pause", () => {
  test("waiting pauses once, then resume plays after readiness", () => {
    const playback = createPlaybackHandler();

    pauseVideoForTranslation(playback as never);
    pauseVideoForTranslation(playback as never);
    expect(playback.video.pauseCalls).toBe(1);
    expect(playback.pausedByTranslation).toBe(true);

    // Translation became ready -> playback resumes exactly once.
    resumeVideoAfterTranslation(playback as never);
    resumeVideoAfterTranslation(playback as never);
    expect(playback.video.playCalls).toBe(1);
    expect(playback.pausedByTranslation).toBe(false);
  });

  test("requestTranslationAudio pauses while preparing and respects manual play", async () => {
    const controller = new AbortController();
    const playback = createPlaybackHandler();
    let cleanupPauseListener: (() => void) | undefined;
    let callbackCalls = 0;

    const requester = {
      async translateVideo() {
        expect(playback.video.pauseCalls).toBe(1);
        expect(playback.pausedByTranslation).toBe(true);

        // User presses Play manually while still waiting.
        playback.video.emit("play");
        expect(playback.pausedByTranslation).toBe(false);

        return { url: "vot-free://video/en/uk/live", usedLivelyVoice: false };
      },
    };

    const result = await requestTranslationAudio(requester as never, {
      videoData: videoData as never,
      requestLang: "en" as never,
      responseLang: "uk" as never,
      signal: controller.signal,
      onTranslationWaiting: () => {
        callbackCalls += 1;
        cleanupPauseListener = pauseVideoForTranslation(playback as never);
      },
    });

    expect(result).not.toBeNull();
    expect(callbackCalls).toBe(1);
    expect(playback.video.pauseCalls).toBe(1);

    // translateFunc finally: cleanup is harmless after the once-listener
    // fired, and resume must not force playback over the manual play.
    cleanupPauseListener?.();
    resumeVideoAfterTranslation(playback as never);
    expect(playback.video.playCalls).toBe(0);
    expect(playback.pausedByTranslation).toBe(false);
  });

  test("cleanup removes a dangling play listener before resume", () => {
    const playback = createPlaybackHandler();

    const cleanup = pauseVideoForTranslation(playback as never);
    expect(typeof cleanup).toBe("function");

    // Remove the listener before it fires; a later manual play event must not
    // reset the paused-by-translation flag.
    cleanup?.();
    playback.video.emit("play");
    expect(playback.pausedByTranslation).toBe(true);

    // Calling cleanup again after the listener is gone is harmless.
    cleanup?.();
    expect(playback.pausedByTranslation).toBe(true);
  });
});

describe("translation auto-pause in a hidden page", () => {
  function pausedPlayback() {
    const playback = createPlaybackHandler();
    pauseVideoForTranslation(playback as never)?.();
    expect(playback.video.paused).toBe(true);
    return playback;
  }

  test("keeps the video paused until the page becomes visible", () => {
    const page = installFakeDocument("hidden");
    try {
      const playback = pausedPlayback();

      resumeVideoAfterTranslation(playback as never);
      expect(playback.video.playCalls).toBe(0);
      expect(playback.pausedByTranslation).toBe(true);

      page.setVisibility("hidden");
      expect(playback.video.playCalls).toBe(0);

      page.setVisibility("visible");
      expect(playback.video.playCalls).toBe(1);
      expect(playback.pausedByTranslation).toBe(false);
      expect(playback.cancelDeferredTranslationResume).toBeNull();
      expect(page.document.listenerCount("visibilitychange")).toBe(0);
      expect(playback.video.listenerCount("play")).toBe(0);

      page.setVisibility("hidden");
      page.setVisibility("visible");
      expect(playback.video.playCalls).toBe(1);
    } finally {
      page.restore();
    }
  });

  test("resumes immediately when the page is visible", () => {
    const page = installFakeDocument("visible");
    try {
      const playback = pausedPlayback();

      resumeVideoAfterTranslation(playback as never);
      expect(playback.video.playCalls).toBe(1);
      expect(page.document.listenerCount("visibilitychange")).toBe(0);
    } finally {
      page.restore();
    }
  });

  test("manual play cancels the deferred resume", () => {
    const page = installFakeDocument("hidden");
    try {
      const playback = pausedPlayback();
      resumeVideoAfterTranslation(playback as never);

      playback.video.emit("play");
      expect(playback.pausedByTranslation).toBe(false);
      expect(page.document.listenerCount("visibilitychange")).toBe(0);

      page.setVisibility("visible");
      expect(playback.video.playCalls).toBe(0);
    } finally {
      page.restore();
    }
  });

  test("cancelDeferredTranslationResume keeps the video paused", () => {
    const page = installFakeDocument("hidden");
    try {
      const playback = pausedPlayback();
      resumeVideoAfterTranslation(playback as never);

      cancelDeferredTranslationResume(playback as never);
      expect(playback.pausedByTranslation).toBe(false);
      expect(playback.cancelDeferredTranslationResume).toBeNull();
      expect(page.document.listenerCount("visibilitychange")).toBe(0);
      expect(playback.video.listenerCount("play")).toBe(0);

      page.setVisibility("visible");
      expect(playback.video.playCalls).toBe(0);
    } finally {
      page.restore();
    }
  });

  test("resumes immediately when the video is in Picture-in-Picture", () => {
    const page = installFakeDocument("hidden");
    try {
      const playback = pausedPlayback();
      page.document.pictureInPictureElement = playback.video;

      resumeVideoAfterTranslation(playback as never);
      expect(playback.video.playCalls).toBe(1);
      expect(playback.pausedByTranslation).toBe(false);
      expect(playback.cancelDeferredTranslationResume).toBeNull();
      expect(page.document.listenerCount("visibilitychange")).toBe(0);
    } finally {
      page.restore();
    }
  });

  test("still defers when another element is in Picture-in-Picture", () => {
    const page = installFakeDocument("hidden");
    try {
      const playback = pausedPlayback();
      page.document.pictureInPictureElement = createFakeVideo();

      resumeVideoAfterTranslation(playback as never);
      expect(playback.video.playCalls).toBe(0);
      expect(playback.pausedByTranslation).toBe(true);
      expect(page.document.listenerCount("visibilitychange")).toBe(1);
    } finally {
      page.restore();
    }
  });

  test("still defers when nothing is in Picture-in-Picture", () => {
    const page = installFakeDocument("hidden");
    try {
      const playback = pausedPlayback();
      page.document.pictureInPictureElement = null;

      resumeVideoAfterTranslation(playback as never);
      expect(playback.video.playCalls).toBe(0);
      expect(page.document.listenerCount("visibilitychange")).toBe(1);
    } finally {
      page.restore();
    }
  });

  test("does not defer when there is no active source", () => {
    const page = installFakeDocument("hidden");
    try {
      const playback = pausedPlayback();
      playback.hasActiveSource = () => false;

      resumeVideoAfterTranslation(playback as never);
      expect(playback.pausedByTranslation).toBe(false);
      expect(playback.video.playCalls).toBe(0);
      expect(page.document.listenerCount("visibilitychange")).toBe(0);
    } finally {
      page.restore();
    }
  });
});
