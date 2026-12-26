import { toErrorMessage } from "#utils/errors.ts";
import logger from "#utils/logger.ts";
import { type LoadedSound, SPEECH_SAMPLE_RATE } from "./loadedSound";
import { RecognitionError } from "./phraseRecognizer";
import { CUT_WINDOW_SEC, cutSpeech } from "./speechCutter";
import {
  findJoint,
  hasSentences,
  joinWords,
  splitAll,
  splitSentences,
  type TimedWord,
  timeWords,
} from "./transcript";

export interface HeardPhrase {
  text: string;
  startMs: number;
  durationMs: number;
}

type PartState = "waiting" | "listening" | "heard" | "done";

/** A part of the video that is, or does not have to be, recognized. */
interface Part {
  startSec: number;
  endSec: number;
  state: PartState;
  attempts: number;
  /** Overlaps with the neighbours if there is no pause between them. */
  sound: { samples: Float32Array; startSec: number } | null;
  /** The previous or the next part continues the same speech. */
  isOpenStart: boolean;
  isOpenEnd: boolean;
  words: TimedWord[];
  /** The last words wait here for the end of their sentence. */
  tail: TimedWord[];
  /** What the next part has to compare its first words with. */
  lastWords: TimedWord[];
  abort: AbortController;
}

/** How far ahead of the playback speech is recognized. */
const HORIZON_SEC = 60;
/** Both Chrome and Edge manage at least six at once. */
const MAX_SESSIONS = 5;
/** Phrases that are needed soon are shorter to be ready earlier. */
const HURRY_SEC = 9;
const HURRY_PHRASE_SEC = 3.5;
/** Sound just before the playback position may hold the start of a word. */
const LOOK_BACK_SEC = 0.4;
/** Parts without a pause between them share this much sound. */
const OVERLAP_BEFORE_SEC = 1;
const OVERLAP_AFTER_SEC = 0.5;
/** An unfinished sentence does not wait longer than this before it sounds. */
const FLUSH_LEAD_SEC = 1.5;
/** Do not wait for more sound when the playback is this close to its end. */
const LAST_SOUND_SEC = 6;
const MAX_ATTEMPTS = 2;
const MAX_FAILURES = 4;

/**
 * Recognizes speech before it sounds in the video: takes the sound that the
 * page has loaded in advance, cuts it into phrases on pauses and recognizes
 * several of them at once. The times of the phrases are known exactly.
 */
export class AheadSpeech {
  private parts: Part[] = [];
  private failures = 0;
  private isPlanning = false;
  private isStopped = false;

  constructor(
    private readonly options: {
      sound: LoadedSound;
      lang: string;
      getTimeSec: () => number;
      getDurationSec: () => number;
      recognize: (sound: Float32Array, signal: AbortSignal) => Promise<string>;
      onPhrase: (phrase: HeardPhrase) => void;
    },
  ) {}

  /** `false` if the browser cannot recognize this sound in advance. */
  get isUsable(): boolean {
    return (
      !this.options.sound.isUnreadable &&
      !this.options.sound.isEmpty &&
      this.failures < MAX_FAILURES
    );
  }

  /** Whether the speech at the given moment is or will soon be recognized. */
  covers(timeSec: number): boolean {
    return this.findPart(timeSec) !== undefined;
  }

  isReady(timeSec: number): boolean {
    const part = this.findPart(timeSec);
    return part?.state === "done" && part.tail.length === 0;
  }

  /** Has to be called regularly: finds what to recognize next. */
  update(): void {
    this.sayUrgentWords();
    if (this.isPlanning || this.isStopped || !this.isUsable) return;
    this.isPlanning = true;
    void this.plan()
      .catch((err) => {
        logger.warn("[AheadSpeech] Cannot read sound:", toErrorMessage(err));
      })
      .finally(() => {
        this.isPlanning = false;
      });
  }

  /** After a jump in time nobody needs the phrases that were in work. */
  skipTo(timeSec: number): void {
    this.parts = this.parts.filter((part) => {
      const isNeeded =
        part.state === "done" ||
        part.state === "heard" ||
        (part.endSec > timeSec && part.startSec < timeSec + HORIZON_SEC);
      if (!isNeeded) part.abort.abort();
      return isNeeded;
    });
  }

