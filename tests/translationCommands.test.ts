import { describe, expect, test } from "vitest";
import { handleTranslationButtonCommand } from "../src/ui/translationCommands";

function createVideoHandler() {
  const calls = {
    ensureDetectedLanguage: 0,
    translateFunc: 0,
  };

  return {
    calls,
    data: { useLivelyVoice: true },
    site: {
      host: "youtube",
      additionalData: undefined,
    },
    actionsAbortController: new AbortController(),
    hasActiveSource: () => false,
    videoData: {
      videoId: "video",
      isStream: false,
      detectedLanguage: "en",
      responseLanguage: "uk",
    },
    getVideoData: async () => {
      throw new Error("getVideoData should not run");
    },
    stopTranslation: async () => undefined,
    stopTranslate: async () => undefined,
    translateFunc: async () => {
      calls.translateFunc += 1;
    },
    videoManager: {
      ensureDetectedLanguageForTranslation: async () => {
        calls.ensureDetectedLanguage += 1;
      },
    },
  };
}

describe("translation button command", () => {
  test("starts the translation without signing in anywhere", async () => {
    const videoHandler = createVideoHandler();
    const buttonStates: Array<[string, string]> = [];

    await handleTranslationButtonCommand({
      videoHandler: videoHandler as any,
      currentStatus: "none",
      currentLoading: false,
      transformBtn: (status, text) => {
        buttonStates.push([status, text]);
      },
    });

    expect(videoHandler.data.useLivelyVoice).toBe(true);
    expect(localStorage.getItem("useLivelyVoice")).toBeNull();
    expect(buttonStates).toEqual([]);
    expect(videoHandler.calls.ensureDetectedLanguage).toBe(1);
    expect(videoHandler.calls.translateFunc).toBe(1);
  });

  test("an idle error click clears the error and stops without retrying", async () => {
    const videoHandler = createVideoHandler();
    const buttonStates: Array<[string, string]> = [];
    let stops = 0;
    videoHandler.stopTranslation = async () => {
      stops += 1;
    };

    await handleTranslationButtonCommand({
      videoHandler: videoHandler as any,
      currentStatus: "error",
      currentLoading: false,
      transformBtn: (status, text) => {
        buttonStates.push([status, text]);
      },
    });

    expect(buttonStates.map(([status]) => status)).toEqual(["none"]);
    expect(videoHandler.actionsAbortController.signal.aborted).toBe(true);
    expect(stops).toBe(1);
    expect(videoHandler.calls.ensureDetectedLanguage).toBe(0);
    expect(videoHandler.calls.translateFunc).toBe(0);
  });

  test("an active/loading click still aborts and stops", async () => {
    const videoHandler = createVideoHandler();
    let stops = 0;
    videoHandler.stopTranslation = async () => {
      stops += 1;
    };

    await handleTranslationButtonCommand({
      videoHandler: videoHandler as any,
      currentStatus: "error",
      currentLoading: true,
      transformBtn: () => undefined,
    });

    expect(videoHandler.actionsAbortController.signal.aborted).toBe(true);
    expect(stops).toBe(1);
    expect(videoHandler.calls.translateFunc).toBe(0);
  });
});
