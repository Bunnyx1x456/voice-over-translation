import { translate } from "#modules/translateText/service.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { SubtitlesProcessor } from "@vot.js/ext/utils/subtitles";
import { YoutubeHelper } from "@vot.js/ext/helpers/youtube";
import type {
  ProcessedSubtitles,
  SubtitleDescriptor,
  SubtitleLine,
} from "../../types/subtitles";
import type { VideoHandler } from "../../VideoHandler";
import { formatSpeakerDescriptor, type SpeakerGender } from "./voices";

const DIALOGUE_TURN_RE =
  /^\s*(?:[-–—―]|>>|\[[^\]]+\]|[A-ZА-ЯІЇЄҐ][a-zа-яіїєґ0-9_ ]{1,18}:)\s*/u;

// Явні жіночі та чоловічі теги/імена у субтитрах
const EXPLICIT_FEMALE_TAG_RE =
  /\b(?:woman|girl|female|lady|mother|mom|mum|wife|sister|daughter|actress|queen|princess|waitress|hostess|narrator\s*f|she|her|жінка|дівчина|дівчинка|ведуча|авторка|мати|мама|сестра|дружина|донька|акторка|пані|міс|місіс|бабуся|подруга|mary|sarah|emma|olivia|ava|sophia|emily|jessica|ashley|amanda|alice|claire|anna|maria|olena|iryna|natalia|tetiana|oksana|yulia|kateryna|daryna|alina|Вікторія|Олена|Анна|Марія|Ірина|Наталія|Тетяна|Оксана|Юлія|Катерина|Дарина|Аліна|Софія)\b/iu;

const EXPLICIT_MALE_TAG_RE =
  /\b(?:man|boy|male|guy|father|dad|husband|brother|son|actor|king|prince|waiter|host|narrator\s*m|he|him|чоловік|хлопець|хлопчик|ведучий|автор|батько|тато|брат|син|актор|пан|містер|сер|дідусь|друг|john|michael|david|james|robert|william|richard|thomas|daniel|matthew|alex|alexander|andrew|peter|paul|mark|kevin|brian|oleksandr|andrii|dmytro|serhii|ivan|maksym|artem|vladyslav|богдан|олександр|андрій|дмитро|сергій|іван|максим|артем|владислав|михайло|павло|петро|василь|юрій|володимир|ігор|віктор|тарас)\b/iu;

// Морфологічні ознаки 1-ї особи однини жіночого роду в українській та англійській мовах
const FIRST_PERSON_FEMALE_RE =
  /(?:\bя\s+(?:не\s+|б\s+|би\s+|вже\s+|ще\s+|так\s+|дуже\s+|просто\s+|завжди\s+|ніколи\s+|тоді\s+|теж\s+|також\s+)?(?:була|зробила|сказала|пішла|прийшла|бачила|чула|знала|думала|хотіла|могла|змогла|мала|взяла|дала|стала|жила|працювала|почала|закінчила|зрозуміла|побачила|почула|знайшла|втратила|купила|продала|написала|прочитала|попросила|відповіла|запитала|вирішила|спробувала|забула|згадала|чекала|шукала|боялася|переживала|кохала|любила|рада|впевнена|готова|винна|змушена|повинна|сама|щаслива|втомлена|вдячна|згодна)\b|\b(?:була|зробила|сказала|пішла|прийшла|бачила|думала|хотіла|вирішила|побачила|почула|зрозуміла)\s+я\b|\bI\s+am\s+a\s+(?:woman|girl|mother|mom|wife|sister|daughter|lady|actress)\b|\bas\s+a\s+(?:woman|girl|mother|mom|wife)\b)/iu;

// Морфологічні ознаки 1-ї особи однини чоловічого роду в українській та англійській мовах
const FIRST_PERSON_MALE_RE =
  /(?:\bя\s+(?:не\s+|б\s+|би\s+|вже\s+|ще\s+|так\s+|дуже\s+|просто\s+|завжди\s+|ніколи\s+|тоді\s+|теж\s+|також\s+)?(?:був|зробив|сказав|пішов|прийшов|бачив|чув|знав|думав|хотів|міг|зміг|мав|взяв|дав|став|жив|працював|почав|закінчив|зрозумів|побачив|почув|знайшов|втратив|купив|продав|написав|прочитав|попросив|відповів|запитав|вирішив|спробував|забув|згадав|чекав|шукав|боявся|переживав|кохав|любив|радий|впевнений|готовий|винен|змушений|повинен|сам|щасливий|втомлений|вдячний|згоден)\b|\b(?:був|зробив|сказав|пішов|прийшов|бачив|думав|хотів|вирішив|побачив|почув|зрозумів)\s+я\b|\bI\s+am\s+a\s+(?:man|guy|boy|father|dad|husband|brother|son|actor)\b|\bas\s+a\s+(?:man|guy|father|dad|husband)\b)/iu;

