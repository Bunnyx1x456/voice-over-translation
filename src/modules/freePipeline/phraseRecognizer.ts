import { SPEECH_SAMPLE_RATE } from "./loadedSound";
import {
  FATAL_RECOGNITION_ERRORS,
  type SpeechRecognitionConstructor,
  type SpeechRecognitionLike,
  type SpeechResultEvent,
} from "./speechRecognition";

const START_TIMEOUT_MS = 4000;
const RESULT_TIMEOUT_MS = 3000;
/** Results come later than the sound: they are over after such a silence. */
const SETTLE_MS = 700;
/** A final result this long after the sound has all its words. */
const FINAL_SETTLE_MS = 250;
const SETTLE_TIMEOUT_MS = 4000;
const SETTLE_CHECK_MS = 100;
/** A text that lost more than this has been started from the beginning. */
const RESTART_SHARE = 0.6;
const MIN_LOST_WORDS = 3;

export class RecognitionError extends Error {
  readonly isFatal: boolean;
  constructor(readonly reason: string) {
    super(reason);
    this.isFatal = FATAL_RECOGNITION_ERRORS.has(reason);
  }
}

const toWords = (text: string) => text.split(/\s+/u).filter(Boolean);

/**
 * Collects the text of one session. In the middle of a long phrase Chrome may
 * drop the results it has already sent and go on with the next words only.
 */
export class HeardText {
  private readonly finished: string[] = [];
  private current = "";
  /** The recognizer is not going to change the text any more. */
  isFinal = false;

  update(results: SpeechResultEvent["results"]): void {
    const text = Array.from(results, (result) =>
      (result[0]?.transcript ?? "").trim(),
    )
      .filter(Boolean)
      .join(" ");
    const known = toWords(this.current);
    const isRestarted =
      known.length >= MIN_LOST_WORDS &&
      text.length < this.current.length * RESTART_SHARE &&
      toWords(text)[0]?.toLowerCase() !== known[0].toLowerCase();
    if (isRestarted) this.finished.push(this.current);
    this.current = text;
    this.isFinal = Array.from(results).every((result) => result.isFinal);
  }

  get text(): string {
    return [...this.finished, this.current].filter(Boolean).join(" ");
  }
}

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Plays a phrase to a recognition session of its own, without any sound. */
export async function recognizePhrase(
  options: {
    context: AudioContext;
    Recognition: SpeechRecognitionConstructor;
    lang: string;
    signal: AbortSignal;
  },
  samples: Float32Array,
): Promise<string> {
  const { context, Recognition, lang, signal } = options;
  const output = new MediaStreamAudioDestinationNode(context, {
    channelCount: 1,
    channelCountMode: "explicit",
  });
  const buffer = context.createBuffer(1, samples.length, SPEECH_SAMPLE_RATE);
  buffer.getChannelData(0).set(samples);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(output);

  const session: SpeechRecognitionLike = new Recognition();
  session.lang = lang;
  session.continuous = true;
  session.interimResults = true;
  const heard = new HeardText();
  let error = "";
  let isEnded = false;
  let lastResultMs = 0;
  const started = new Promise<void>((resolve) => {
    session.onstart = () => resolve();
  });
  const ended = new Promise<void>((resolve) => {
    session.onend = () => {
      isEnded = true;
      resolve();
    };
  });
  session.onresult = ({ results }) => {
    heard.update(results);
    lastResultMs = performance.now();
  };
  session.onerror = (event) => {
    error = event.error;
  };
  const onAbort = () => session.abort();
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    session.start(output.stream.getAudioTracks()[0]);
    await Promise.race([started, ended, waitFor(START_TIMEOUT_MS)]);
    if (!signal.aborted && !isEnded) {
      const played = new Promise<void>((resolve) => {
        source.onended = () => resolve();
      });
      source.start();
      await Promise.race([played, ended]);
      const playedMs = performance.now();
      while (
        !isEnded &&
        !(heard.isFinal && lastResultMs > playedMs + FINAL_SETTLE_MS) &&
        performance.now() - Math.max(playedMs, lastResultMs) < SETTLE_MS &&
        performance.now() - playedMs < SETTLE_TIMEOUT_MS
      ) {
        await waitFor(SETTLE_CHECK_MS);
      }
      session.stop();
      await Promise.race([ended, waitFor(RESULT_TIMEOUT_MS)]);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    session.onresult = null;
    session.onerror = null;
    session.abort();
    source.disconnect();
  }
  if (!heard.text && error && error !== "no-speech" && error !== "aborted") {
    throw new RecognitionError(error);
  }
  return heard.text;
}
