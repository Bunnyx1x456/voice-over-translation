import YoutubeHelper from "@vot.js/ext/helpers/youtube";
import type { ResponseLang } from "@vot.js/shared/types/data";
import { translateLines } from "#modules/translateText/service.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { SubtitlesProcessor } from "../../subtitles/processor";
import type {
  ProcessedSubtitles,
  SubtitleDescriptor,
  SubtitleLine,
} from "../../types/subtitles";
import type { VideoHandler } from "../../VideoHandler";
import VOTLocalizedError from "../../VOTLocalizedError";
import {
  cleanupCuesForVoiceOver,
  hasSpeakableText,
  isMusicOnlyText,
} from "./cueCleanup";
import {
  getLiveSpeech,
  LiveSpeechSubtitles,
  registerLiveSpeech,
} from "./liveSpeech";
import { LoadedSound } from "./loadedSound";
import { getSpeechRecognition } from "./speechRecognition";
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

/** На скільки хвилин відео наперед перекладати у фоні */
export const DEFAULT_SEGMENT_DURATION_MINUTES = 15;
/** Розмір стартового вікна реплік для миттєвого запуску озвучки (< 0.8 с) */
export const INSTANT_BOOT_CUES_COUNT = 80;
/** Скільки найближчих реплік мають бути готові, щоб не чекати термінового перекладу */
const READY_LOOKAHEAD_CUES = 15;
/** Розмір фонового під-батчу */
export const SEGMENT_SUB_BATCH_CUES = 100;
/** Поріг кількості реплік, вище якого вмикається сегментний конвеєр */
export const SEGMENTED_PIPELINE_THRESHOLD_CUES = 120;
const BACKGROUND_BATCH_PAUSE_MS = 180;
const RETRY_BASE_DELAY_MS = 2000;
const RETRY_MAX_DELAY_MS = 30_000;
const MAX_REQUIRED_CUE_ATTEMPTS = 4;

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
      // Пауза чи питання ще не означають, що заговорив хтось інший
      (Boolean(explicitName) || hasDialogueMarker);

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
    const resolvedGender: SpeakerGender =
      votes.female > votes.male ? "female" : "male";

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
export function coalesceCuesForLipSync(
  rawLines: SubtitleLine[],
): SubtitleLine[] {
  const lines = cleanupCuesForVoiceOver(rawLines ?? []);
  if (lines.length <= 1) return lines;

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
      !isMusicOnlyText(text) &&
      !isMusicOnlyText(last.text) &&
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
      last.tokens = [
        ...(last.tokens ?? []),
        { text: " ", startMs: line.startMs, durationMs: 0, isWordLike: false },
        ...(line.tokens ?? []),
      ];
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

function stripTurnMarker(text: string): string {
  return text.replace(/^\s*(?:[-–—―]|>>)\s*/u, "").trim() || text;
}

function clampSegmentDurationMs(minutes?: number): number {
  const safeMinutes = Number.isFinite(minutes)
    ? Number(minutes)
    : DEFAULT_SEGMENT_DURATION_MINUTES;
  return Math.min(120, Math.max(5, safeMinutes)) * 60 * 1000;
}

/**
 * Перекладає репліки довгого відео порціями навколо поточної позиції: спершу
 * найближчі, далі у фоні — на `segmentDurationMinutes` наперед.
 *
 * `targetLines` — ті самі об'єкти, які читають плеєр озвучки та віджет
 * субтитрів. Переклад записується в них на місці, тож копіювати їх після
 * створення перекладача не можна: копії назавжди лишаться мовою оригіналу.
 */
export class SegmentedSubtitleTranslator {
  private readonly sourceTexts: string[];
  private readonly targetLines: SubtitleLine[];
  private readonly translatedFlags: Uint8Array;
  private readonly pendingByCue = new Map<number, Promise<void>>();
  private readonly sourceLang: string;
  private readonly descriptor: SubtitleDescriptor;
  private segmentDurationMs: number;
  private playheadIndex = 0;
  private playheadMs = 0;
  private backgroundRunning = false;
  private stopped = false;
  private failedAttempts = 0;
  private retryNotBeforeMs = 0;

  constructor(options: {
    sourceTexts: string[];
    targetLines: SubtitleLine[];
    sourceLang: string;
    descriptor: SubtitleDescriptor;
    segmentDurationMinutes?: number;
  }) {
    this.sourceTexts = options.sourceTexts;
    this.targetLines = options.targetLines;
    this.translatedFlags = Uint8Array.from(options.sourceTexts, (text) =>
      hasSpeakableText(text) ? 0 : 1,
    );
    this.sourceLang = options.sourceLang;
    this.descriptor = options.descriptor;
    this.segmentDurationMs = clampSegmentDurationMs(
      options.segmentDurationMinutes,
    );
  }

  setSegmentDurationMinutes(minutes?: number): void {
    this.segmentDurationMs = clampSegmentDurationMs(minutes);
  }

  /** Зупиняє фоновий переклад до наступного `ensureTranslatedAtTimeMs`. */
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

  private isIdle(index: number): boolean {
    return !this.isCueTranslated(index) && !this.pendingByCue.has(index);
  }

  async translateRange(
    startIndex: number,
    endIndexExclusive: number,
  ): Promise<void> {
    if (Date.now() < this.retryNotBeforeMs) return;
    const indexes: number[] = [];
    const end = Math.min(this.targetLines.length, endIndexExclusive);
    for (let i = Math.max(0, startIndex); i < end; i++) {
      if (this.isIdle(i)) indexes.push(i);
    }
    if (indexes.length === 0) return;

    const batch = this.translateCues(indexes).finally(() => {
      for (const index of indexes) this.pendingByCue.delete(index);
    });
    for (const index of indexes) this.pendingByCue.set(index, batch);
    await batch;
  }

  private async translateCues(indexes: number[]): Promise<void> {
    let translatedCount = 0;
    try {
      const translated = await translateLines(
        indexes.map((index) => this.sourceTexts[index]),
        this.sourceLang,
        this.descriptor.language,
      );
      indexes.forEach((cueIndex, k) => {
        const text = translated[k];
        if (!text) return;
        this.applyTranslation(cueIndex, text);
        translatedCount += 1;
      });
    } catch (err) {
      logger.warn("[SegmentedSTT] Range translation error:", err);
    }

    if (translatedCount > 0) {
      this.failedAttempts = 0;
      return;
    }
    const delayMs = Math.min(
      RETRY_MAX_DELAY_MS,
      RETRY_BASE_DELAY_MS * 2 ** this.failedAttempts,
    );
    this.failedAttempts += 1;
    this.retryNotBeforeMs = Date.now() + delayMs;
    logger.warn(`[SegmentedSTT] Translation failed, retry in ${delayMs} ms`);
  }

  private applyTranslation(cueIndex: number, translatedText: string): void {
    const line = this.targetLines[cueIndex];
    const text = stripTurnMarker(translatedText.trim());
    const [rendered] = SubtitlesProcessor.processTokens(
      {
        format: "json",
        subtitles: [{ ...line, text, metadata: undefined }],
      },
      this.descriptor,
    );
    Object.assign(line, rendered);
    this.translatedFlags[cueIndex] = 1;

    // Уточнюємо стать спікера за перекладеним українським текстом репліки
    const detectedGender = detectGenderFromText(
      `${text} ${this.sourceTexts[cueIndex]}`,
    );
    const currentId = line.speakerId || "male:0:0";
    if (detectedGender && !currentId.startsWith(`${detectedGender}:`)) {
      const globalId = Number.parseInt(currentId.split(":")[2] || "0", 10) || 0;
      line.speakerId = formatSpeakerDescriptor(
        detectedGender,
        globalId % 3,
        globalId,
      );
    }
  }

  /** Перекладає репліку, перечікуючи тимчасові збої; кидає, якщо не вдалося. */
  async requireCueTranslation(index: number): Promise<void> {
    for (let attempt = 0; attempt < MAX_REQUIRED_CUE_ATTEMPTS; attempt++) {
      const waitMs = this.retryNotBeforeMs - Date.now();
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      await this.translateRange(index, index + SEGMENT_SUB_BATCH_CUES);
      await this.pendingByCue.get(index);
      if (this.isCueTranslated(index)) return;
    }
    throw new Error("Machine translation services are unavailable");
  }

  /**
   * Дочікується перекладу реплік навколо `timeMs` і запускає фоновий переклад
   * наперед. Під час паузи після збою повертається одразу, тож після виклику
   * готовність репліки треба перевіряти через `isCueTranslated`.
   */
  async ensureTranslatedAtTimeMs(timeMs: number): Promise<void> {
    if (this.targetLines.length === 0) return;
    this.stopped = false;
    const pivot = this.findCueIndexNearMs(timeMs);
    this.playheadIndex = pivot;
    this.playheadMs = timeMs;

    const lookaheadEnd = Math.min(
      this.targetLines.length,
      pivot + READY_LOOKAHEAD_CUES,
    );
    for (let i = pivot; i < lookaheadEnd; i++) {
      if (this.isIdle(i)) {
        await this.translateRange(pivot, pivot + INSTANT_BOOT_CUES_COUNT);
        break;
      }
    }
    await this.pendingByCue.get(pivot);
    void this.translateAhead();
  }

  private findIdleCueAhead(): number {
    const horizonMs = this.playheadMs + this.segmentDurationMs;
    for (
      let i = this.playheadIndex;
      i < this.targetLines.length && this.targetLines[i].startMs <= horizonMs;
      i++
    ) {
      if (this.isIdle(i)) return i;
    }
    return -1;
  }

  private async translateAhead(): Promise<void> {
    if (this.backgroundRunning) return;
    this.backgroundRunning = true;
    try {
      while (!this.stopped && Date.now() >= this.retryNotBeforeMs) {
        const start = this.findIdleCueAhead();
        if (start === -1) break;
        await this.translateRange(start, start + SEGMENT_SUB_BATCH_CUES);
        await new Promise((r) => setTimeout(r, BACKGROUND_BATCH_PAUSE_MS));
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

const freeSubtitlesOrigin = new WeakMap<ProcessedSubtitles, string>();

function getFreeSubtitlesOrigin(videoId: string, targetLang: string): string {
  return `${videoId}|${sanitizeTargetLang(targetLang, "uk")}`;
}

/**
 * Чи підготував ці субтитри безкоштовний пайплайн саме для цього відео й мови.
 * `videoHandler.activeSubtitles` може містити й доріжку, вибрану в меню (напр.
 * оригінальну англійську), — озвучувати її не можна.
 */
export function isFreeSubtitlesFor(
  subs: ProcessedSubtitles | null | undefined,
  videoId: string,
  targetLang: string,
): subs is ProcessedSubtitles {
  return (
    !!subs &&
    freeSubtitlesOrigin.get(subs) ===
      getFreeSubtitlesOrigin(videoId, targetLang)
  );
}

const followedSubtitles = new WeakSet<ProcessedSubtitles>();

/** Перекладає показані субтитри за ходом відео, навіть коли озвучку вимкнено. */
export function translateSubtitlesDuringPlayback(
  videoHandler: VideoHandler,
  subs: ProcessedSubtitles,
): void {
  const translator = getSegmentedTranslatorForSubtitles(subs);
  const liveSpeech = getLiveSpeech(subs);
  if ((!translator && !liveSpeech) || followedSubtitles.has(subs)) return;
  followedSubtitles.add(subs);

  const video = videoHandler.video;
  const onTimeUpdate = () => {
    if (videoHandler.activeSubtitles !== subs) {
      video.removeEventListener("timeupdate", onTimeUpdate);
      followedSubtitles.delete(subs);
      liveSpeech?.release("captions");
      return;
    }
    void translator?.ensureTranslatedAtTimeMs(video.currentTime * 1000);
  };
  video.addEventListener("timeupdate", onTimeUpdate);
  liveSpeech?.retain("captions");
}

/**
 * Перекладає субтитри на цільову мову. Короткі відео — одразу цілком, довгі
 * (або якщо частина рядків не переклалася) — через SegmentedSubtitleTranslator.
 */
async function translateSubtitleTrack(
  lines: SubtitleLine[],
  source: SubtitleDescriptor,
  requestLang: string,
  targetLang: ResponseLang,
  initialTimeMs: number,
  segmentDurationMinutes: number,
): Promise<ProcessedSubtitles> {
  const sourceLang = (source.language || requestLang || "auto")
    .toLowerCase()
    .split(/[-_]/)[0];
  const cues = coalesceCuesForLipSync(lines);
  const isTranslated = sourceLang !== targetLang;
  const descriptor: SubtitleDescriptor = {
    ...source,
    language: targetLang,
    ...(isTranslated && { translatedFromLanguage: source.language }),
  };
  const finalize = (translatedCues: SubtitleLine[]): ProcessedSubtitles => ({
    format: "json",
    subtitles: SubtitlesProcessor.processTokens(
      {
        format: "json",
        subtitles: assignMultiVoiceSpeakers(translatedCues, cues),
      },
      descriptor,
    ),
  });

  if (!isTranslated || cues.length === 0) return finalize(cues);

  const sourceTexts = cues.map((cue) => cue.text);
  if (cues.length <= SEGMENTED_PIPELINE_THRESHOLD_CUES) {
    const translated = await translateLines(
      sourceTexts,
      sourceLang,
      targetLang,
    );
    if (translated.every((text) => text !== undefined)) {
      return finalize(
        cues.map((cue, i) => ({
          ...cue,
          text: translated[i] ?? cue.text,
          metadata: undefined,
        })),
      );
    }
  }

  // Токени кожної репліки перебудує її переклад; робити це наперед для всієї
  // доріжки означає підвісити сторінку на багатогодинних відео.
  const processed: ProcessedSubtitles = {
    format: "json",
    subtitles: assignMultiVoiceSpeakers(cues, cues),
  };
  const translator = new SegmentedSubtitleTranslator({
    sourceTexts,
    targetLines: processed.subtitles,
    sourceLang,
    descriptor,
    segmentDurationMinutes,
  });
  await translator.ensureTranslatedAtTimeMs(initialTimeMs);
  if (
    !translator.isCueTranslated(translator.findCueIndexNearMs(initialTimeMs))
  ) {
    throw new VOTLocalizedError("requestTranslationFailed");
  }
  segmentedTranslatorBySubs.set(processed, translator);
  return processed;
}

type ResolvedSubtitlesEntry = {
  key: string;
  subtitles: Promise<ProcessedSubtitles | null>;
};

const resolvedSubtitlesByHandler = new WeakMap<
  VideoHandler,
  ResolvedSubtitlesEntry
>();
const liveSpeechByHandler = new WeakMap<
  VideoHandler,
  { key: string; liveSpeech: LiveSpeechSubtitles }
>();

/**
 * Відео без субтитрів: мовлення розпізнає сам браузер під час перегляду.
 * `null`, якщо браузер цього не вміє або сайт захищає звук відео.
 */
function getLiveSpeechSubtitles(
  videoHandler: VideoHandler,
  requestLang: string,
  targetLang: ResponseLang,
  key: string,
): ProcessedSubtitles | null {
  const known = liveSpeechByHandler.get(videoHandler);
  if (known?.key === key) return known.liveSpeech.subtitles;

  const Recognition = getSpeechRecognition();
  if (!Recognition) return null;
  const liveSpeech = new LiveSpeechSubtitles({
    video: videoHandler.video,
    Recognition,
    sourceLang: requestLang,
    targetLang,
    detectGender: detectGenderFromText,
    loadedSound: LoadedSound.of(videoHandler.video),
  });
  if (!liveSpeech.canCapture()) return null;

  liveSpeech.onUpdate = () => videoHandler.subtitlesWidget?.refreshContent();
  liveSpeech.onFailure = () => {
    void videoHandler.stopTranslation().then(() => {
      videoHandler.updateTranslationErrorMsg(
        new VOTLocalizedError("VOTNothingToVoice"),
      );
    });
  };
  registerLiveSpeech(liveSpeech);
  liveSpeechByHandler.set(videoHandler, { key, liveSpeech });
  return liveSpeech.subtitles;
}

/**
 * Отримує субтитри поточного відео, перекладає їх безкоштовним MT та готує для
 * озвучення і віджету субтитрів. Озвучка й віджет отримують той самий об'єкт,
 * тож відео перекладається один раз.
 */
export async function resolveFreeTranslatedSubtitlesForVideo(
  videoHandler: VideoHandler,
  requestLang: string,
  responseLang: string,
): Promise<ProcessedSubtitles | null> {
  const videoId = videoHandler.videoData?.videoId;
  if (!videoId) {
    return null;
  }
  const targetLang = sanitizeTargetLang(responseLang, "uk");
  const origin = getFreeSubtitlesOrigin(videoId, targetLang);
  const key = `${origin}|${requestLang}`;

  let entry = resolvedSubtitlesByHandler.get(videoHandler);
  if (entry?.key !== key) {
    entry = {
      key,
      subtitles: loadFreeTranslatedSubtitles(
        videoHandler,
        requestLang,
        targetLang,
      ),
    };
    resolvedSubtitlesByHandler.set(videoHandler, entry);
  }

  let subtitles: ProcessedSubtitles | null = null;
  try {
    subtitles = await entry.subtitles;
  } finally {
    // Готової доріжки ще немає — наступного разу її треба пошукати знову
    if (!subtitles && resolvedSubtitlesByHandler.get(videoHandler) === entry) {
      resolvedSubtitlesByHandler.delete(videoHandler);
    }
  }
  subtitles ??= getLiveSpeechSubtitles(
    videoHandler,
    requestLang,
    targetLang,
    key,
  );
  if (subtitles) freeSubtitlesOrigin.set(subtitles, origin);
  return subtitles;
}

async function loadFreeTranslatedSubtitles(
  videoHandler: VideoHandler,
  requestLang: string,
  targetLang: ResponseLang,
): Promise<ProcessedSubtitles | null> {
  const isRealTrack = (descriptor: SubtitleDescriptor) =>
    !String(descriptor?.url || "").startsWith("vot-free-subs://");
  const videoSubtitles = (videoHandler.videoData?.subtitles ?? []).filter(
    isRealTrack,
  );
  const isTargetTrack = (descriptor: SubtitleDescriptor) =>
    descriptor?.language?.toLowerCase().split(/[-_]/)[0] === targetLang;

  const translateTrack = async (
    descriptor: SubtitleDescriptor | undefined,
  ): Promise<ProcessedSubtitles | null> => {
    if (!descriptor) return null;
    const fetched = await SubtitlesProcessor.fetchSubtitles(descriptor);
    if (fetched.subtitles.length === 0) return null;
    return await translateSubtitleTrack(
      fetched.subtitles,
      descriptor,
      requestLang,
      targetLang,
      Math.max(0, (videoHandler.video?.currentTime || 0) * 1000),
      videoHandler.data?.translationSegmentMinutes ??
        DEFAULT_SEGMENT_DURATION_MINUTES,
    );
  };

  const youtubeDescriptors: SubtitleDescriptor[] =
    videoHandler.site.host === "youtube"
      ? [
          ...(YoutubeHelper.getSubtitles(targetLang) ?? []),
          ...(YoutubeHelper.getSubtitles(
            requestLang === "auto" ? "en" : requestLang,
          ) ?? []),
          ...videoSubtitles,
        ]
      : [];
  const siteDescriptors: SubtitleDescriptor[] = [
    ...(Array.isArray(videoHandler.subtitles) ? videoHandler.subtitles : []),
    ...videoSubtitles,
  ].filter(isRealTrack);
  const candidates = new Set([
    youtubeDescriptors.find(isTargetTrack),
    youtubeDescriptors.find((d) => !d.translatedFromLanguage) ??
      youtubeDescriptors[0],
    siteDescriptors.find(isTargetTrack) ?? siteDescriptors[0],
  ]);

  let failure: unknown;
  for (const candidate of candidates) {
    try {
      const subtitles = await translateTrack(candidate);
      if (subtitles) return subtitles;
    } catch (err) {
      logger.warn("[FreeSTT] Failed to use a subtitle track:", err);
      failure = err;
    }
  }
  if (failure) throw failure;
  return null;
}