// Морфологічні ознаки 2-ї особи однини (вказують на стать співрозмовника у попередній/наступній репліці!)
const SECOND_PERSON_FEMALE_RE =
  /\b(?:ти\s+(?:не\s+|вже\s+|ще\s+)?(?:була|зробила|сказала|пішла|прийшла|бачила|чула|знала|думала|хотіла|могла|мала|стала|рада|впевнена|готова|сама|права)|дорога|милая|подруго|сестро|мамо|донечко|пані|міс)\b/iu;

const SECOND_PERSON_MALE_RE =
  /\b(?:ти\s+(?:не\s+|вже\s+|ще\s+)?(?:був|зробив|сказав|пішов|прийшов|бачив|чув|знав|думав|хотів|міг|мав|став|радий|впевнений|готовий|сам|правий)|дорогий|друже|брате|тату|синку|пане|містере|сер)\b/iu;

/** Тривалість одного сегмента (батчу) за замовчуванням для довгих відео (24+ год CS50 тощо) — 15 хвилин */
export const DEFAULT_SEGMENT_DURATION_MINUTES = 15;
export const DEFAULT_SEGMENT_DURATION_MS = DEFAULT_SEGMENT_DURATION_MINUTES * 60 * 1000;
/** Розмір стартового вікна реплік для миттєвого запуску озвучки (< 0.8 с) */
export const INSTANT_BOOT_CUES_COUNT = 80;
/** Розмір фонового під-батчу всередині сегмента */
export const SEGMENT_SUB_BATCH_CUES = 100;
/** Поріг кількості реплік, вище якого вмикається сегментний конвеєр */
export const SEGMENTED_PIPELINE_THRESHOLD_CUES = 120;

export function detectGenderFromText(
  text: string,
  speakerTag?: string,
): SpeakerGender | null {
  if (speakerTag) {
    if (EXPLICIT_FEMALE_TAG_RE.test(speakerTag)) return "female";
    if (EXPLICIT_MALE_TAG_RE.test(speakerTag)) return "male";
    const cleanTag = speakerTag.trim().toLowerCase();
    if (
      /^[а-яіїєґ]{3,14}[ая]$/u.test(cleanTag) &&
      !["микола", "ілля", "лука", "кузьма", "сава", "фома"].includes(cleanTag)
    ) {
      return "female";
    }
  }

  let femaleScore = 0;
  let maleScore = 0;

  if (FIRST_PERSON_FEMALE_RE.test(text)) femaleScore += 3;
  if (FIRST_PERSON_MALE_RE.test(text)) maleScore += 3;

  const bracketMatch = /^\s*\[([^\]]+)\]/u.exec(text);
  if (bracketMatch?.[1]) {
    if (EXPLICIT_FEMALE_TAG_RE.test(bracketMatch[1])) femaleScore += 4;
    if (EXPLICIT_MALE_TAG_RE.test(bracketMatch[1])) maleScore += 4;
  }

  if (femaleScore === 0 && maleScore === 0) return null;
  return femaleScore > maleScore ? "female" : "male";
}

export function detectAddresseeGenderFromText(
  text: string,
): SpeakerGender | null {
  const isFem = SECOND_PERSON_FEMALE_RE.test(text);
  const isMale = SECOND_PERSON_MALE_RE.test(text);
  if (isFem && !isMale) return "female";
  if (isMale && !isFem) return "male";
  return null;
}

/**
 * Виконує автоматичну діаризацію (розподіл реплік між 1, 2, 3 і більше людьми)
 * та автоматичне визначення статі кожного спікера (male / female) за контекстом,
 * іменами, морфологією 1-ї та 2-ї особи і структурою діалогу.
 */