  stop(): void {
    this.isStopped = true;
    for (const part of this.parts) {
      if (part.state !== "done") part.abort.abort();
    }
    this.parts = this.parts.filter((part) => part.state === "done");
  }

  resume(): void {
    this.isStopped = false;
    this.failures = 0;
  }

  private findPart(timeSec: number): Part | undefined {
    return this.parts.find(
      (part) => timeSec >= part.startSec && timeSec < part.endSec,
    );
  }

  private countSessions(): number {
    return this.parts.filter((part) => part.state === "listening").length;
  }

  private async plan(): Promise<void> {
    const nowSec = this.options.getTimeSec();
    let atSec = Math.max(0, nowSec - LOOK_BACK_SEC);
    while (!this.isStopped && atSec < nowSec + HORIZON_SEC) {
      const known = this.findPart(atSec);
      if (known) {
        if (known.state === "waiting") this.listen(known);
        atSec = known.endSec;
        continue;
      }
      if (this.countSessions() >= MAX_SESSIONS) return;
      const part = await this.cutNextPart(atSec, nowSec);
      if (!part || this.isStopped) return;
      this.parts.push(part);
      if (part.state === "waiting") this.listen(part);
      atSec = part.endSec;
    }
  }

  private async cutNextPart(
    fromSec: number,
    nowSec: number,
  ): Promise<Part | null> {
    // The next part may have been recognized before a jump in time
    const nextSec = Math.min(
      ...this.parts
        .filter((part) => part.startSec > fromSec)
        .map((part) => part.startSec),
      this.options.getDurationSec() || Number.POSITIVE_INFINITY,
    );
    const previous = this.parts.find(
      (part) => part.isOpenEnd && Math.abs(part.endSec - fromSec) < 0.01,
    );
    const overlapSec = previous ? OVERLAP_BEFORE_SEC : 0;
    const wantedSec = Math.min(CUT_WINDOW_SEC, nextSec - fromSec);
    const piece = await this.options.sound.read(
      fromSec - overlapSec,
      overlapSec + wantedSec,
    );
    const samples = piece?.samples.subarray(
      Math.round(overlapSec * SPEECH_SAMPLE_RATE),
    );
    if (!piece || !samples?.length) return null;
    const lengthSec = samples.length / SPEECH_SAMPLE_RATE;
    const endsHere = fromSec + lengthSec >= nextSec - LOOK_BACK_SEC;
    const isUrgent = fromSec + lengthSec - nowSec < LAST_SOUND_SEC;
    const cut = cutSpeech(samples, SPEECH_SAMPLE_RATE, {
      isLast: endsHere || isUrgent,
      ...(fromSec - nowSec < HURRY_SEC ? { maxSec: HURRY_PHRASE_SEC } : {}),
    });
    if (!cut || cut.endSec <= 0) return null;

    const { speech } = cut;
    const soundStartSec = speech
      ? Math.max(-overlapSec, speech.startSec - overlapSec)
      : 0;
    const soundEndSec = speech
      ? speech.endSec + (cut.isForced ? OVERLAP_AFTER_SEC : 0)
      : 0;
    const toSample = (sec: number) =>
      Math.round((sec + overlapSec) * SPEECH_SAMPLE_RATE);
    return {
      startSec: fromSec,
      endSec: endsHere && !speech ? nextSec : fromSec + cut.endSec,
      state: speech ? "waiting" : "done",
      attempts: 0,
      sound: speech && {
        samples: piece.samples.slice(
          toSample(soundStartSec),
          toSample(soundEndSec),
        ),
        startSec: fromSec + soundStartSec,
      },
      isOpenStart: previous !== undefined && (speech?.startSec ?? 1) < 0.3,
      isOpenEnd: cut.isForced,
      words: [],
      tail: [],
      lastWords: [],
      abort: new AbortController(),
    };
  }

