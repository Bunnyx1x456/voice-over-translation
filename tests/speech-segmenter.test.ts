import { describe, expect, test } from "vitest";
import {
  type RecognizedResult,
  SpeechSegmenter,
} from "../src/modules/freePipeline/speechSegmenter";

const draft = (text: string): RecognizedResult => ({ text, isFinal: false });
const final = (text: string): RecognizedResult => ({ text, isFinal: true });

/** Надсилає текст так, як це робить браузер: з кожним словом довша чернетка. */
function speak(segmenter: SpeechSegmenter, text: string): string[] {
  const words = text.split(" ");
  return words.flatMap((_, i) =>
    segmenter.update([draft(words.slice(0, i + 1).join(" "))]),
  );
}

describe("SpeechSegmenter", () => {
  test("waits while the phrase is short", () => {
    const segmenter = new SpeechSegmenter("en");
    expect(speak(segmenter, "hello and welcome to the course")).toEqual([]);
    expect(segmenter.flush()).toEqual(["hello and welcome to the course"]);
    expect(segmenter.flush()).toEqual([]);
  });

  test("cuts long speech without losing or repeating words", () => {
    const text = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" ");
    const segmenter = new SpeechSegmenter("en");
    const phrases = [...speak(segmenter, text), ...segmenter.flush()];

    expect(phrases.length).toBeGreaterThan(5);
    expect(phrases.join(" ")).toBe(text);
  });

  test("prefers the end of a sentence", () => {
    const segmenter = new SpeechSegmenter("en");
    const phrases = speak(
      segmenter,
      "This is the first sentence. And here the second one begins",
    );
    expect(phrases).toEqual(["This is the first sentence."]);
  });

  test("a final result adds only what has not been spoken yet", () => {
    const segmenter = new SpeechSegmenter("en");
    const text = Array.from({ length: 16 }, (_, i) => `w${i}`).join(" ");
    const early = speak(segmenter, text);
    const rest = segmenter.update([final(`${text} end`)]);

    expect([...early, ...rest].join(" ")).toBe(`${text} end`);
    expect(segmenter.flush()).toEqual([]);
  });

  test("a shortened final result does not swallow the next sentence", () => {
    const segmenter = new SpeechSegmenter("en");
    segmenter.update([draft("I am going to the shop")]);
    segmenter.flush();
    segmenter.update([final("I'm going to shop")]);
    segmenter.update([final("I'm going to shop"), draft("and then home")]);

    expect(segmenter.flush()).toEqual(["and then home"]);
  });

  test("keeps track of words committed from the next draft", () => {
    const segmenter = new SpeechSegmenter("en");
    segmenter.update([draft("one two"), draft("three four")]);
    expect(segmenter.flush()).toEqual(["one two three four"]);
    segmenter.update([final("one two"), draft("three four five")]);

    expect(segmenter.flush()).toEqual(["five"]);
  });

  test("counts characters in languages without spaces", () => {
    const segmenter = new SpeechSegmenter("ja");
    const text = "あ".repeat(60);
    const phrases = segmenter.update([draft(text)]);
    expect([...phrases, ...segmenter.flush()].join("")).toBe(text);
    expect(phrases.length).toBeGreaterThan(0);
  });
});