export function assignMultiVoiceSpeakers(
  lines: SubtitleLine[],
  sourceLines?: SubtitleLine[],
): SubtitleLine[] {
  if (!lines?.length) return [];

  interface RawTurn {
    line: SubtitleLine;
    sourceText: string;
    cleanedText: string;
    explicitName?: string;
    turnBreak: boolean;
    gapMs: number;
    prevEndedWithQuestion: boolean;
    selfGender: SpeakerGender | null;
    addresseeGender: SpeakerGender | null;
    clusterId: number;
  }

  const turns: RawTurn[] = [];
  const namedClusterMap = new Map<string, number>();
  let nextClusterId = 0;
  let currentClusterId = 0;
  const recentConversationWindow: number[] = [0];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const raw = (line.text || "").trim();
    const sourceText = sourceLines?.[i]?.text || "";
    const combinedText = `${raw} ${sourceText}`;
    const prev = i > 0 ? lines[i - 1] : undefined;
    const gapMs = prev ? line.startMs - (prev.startMs + prev.durationMs) : 0;
    const prevEndedWithQuestion = prev
      ? /\?\s*$/u.test((prev.text || "").trim())
      : false;

    const namedMatch =
      /^\[?([A-ZА-ЯІЇЄҐ][a-zа-яіїєґ0-9_ ]{1,16})\]?:\s+/u.exec(raw) ??
      /^\[?([A-ZА-ЯІЇЄҐ][a-zа-яіїєґ0-9_ ]{1,16})\]?:\s+/u.exec(sourceText);

    const explicitName = namedMatch?.[1]?.trim();
    const hasDialogueMarker =
      DIALOGUE_TURN_RE.test(raw) || DIALOGUE_TURN_RE.test(sourceText);
    const selfGender = detectGenderFromText(combinedText, explicitName);
    const addresseeGender = detectAddresseeGenderFromText(combinedText);

    const turnBreak =
      i > 0 &&
      (Boolean(explicitName) ||
        hasDialogueMarker ||
        prevEndedWithQuestion ||
        gapMs > 1800);

    if (explicitName) {
      const key = explicitName.toLowerCase();
      if (!namedClusterMap.has(key)) {
        namedClusterMap.set(key, nextClusterId++);
      }
      currentClusterId = namedClusterMap.get(key)!;
    } else if (i === 0) {
      currentClusterId = nextClusterId++;
    } else if (turnBreak) {
      const prevTurn = turns[i - 1];
      if (
        gapMs > 4200 &&
        hasDialogueMarker &&
        recentConversationWindow.length >= 2
      ) {
        const thirdCandidate = (currentClusterId + 1) % 4;
        if (thirdCandidate >= nextClusterId) {
          nextClusterId = thirdCandidate + 1;
        }
        currentClusterId = thirdCandidate;
      } else if (
        selfGender &&
        prevTurn.selfGender &&
        selfGender === prevTurn.selfGender &&
        (hasDialogueMarker || prevEndedWithQuestion)
      ) {
        const altCluster =
          recentConversationWindow.find((id) => id !== prevTurn.clusterId) ??
          nextClusterId++;
        currentClusterId = altCluster;
      } else {
        if (nextClusterId < 2) {
          nextClusterId = 2;
        }
        if (
          hasDialogueMarker &&
          i >= 2 &&
          DIALOGUE_TURN_RE.test(lines[i - 1].text || "") &&
          DIALOGUE_TURN_RE.test(lines[i - 2].text || "") &&
          gapMs < 1400
        ) {
          if (nextClusterId < 3) nextClusterId = 3;
          currentClusterId = (prevTurn.clusterId + 1) % 3;
        } else {
          currentClusterId =
            prevTurn.clusterId === recentConversationWindow[0]
              ? (recentConversationWindow[1] ?? 1)
              : recentConversationWindow[0];
        }
      }
    }

    if (!recentConversationWindow.includes(currentClusterId)) {
      recentConversationWindow.unshift(currentClusterId);
      if (recentConversationWindow.length > 4) {
        recentConversationWindow.pop();
      }
    }

    const cleanedText = raw.replace(/^\s*(?:[-–—―]|>>)\s*/u, "").trim() || raw;
    turns.push({
      line,
      sourceText,
      cleanedText,
      explicitName,
      turnBreak,
      gapMs,
      prevEndedWithQuestion,
      selfGender,
      addresseeGender,
      clusterId: currentClusterId,
    });
  }

  const clusterVotes = new Map<
    number,
    { male: number; female: number; explicitName?: string }
  >();
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (!clusterVotes.has(t.clusterId)) {
      clusterVotes.set(t.clusterId, {
        male: 0,
        female: 0,
        explicitName: t.explicitName,
      });
    }
    const votes = clusterVotes.get(t.clusterId)!;
    if (t.selfGender === "female") votes.female += 3;
    if (t.selfGender === "male") votes.male += 3;

    if (t.addresseeGender) {
      const neighbor =
        i > 0 && turns[i - 1].clusterId !== t.clusterId
          ? turns[i - 1]
          : i + 1 < turns.length && turns[i + 1].clusterId !== t.clusterId
            ? turns[i + 1]
            : undefined;
      if (neighbor) {
        if (!clusterVotes.has(neighbor.clusterId)) {
          clusterVotes.set(neighbor.clusterId, { male: 0, female: 0 });
        }
        const nVotes = clusterVotes.get(neighbor.clusterId)!;
        if (t.addresseeGender === "female") nVotes.female += 2;
        if (t.addresseeGender === "male") nVotes.male += 2;
      }
    }
  }

  const clusterDescriptorMap = new Map<number, string>();
  let maleCounter = 0;
  let femaleCounter = 0;

  const sortedClusters = Array.from(clusterVotes.keys()).sort((a, b) => a - b);
  for (const cid of sortedClusters) {
    const votes = clusterVotes.get(cid)!;
    let resolvedGender: SpeakerGender;
    if (votes.female > votes.male) {
      resolvedGender = "female";
    } else if (votes.male > votes.female) {
      resolvedGender = "male";
    } else {
      resolvedGender = cid % 2 === 1 ? "female" : "male";
    }

    const genderIdx =
      resolvedGender === "female" ? femaleCounter++ : maleCounter++;
    clusterDescriptorMap.set(
      cid,
      formatSpeakerDescriptor(resolvedGender, genderIdx, cid),
    );
  }

  return turns.map((t) => {
    let descriptor =
      clusterDescriptorMap.get(t.clusterId) ??
      formatSpeakerDescriptor("male", 0, 0);
    if (t.selfGender && !descriptor.startsWith(`${t.selfGender}:`)) {
      const genderIdx = t.clusterId % 3;
      descriptor = formatSpeakerDescriptor(
        t.selfGender,
        genderIdx,
        t.clusterId,
      );
    }
    return {
      ...t.line,
      text: t.cleanedText,
      speakerId: descriptor,
    };
  });
}

