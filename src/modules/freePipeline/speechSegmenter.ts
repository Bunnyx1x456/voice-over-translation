/** Мови, які пишуть без пробілів між словами: рахуємо в них символи. */
const UNSPACED_LANGS = new Set(["ja", "zh", "th", "lo", "km", "my"]);
export function isUnspacedLang(lang: string): boolean {
  return UNSPACED_LANGS.has(lang.toLowerCase().split(/[-_]/)[0]);
}

const SENTENCE_END_RE = /[.!?…。！？]["'»”’)]*$/u;
const CLAUSE_END_RE = /[,;:—，、；：]$/u;

type SegmentLimits = {
  /** Скільки слів накопичити, перш ніж озвучувати, не чекаючи паузи. */
  max: number;
  /** Скільки останніх слів притримати: розпізнавання ще може їх змінити. */
  tail: number;
  /** Коротші за це фрагменти окремо не віддаємо. */
  min: number;
};

const SPACED_LIMITS: SegmentLimits = { max: 14, tail: 3, min: 4 };
const UNSPACED_LIMITS: SegmentLimits = { max: 36, tail: 6, min: 8 };

export type RecognizedResult = { text: string; isFinal: boolean };

/**
 * Ріже потік розпізнаного мовлення на фрази для перекладу. Браузер надсилає
 * чернетки, які доповнюються з кожним словом, а остаточний текст може прийти
 * лише наприкінці, тож фразу віддаємо на паузі, на кінці речення або коли слів
 * назбиралося забагато.
 */
export class SpeechSegmenter {
  private readonly separator: string;
  private readonly limits: SegmentLimits;
  private openResultIndex = 0;
  private committedUnits = 0;
  private openUnits: string[] = [];
  /** Довжина чернетки першого незавершеного результату. */
  private firstDraftUnits = 0;

  constructor(lang: string) {
    const isUnspaced = isUnspacedLang(lang);
    this.separator = isUnspaced ? "" : " ";
    this.limits = isUnspaced ? UNSPACED_LIMITS : SPACED_LIMITS;
  }

  get pendingUnits(): number {
    return Math.max(0, this.openUnits.length - this.committedUnits);
  }

  /** Приймає всі результати поточного сеансу й повертає готові фрази. */
  update(results: readonly RecognizedResult[]): string[] {
    const phrases: string[] = [];
    while (results[this.openResultIndex]?.isFinal) {
      this.openUnits = this.toUnits(results[this.openResultIndex].text);
      // Слова з наступної чернетки, які вже озвучено й цей результат не охопив
      const committedAhead = Math.max(
        0,
        Math.min(
          this.committedUnits - this.firstDraftUnits,
          this.committedUnits - this.openUnits.length,
        ),
      );
      phrases.push(...this.commit(this.openUnits.length));
      this.committedUnits = committedAhead;
      this.firstDraftUnits = 0;
      this.openResultIndex += 1;
    }

    const drafts = results
      .slice(this.openResultIndex)
      .map((result) => this.toUnits(result.text));
    this.firstDraftUnits = drafts[0]?.length ?? 0;
    this.openUnits = drafts.flat();
    for (let end = this.findCut(); end > 0; end = this.findCut()) {
      phrases.push(...this.commit(end));
    }
    return phrases;
  }

  /** Віддає все накопичене: мовець зробив паузу або відео зупинили. */
  flush(): string[] {
    return this.commit(this.openUnits.length);
  }

  /** Починає новий сеанс розпізнавання: його результати нумеруються з нуля. */
  reset(): void {
    this.openResultIndex = 0;
    this.committedUnits = 0;
    this.openUnits = [];
    this.firstDraftUnits = 0;
  }

  private toUnits(text: string): string[] {
    return this.separator
      ? text.split(/\s+/u).filter(Boolean)
      : Array.from(text.replace(/\s+/gu, ""));
  }

  private commit(end: number): string[] {
    const phrase = this.openUnits
      .slice(this.committedUnits, end)
      .join(this.separator);
    this.committedUnits = Math.max(this.committedUnits, end);
    return phrase ? [phrase] : [];
  }

  /** Індекс, до якого текст уже можна озвучити, або 0. */
  private findCut(): number {
    const { max, tail, min } = this.limits;
    const start = this.committedUnits;
    const stableEnd = this.openUnits.length - tail;
    const findLast = (pattern: RegExp): number => {
      for (let end = stableEnd; end >= start + min; end--) {
        if (pattern.test(this.openUnits[end - 1])) return end;
      }
      return 0;
    };

    const sentenceEnd = findLast(SENTENCE_END_RE);
    if (sentenceEnd > 0) return sentenceEnd;
    if (this.pendingUnits < max) return 0;
    return findLast(CLAUSE_END_RE) || stableEnd;
  }
}
