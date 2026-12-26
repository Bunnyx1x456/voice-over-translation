import { FRAME_SEC, findLoudFrames } from "./speechCutter";
import { isUnspacedLang } from "./speechSegmenter";

/** A word (or a character in languages without spaces) and when it sounds. */
export interface TimedWord {
  text: string;
  startSec: number;
  endSec: number;
}

const SENTENCE_END_RE = /[.!?…。！？]["'»”’)]*$/u;
const CLAUSE_END_RE = /[,;:—，、；：]$/u;
const NOT_LETTERS_RE = /[^\p{L}\p{N}]/gu;
/** How many words around a joint may be the same in both pieces. */
const JOINT_WORDS = 8;
/** A single match has to be longer, because short words repeat by chance. */
const MIN_SINGLE_MATCH = 4;

const MIN_PHRASE_SEC = 2;
const MAX_PHRASE_SEC = 9;

/**
 * Recognizers do not tell when each word was said, so the words are spread over
 * the loud moments of the sound in proportion to their length.
 */
export function timeWords(
  text: string,
  lang: string,
  sound: Float32Array,
  sampleRate: number,
  soundStartSec: number,
): TimedWord[] {
  const words = isUnspacedLang(lang)
    ? Array.from(text.replace(/\s+/gu, ""))
    : text.split(/\s+/u).filter(Boolean);
  const loudFrames = findLoudFrames(sound, sampleRate);
  if (words.length === 0 || loudFrames.length === 0) return [];

  const weights = words.map((word) => word.length + 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const timeAt = (share: number) => {
    const at = share * loudFrames.length;
    const frame = Math.min(loudFrames.length - 1, Math.floor(at));
    return soundStartSec + (loudFrames[frame] + (at - frame)) * FRAME_SEC;
  };
  let spoken = 0;
  return words.map((word, i) => {
    const startSec = timeAt(spoken / total);
    spoken += weights[i];
    return { text: word, startSec, endSec: timeAt(spoken / total) };
  });
}

const normalize = (word: TimedWord) =>
  word.text.toLowerCase().replace(NOT_LETTERS_RE, "");

/**
 * Two pieces of sound without a pause between them overlap, and the words on
 * the joint are recognized twice, some of them only partly. Tells how many
 * words of the first piece to keep and how many of the second one to skip.
 */
export function findJoint(
  before: readonly TimedWord[],
  after: readonly TimedWord[],
  cutSec: number,
): { keep: number; skip: number } {
  const offset = Math.max(0, before.length - JOINT_WORDS);
  const left = before.slice(offset).map(normalize);
  const right = after.slice(0, JOINT_WORDS).map(normalize);
  let best = { length: 0, letters: 0, keep: 0, skip: 0 };
  for (let i = 0; i < left.length; i++) {
    for (let j = 0; j < right.length; j++) {
      let length = 0;
      let letters = 0;
      while (
        i + length < left.length &&
        j + length < right.length &&
        left[i + length] &&
        left[i + length] === right[j + length]
      ) {
        letters += left[i + length].length;
        length += 1;
      }
      if (letters > best.letters) {
        best = { length, letters, keep: offset + i + length, skip: j + length };
      }
    }
  }
  if (best.length > 1 || best.letters >= MIN_SINGLE_MATCH) {
    return { keep: best.keep, skip: best.skip };
  }
  const middle = (word: TimedWord) => (word.startSec + word.endSec) / 2;
  const keep = before.findIndex((word) => middle(word) > cutSec);
  const skip = after.findIndex((word) => middle(word) >= cutSec);
  return {
    keep: keep < 0 ? before.length : keep,
    skip: skip < 0 ? after.length : skip,
  };
}

export const hasSentences = (words: readonly TimedWord[]): boolean =>
  words.some((word) => SENTENCE_END_RE.test(word.text));

const lengthOf = (words: readonly TimedWord[]) =>
  words.length > 0 ? words[words.length - 1].endSec - words[0].startSec : 0;

/** Cuts a phrase that is too long to be said in one breath. */
function splitLong(words: readonly TimedWord[]): TimedWord[][] {
  const length = lengthOf(words);
  if (length <= MAX_PHRASE_SEC || words.length < 4) return [[...words]];
  const middleSec = words[0].startSec + length / 2;
  let best = 0;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let i = 1; i < words.length; i++) {
    const distance = Math.abs(words[i].startSec - middleSec) / length;
    const isClause = CLAUSE_END_RE.test(words[i - 1].text);
    const cost = distance + (isClause ? 0 : 0.3);
    if (cost < bestCost) {
      best = i;
      bestCost = cost;
    }
  }
  return [...splitLong(words.slice(0, best)), ...splitLong(words.slice(best))];
}

/** Whole sentences, short ones together. The last one may be unfinished. */
export function splitSentences(words: readonly TimedWord[]): {
  phrases: TimedWord[][];
  rest: TimedWord[];
} {
  const phrases: TimedWord[][] = [];
  let start = 0;
  words.forEach((word, i) => {
    if (!SENTENCE_END_RE.test(word.text)) return;
    const phrase = words.slice(start, i + 1);
    if (lengthOf(phrase) < MIN_PHRASE_SEC) return;
    phrases.push(...splitLong(phrase));
    start = i + 1;
  });
  return { phrases, rest: words.slice(start) };
}

export function splitAll(words: readonly TimedWord[]): TimedWord[][] {
  const { phrases, rest } = splitSentences(words);
  return rest.length > 0 ? [...phrases, ...splitLong(rest)] : phrases;
}

export function joinWords(words: readonly TimedWord[], lang: string): string {
  return words.map((word) => word.text).join(isUnspacedLang(lang) ? "" : " ");
}