/**
 * Агрегує надто короткі уривчасті репліки в цілісні фрази для природного lip-sync.
 */
export function coalesceCuesForLipSync(lines: SubtitleLine[]): SubtitleLine[] {
  if (!lines || lines.length <= 1) return lines ?? [];

  const normalized = lines.map((line, idx) => {
    const next = idx + 1 < lines.length ? lines[idx + 1] : undefined;
    const maxNonOverlapping = next
      ? Math.max(400, next.startMs - line.startMs)
      : Math.max(800, line.durationMs);
    const effectiveDuration = next
      ? Math.min(Math.max(500, line.durationMs), maxNonOverlapping)
      : Math.max(800, line.durationMs);
    return {
      ...line,
      text: (line.text || "").trim(),
      durationMs: effectiveDuration,
    };
  });

  const merged: SubtitleLine[] = [];
  for (const line of normalized) {
    const text = line.text;
    if (!text) continue;

    const last = merged[merged.length - 1];
    const hasTurnPrefix = DIALOGUE_TURN_RE.test(text);
    if (
      last &&
      !hasTurnPrefix &&
      last.speakerId === line.speakerId &&
      line.startMs - (last.startMs + last.durationMs) <= 750 &&
      last.text.length + text.length <= 190 &&
      last.durationMs + line.durationMs <= 6000 &&
      !/[.!?…]\s*$/u.test(last.text)
    ) {
      const newEndMs = Math.max(
        last.startMs + last.durationMs,
        line.startMs + line.durationMs,
      );
      last.text = `${last.text} ${text}`.replace(/\s+/gu, " ").trim();
      last.durationMs = Math.max(600, newEndMs - last.startMs);
      last.tokens = [...(last.tokens ?? []), ...(line.tokens ?? [])];
    } else {
      merged.push({
        ...line,
        text,
        durationMs: Math.max(600, line.durationMs),
      });
    }
  }

  return merged;
}