  private listen(part: Part): void {
    const { sound } = part;
    if (!sound || this.countSessions() >= MAX_SESSIONS) return;
    part.state = "listening";
    part.attempts += 1;
    this.options
      .recognize(sound.samples, part.abort.signal)
      .then((text) => {
        if (part.abort.signal.aborted) return;
        this.failures = 0;
        part.words = timeWords(
          text,
          this.options.lang,
          sound.samples,
          SPEECH_SAMPLE_RATE,
          sound.startSec,
        );
        part.sound = null;
        part.state = "heard";
      })
      .catch((err: unknown) => {
        if (part.abort.signal.aborted) return;
        logger.warn("[AheadSpeech] Not recognized:", toErrorMessage(err));
        const isFatal = err instanceof RecognitionError && err.isFatal;
        this.failures = isFatal ? MAX_FAILURES : this.failures + 1;
        part.state = part.attempts < MAX_ATTEMPTS ? "waiting" : "heard";
      })
      .finally(() => {
        this.sayHeardWords();
        this.update();
      });
  }

  private findNeighbour(part: Part, side: "before" | "after") {
    return this.parts.find((other) =>
      side === "before"
        ? Math.abs(other.endSec - part.startSec) < 0.01
        : Math.abs(other.startSec - part.endSec) < 0.01,
    );
  }

  /** Joins the words of neighbouring parts into sentences, in order of time. */
  private sayHeardWords(): void {
    const heard = this.parts
      .filter((part) => part.state === "heard")
      .sort((a, b) => a.startSec - b.startSec);
    for (const part of heard) {
      const before = part.isOpenStart
        ? this.findNeighbour(part, "before")
        : undefined;
      // Its last words are needed to find where this part begins
      if (before && before.state !== "done") continue;
      this.sayPart(part, before);
    }
  }

  private sayPart(part: Part, before: Part | undefined): void {
    let words = part.words;
    if (before) {
      const isSaid = before.tail.length === 0;
      const cutSec = isSaid
        ? (before.lastWords.at(-1)?.endSec ?? part.startSec)
        : part.startSec;
      const { keep, skip } = findJoint(before.lastWords, words, cutSec);
      const known = isSaid ? [] : before.lastWords.slice(0, keep);
      words = words.slice(skip);
      before.tail = [];
      words = [...known, ...words];
      if (known.length > 0 && !hasSentences(words)) {
        // Without punctuation the quietest moment is the best place to stop
        const next = words.findIndex(
          (word) => (word.startSec + word.endSec) / 2 >= part.startSec,
        );
        this.say(words.slice(0, next < 0 ? known.length : next));
        words = next < 0 ? words.slice(known.length) : words.slice(next);
      }
    }
    part.state = "done";
    part.words = [];
    if (!part.isOpenEnd) {
      this.say(words);
      return;
    }
    // Words on the joint may be cut, the next part knows them better
    const { phrases, rest } = splitSentences(words);
    const safe = phrases.filter(
      (phrase) =>
        (phrase.at(-1)?.endSec ?? 0) < part.endSec - OVERLAP_BEFORE_SEC,
    );
    for (const phrase of safe) this.sayPhrase(phrase);
    part.tail = [...phrases.slice(safe.length).flat(), ...rest];
    part.lastWords = part.tail;
    this.sayUrgentWords();
  }

  /** The playback is close, so an unfinished sentence has to sound as it is. */
  private sayUrgentWords(): void {
    const nowSec = this.options.getTimeSec();
    for (const part of this.parts) {
      const [first] = part.tail;
      if (!first) continue;
      const next = this.findNeighbour(part, "after");
      const isLate = first.startSec < nowSec + FLUSH_LEAD_SEC;
      const isLast = next !== undefined && !next.isOpenStart;
      if (!isLate && !isLast) continue;
      part.lastWords = part.tail.filter(
        (word) => word.startSec < part.endSec || !part.isOpenEnd,
      );
      part.tail = [];
      this.say(part.lastWords);
    }
  }

  private say(words: readonly TimedWord[]): void {
    for (const phrase of splitAll(words)) this.sayPhrase(phrase);
  }

  private sayPhrase(words: readonly TimedWord[]): void {
    const first = words[0];
    const last = words[words.length - 1];
    if (!first) return;
    this.options.onPhrase({
      text: joinWords(words, this.options.lang),
      startMs: first.startSec * 1000,
      durationMs: Math.max(1, (last.endSec - first.startSec) * 1000),
    });
  }
}