/**
 * Менеджер погодинного сегментного перекладу для довгих і наддовгих відео (24+ годин, напр. курси CS50).
 * Замість перекладу всіх 24 годин одночасно:
 * 1. Миттєво перекладає стартове вікно (80 реплік ~ 8 хв) навколо поточного часу відтворення.
 * 2. Розбиває відео на сегменти по 1 годині (3 600 000 мс) і у фоні довантажує поточну годину
 *    під-батчами по 120 реплік.
 * 3. За 10 хвилин до кінця поточної години автоматично починає перекладати наступну годину.
 * 4. При перемотуванні (seek) на будь-яку іншу годину (напр. на 18-ту годину відео) миттєво
 *    перемикає пріоритет і перекладає вікно навколо нової позиції.
 */
export class SegmentedSubtitleTranslator {
  private readonly sourceLines: SubtitleLine[];
  private readonly targetLines: SubtitleLine[];
  private readonly translatedFlags: Uint8Array;
  private readonly sourceLang: string;
  private readonly targetLang: string;
  private segmentDurationMs: number;
  private activeSegmentIndex = -1;
  private backgroundRunning = false;
  private stopped = false;
  private inFlightRangePromise: Promise<void> | null = null;

  constructor(options: {
    sourceLines: SubtitleLine[];
    targetLines: SubtitleLine[];
    sourceLang: string;
    targetLang: string;
    segmentDurationMinutes?: number;
  }) {
    this.sourceLines = options.sourceLines;
    this.targetLines = options.targetLines;
    this.translatedFlags = new Uint8Array(options.targetLines.length);
    this.sourceLang = options.sourceLang;
    this.targetLang = options.targetLang;
    const mins = Math.min(
      120,
      Math.max(
        5,
        Number.isFinite(options.segmentDurationMinutes)
          ? Number(options.segmentDurationMinutes)
          : DEFAULT_SEGMENT_DURATION_MINUTES,
      ),
    );
    this.segmentDurationMs = mins * 60 * 1000;
  }

  setSegmentDurationMinutes(minutes?: number): void {
    const mins = Math.min(
      120,
      Math.max(
        5,
        Number.isFinite(minutes)
          ? Number(minutes)
          : DEFAULT_SEGMENT_DURATION_MINUTES,
      ),
    );
    this.segmentDurationMs = mins * 60 * 1000;
  }

  stop(): void {
    this.stopped = true;
  }

  isCueTranslated(index: number): boolean {
    return this.translatedFlags[index] === 1;
  }

  findCueIndexNearMs(timeMs: number): number {
    if (this.targetLines.length === 0) return 0;
    let low = 0;
    let high = this.targetLines.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const cue = this.targetLines[mid];
      if (cue.startMs + cue.durationMs < timeMs) {
        low = mid + 1;
      } else if (cue.startMs > timeMs) {
        high = mid - 1;
      } else {
        return mid;
      }
    }
    return Math.min(this.targetLines.length - 1, Math.max(0, low));
  }

  async translateRange(startIndex: number, endIndexExclusive: number): Promise<void> {
    if (this.stopped || this.targetLines.length === 0) return;
    const start = Math.max(0, startIndex);
    const end = Math.min(this.targetLines.length, endIndexExclusive);
    if (start >= end) return;

    const indicesToTranslate: number[] = [];
    const textsToTranslate: string[] = [];
    for (let i = start; i < end; i++) {
      if (this.translatedFlags[i] === 0) {
        indicesToTranslate.push(i);
        textsToTranslate.push(this.sourceLines[i].text);
      }
    }
    if (indicesToTranslate.length === 0) return;

    try {
      const translated = await translate(
        textsToTranslate,
        this.sourceLang,
        this.targetLang,
      );
      const translatedArr = Array.isArray(translated)
        ? translated
        : [String(translated)];

      for (let k = 0; k < indicesToTranslate.length; k++) {
        const cueIdx = indicesToTranslate[k];
        const newText =
          (translatedArr[k] ?? this.sourceLines[cueIdx].text).trim() ||
          this.sourceLines[cueIdx].text;
        const cleanedText =
          newText.replace(/^\s*(?:[-–—―]|>>)\s*/u, "").trim() || newText;
        this.targetLines[cueIdx].text = cleanedText;
        this.translatedFlags[cueIdx] = 1;

        // Уточнюємо стать спікера за перекладеним українським текстом репліки
        const detectedGender = detectGenderFromText(
          `${cleanedText} ${this.sourceLines[cueIdx].text}`,
        );
        if (detectedGender) {
          const currentId = this.targetLines[cueIdx].speakerId || "male:0:0";
          if (!currentId.startsWith(`${detectedGender}:`)) {
            const parts = currentId.split(":");
            const globalId = Number.parseInt(parts[2] || "0", 10) || 0;
            this.targetLines[cueIdx].speakerId = formatSpeakerDescriptor(
              detectedGender,
              globalId % 3,
              globalId,
            );
          }
        }
      }
    } catch (err) {
      logger.warn("[SegmentedSTT] Range translation error:", err);
    }
  }

  /**
   * Гарантує, що репліки навколо поточного часу відтворення (timeMs) перекладені,
   * та запускає фоновий переклад відповідного 1-годинного сегмента.
   */
  async ensureTranslatedAtTimeMs(timeMs: number): Promise<void> {
    if (this.stopped || this.targetLines.length === 0) return;
    const pivotIdx = this.findCueIndexNearMs(timeMs);

    // Якщо поточна репліка або найближчі 15 реплік ще не перекладені (напр. при старті або перемотуванні на іншу годину)
    let needsImmediateBoot = false;
    const checkEnd = Math.min(this.targetLines.length, pivotIdx + 15);
    for (let i = pivotIdx; i < checkEnd; i++) {
      if (this.translatedFlags[i] === 0) {
        needsImmediateBoot = true;
        break;
      }
    }

    if (needsImmediateBoot) {
      const bootEnd = Math.min(
        this.targetLines.length,
        pivotIdx + INSTANT_BOOT_CUES_COUNT,
      );
      if (this.inFlightRangePromise) {
        await Promise.race([
          this.inFlightRangePromise,
          new Promise((r) => setTimeout(r, 300)),
        ]);
      }
      this.inFlightRangePromise = this.translateRange(pivotIdx, bootEnd);
      await this.inFlightRangePromise;
      this.inFlightRangePromise = null;
    }

    const targetSegment = Math.floor(
      Math.max(0, timeMs) / this.segmentDurationMs,
    );
    const offsetInSegmentMs = Math.max(0, timeMs) % this.segmentDurationMs;
    const preloadNextThresholdMs = Math.max(
      this.segmentDurationMs - 3 * 60 * 1000,
      Math.floor(this.segmentDurationMs * 0.75),
    );

    if (targetSegment !== this.activeSegmentIndex || !this.backgroundRunning) {
      this.activeSegmentIndex = targetSegment;
      void this.runSegmentBackgroundLoop(targetSegment);
    } else if (offsetInSegmentMs >= preloadNextThresholdMs) {
      // Наприкінці поточного батчу наперед перекладаємо наступний батч (за замовчуванням 15 хв)!
      void this.runSegmentBackgroundLoop(targetSegment + 1);
    }
  }

  private async runSegmentBackgroundLoop(hourSegmentIndex: number): Promise<void> {
    if (this.stopped || this.backgroundRunning) return;
    this.backgroundRunning = true;
    try {
      const segStartMs = hourSegmentIndex * this.segmentDurationMs;
      const segEndMs = segStartMs + this.segmentDurationMs;

      const startIdx = this.findCueIndexNearMs(segStartMs);
      let endIdx = startIdx;
      while (
        endIdx < this.targetLines.length &&
        this.targetLines[endIdx].startMs <= segEndMs
      ) {
        endIdx++;
      }

      for (
        let batchStart = startIdx;
        batchStart < endIdx;
        batchStart += SEGMENT_SUB_BATCH_CUES
      ) {
        if (this.stopped) break;
        // Якщо користувач перемотав на іншу годину, перемикаємося на неї
        if (
          this.activeSegmentIndex !== hourSegmentIndex &&
          this.activeSegmentIndex !== hourSegmentIndex - 1
        ) {
          break;
        }
        const batchEnd = Math.min(
          endIdx,
          batchStart + SEGMENT_SUB_BATCH_CUES,
        );
        await this.translateRange(batchStart, batchEnd);
        await new Promise((r) => setTimeout(r, 180));
      }
    } finally {
      this.backgroundRunning = false;
    }
  }
}

const segmentedTranslatorBySubs = new WeakMap<
  ProcessedSubtitles,
  SegmentedSubtitleTranslator
>();

export function getSegmentedTranslatorForSubtitles(
  subs?: ProcessedSubtitles | null,
): SegmentedSubtitleTranslator | null {
  if (!subs) return null;
  return segmentedTranslatorBySubs.get(subs) ?? null;
}

/**
 * Перекладає масив субтитрів на цільову мову.
 * Для довгих відео (> 160 реплік, включно з 24-годинними курсами CS50) автоматично
 * використовує погодинний сегментний переклад із миттєвим стартом!
 */
export async function translateSubtitleLinesFree(
  lines: SubtitleLine[],
  sourceLang: string,
  targetLang: string,
  initialTimeMs = 0,
  segmentDurationMinutes = DEFAULT_SEGMENT_DURATION_MINUTES,
): Promise<{
  lines: SubtitleLine[];
  segmentedTranslator: SegmentedSubtitleTranslator | null;
}> {
  const safeTarget = sanitizeTargetLang(targetLang, "uk");
  const normalizedSource = (sourceLang || "auto").toLowerCase().split(/[-_]/)[0];

  const coalescedSource = coalesceCuesForLipSync(lines);
  if (
    coalescedSource.length === 0 ||
    (normalizedSource !== "auto" && normalizedSource === safeTarget)
  ) {
    return {
      lines: assignMultiVoiceSpeakers(coalescedSource, coalescedSource),
      segmentedTranslator: null,
    };
  }

  // Для коротких та середніх відео (<= 160 реплік) перекладаємо одразу весь масив
  if (coalescedSource.length <= SEGMENTED_PIPELINE_THRESHOLD_CUES) {
    const texts = coalescedSource.map((l) => l.text);
    const translated = await translate(texts, normalizedSource, safeTarget);
    const translatedArr = Array.isArray(translated)
      ? translated
      : [String(translated)];

    const translatedRawLines = coalescedSource.map((line, idx) => ({
      ...line,
      text: (translatedArr[idx] ?? line.text).trim() || line.text,
    }));

    return {
      lines: assignMultiVoiceSpeakers(translatedRawLines, coalescedSource),
      segmentedTranslator: null,
    };
  }

  // Для довгих і наддовгих відео (1..24+ годин, напр. CS50) запускаємо погодинний сегментний конвеєр!
  const initialDiarized = assignMultiVoiceSpeakers(
    coalescedSource.map((l) => ({ ...l })),
    coalescedSource,
  );
  const segmentedTranslator = new SegmentedSubtitleTranslator({
    sourceLines: coalescedSource,
    targetLines: initialDiarized,
    sourceLang: normalizedSource,
    targetLang: safeTarget,
    segmentDurationMinutes,
  });

  await segmentedTranslator.ensureTranslatedAtTimeMs(initialTimeMs);
  return {
    lines: initialDiarized,
    segmentedTranslator,
  };
}

/**
 * Отримує субтитри з поточного відео (YouTube / HTML5 track / Web Speech API),
 * перекладає їх безкоштовним MT (з погодинним сегментуванням для довгих відео 24+ год)
 * та готує для озвучення і віджету субтитрів.
 */
export async function resolveFreeTranslatedSubtitlesForVideo(
  videoHandler: VideoHandler,
  requestLang: string,
  responseLang: string,
): Promise<ProcessedSubtitles | null> {
  const safeTargetLang = sanitizeTargetLang(responseLang, "uk");
  const videoData = videoHandler.videoData;
  if (!videoData) {
    return null;
  }
  const currentTimeMs = Math.max(
    0,
    (videoHandler.video?.currentTime || 0) * 1000,
  );
  const segmentDurationMinutes =
    (
      videoHandler.data as
        | { translationSegmentMinutes?: number }
        | undefined
    )?.translationSegmentMinutes ?? DEFAULT_SEGMENT_DURATION_MINUTES;

  if (videoHandler.site.host === "youtube") {
    try {
      const ytTargetSubs = YoutubeHelper.getSubtitles(safeTargetLang) ?? [];
      const ytOriginalSubs =
        YoutubeHelper.getSubtitles(
          requestLang === "auto" ? "en" : requestLang,
        ) ?? [];
      const allDescriptors: SubtitleDescriptor[] = [
        ...ytTargetSubs,
        ...ytOriginalSubs,
        ...(videoData.subtitles ?? []),
      ];

      const directTargetDescriptor = allDescriptors.find(
        (d) => d?.language?.toLowerCase().split(/[-_]/)[0] === safeTargetLang,
      );
      if (directTargetDescriptor) {
        const fetched = await SubtitlesProcessor.fetchSubtitles(
          directTargetDescriptor,
        );
        if (fetched.subtitles.length > 0) {
          const coalesced = coalesceCuesForLipSync(fetched.subtitles);
          const withSpeakers = assignMultiVoiceSpeakers(coalesced, coalesced);
          return {
            format: "json",
            subtitles: SubtitlesProcessor.processTokens(
              { format: "json", subtitles: withSpeakers },
              { ...directTargetDescriptor, language: safeTargetLang },
            ),
          };
        }
      }

      const sourceDescriptor =
        allDescriptors.find((d) => !d.translatedFromLanguage) ??
        allDescriptors[0];
      if (sourceDescriptor) {
        const fetchedSource =
          await SubtitlesProcessor.fetchSubtitles(sourceDescriptor);
        if (fetchedSource.subtitles.length > 0) {
          const { lines: translatedLines, segmentedTranslator } =
            await translateSubtitleLinesFree(
              fetchedSource.subtitles,
              sourceDescriptor.language || requestLang,
              safeTargetLang,
              currentTimeMs,
              segmentDurationMinutes,
            );
          const processed: ProcessedSubtitles = {
            format: "json",
            subtitles: SubtitlesProcessor.processTokens(
              { format: "json", subtitles: translatedLines },
              {
                ...sourceDescriptor,
                language: safeTargetLang,
                translatedFromLanguage: sourceDescriptor.language,
              },
            ),
          };
          if (segmentedTranslator) {
            segmentedTranslatorBySubs.set(processed, segmentedTranslator);
          }
          return processed;
        }
      }
    } catch (err) {
      logger.warn("[FreeSTT] Failed to resolve YouTube captions:", err);
    }
  }

  const candidateList: SubtitleDescriptor[] = [
    ...(Array.isArray(videoHandler.subtitles) ? videoHandler.subtitles : []),
    ...(Array.isArray(videoData.subtitles) ? videoData.subtitles : []),
  ];

  const chosenDescriptor =
    candidateList.find(
      (d) => d?.language?.toLowerCase().split(/[-_]/)[0] === safeTargetLang,
    ) ?? candidateList[0];

  if (
    chosenDescriptor &&
    !String(chosenDescriptor.url || "").startsWith("vot-free-subs://")
  ) {
    try {
      const fetched =
        await SubtitlesProcessor.fetchSubtitles(chosenDescriptor);
      if (fetched.subtitles.length > 0) {
        const coalesced = coalesceCuesForLipSync(fetched.subtitles);
        if (
          chosenDescriptor.language?.toLowerCase().split(/[-_]/)[0] ===
          safeTargetLang
        ) {
          const lines = assignMultiVoiceSpeakers(coalesced, coalesced);
          return {
            format: "json",
            subtitles: SubtitlesProcessor.processTokens(
              { format: "json", subtitles: lines },
              { ...chosenDescriptor, language: safeTargetLang },
            ),
          };
        }
        const { lines, segmentedTranslator } = await translateSubtitleLinesFree(
          fetched.subtitles,
          chosenDescriptor.language || requestLang,
          safeTargetLang,
          currentTimeMs,
          segmentDurationMinutes,
        );
        const processed: ProcessedSubtitles = {
          format: "json",
          subtitles: SubtitlesProcessor.processTokens(
            { format: "json", subtitles: lines },
            { ...chosenDescriptor, language: safeTargetLang },
          ),
        };
        if (segmentedTranslator) {
          segmentedTranslatorBySubs.set(processed, segmentedTranslator);
        }
        return processed;
      }
    } catch (err) {
      logger.warn("[FreeSTT] Failed to fetch existing subtitle track:", err);
    }
  }

  return null;
}
