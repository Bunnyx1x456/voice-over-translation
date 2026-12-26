import type { ResponseLang } from "@vot.js/shared/types/data";
import { translateLines } from "#modules/translateText/service.ts";
import { toErrorMessage } from "#utils/errors.ts";
import logger from "#utils/logger.ts";
import { isAdPlaying } from "#utils/videoAds.ts";
import { captureVideoStream, SpeechAudioTrack } from "#utils/videoAudio.ts";
import { SubtitlesProcessor } from "../../subtitles/processor";
import type {
  ProcessedSubtitles,
  SubtitleDescriptor,
  SubtitleLine,
} from "../../types/subtitles";
import { AheadSpeech, type HeardPhrase } from "./aheadSpeech";
import { hasSpeakableText } from "./cueCleanup";
import { type LoadedSound, SPEECH_SAMPLE_RATE } from "./loadedSound";
import { recognizePhrase } from "./phraseRecognizer";
import {
  FATAL_RECOGNITION_ERRORS,
  type SpeechRecognitionConstructor,
  type SpeechRecognitionLike,
  type SpeechResultEvent,
  toRecognitionLang,
} from "./speechRecognition";
import { type RecognizedResult, SpeechSegmenter } from "./speechSegmenter";
import { formatSpeakerDescriptor, type SpeakerGender } from "./voices";

export type LiveSpeechOwner = "voice" | "captions";

type SourceTiming = { startMs: number; durationMs: number };

/** Після такої тиші фразу вважаємо закінченою. */
const PAUSE_MS = 700;
/** На стільки текст відстає від звуку, з якого його розпізнано. */
const RECOGNITION_LATENCY_MS = 500;
const MIN_CUE_DURATION_MS = 800;
const MAX_FAILED_SESSIONS = 3;
const RESTART_DELAY_MS = 300;
const TRACK_RETRY_MS = 200;
/** Стільки разів чекаємо на звукову доріжку, перш ніж здатися. */
const MAX_TRACK_ATTEMPTS = 40;
/** Розпізнавання вмикаємо трохи завчасно: воно починає слухати не одразу. */
const SESSION_LEAD_MS = 500;
/** Сусідні прослухані проміжки з меншим розривом вважаємо одним. */
const RANGE_GAP_MS = 1500;
/** Довший стрибок часу між подіями — це перемотування, а не відтворення. */
const MAX_PLAYBACK_STEP_MS = 3000;
/** Як часто шукаємо, що ще розпізнати наперед. */
const AHEAD_TICK_MS = 250;
/** Стільки чекаємо, поки сторінка завантажить звук, перш ніж слухати наживо. */
const AHEAD_PATIENCE_MS = 5000;
/** Найдовше, скільки озвучення чекає на перші фрази. */
const READY_TIMEOUT_MS = 12_000;

/** Проміжки відео, у яких мовлення вже розпізнано. */
export class CoveredRanges {
  private ranges: [startMs: number, endMs: number][] = [];

  add(startMs: number, endMs: number): void {
    if (endMs <= startMs) return;
    let start = startMs;
    let end = endMs;
    const separate = this.ranges.filter(([from, to]) => {
      if (to < start - RANGE_GAP_MS || from > end + RANGE_GAP_MS) return true;
      start = Math.min(start, from);
      end = Math.max(end, to);
      return false;
    });
    this.ranges = [...separate, [start, end]];
  }

  includes(timeMs: number): boolean {
    return this.ranges.some(([from, to]) => timeMs >= from && timeMs < to);
  }
}

/**
 * Субтитри, які виникають під час перегляду: звук відео розпізнає сам браузер,
 * а фрази перекладає безкоштовний машинний переклад. Якщо сторінка завантажує
 * звук наперед, його розпізнаємо із запасом і точним часом кожної фрази, інакше
 * слухаємо відео наживо. Плеєр озвучки й віджет
 * читають той самий масив `subtitles.subtitles`, куди додаються нові репліки.
 */
export class LiveSpeechSubtitles {
  readonly subtitles: ProcessedSubtitles = { format: "json", subtitles: [] };
  /** Викликається, коли з'явилися нові репліки або змінився їхній час. */
  onUpdate?: () => void;
  /** Репліку вставлено перед тими, що вже були. */
  onInsert?: () => void;
  /** Браузер не може розпізнавати це відео. */
  onFailure?: () => void;

  private readonly owners = new Set<LiveSpeechOwner>();
  private readonly segmenter: SpeechSegmenter;
  private readonly covered = new CoveredRanges();
  private readonly sourceTimings = new WeakMap<SubtitleLine, SourceTiming>();
  private readonly descriptor: SubtitleDescriptor;
  private readonly audio: SpeechAudioTrack;
  private session: SpeechRecognitionLike | null = null;
  private sessionHeardSpeech = false;
  private failedSessions = 0;
  private missingTrackAttempts = 0;
  private notBeforeMs = 0;
  private pauseTimer: ReturnType<typeof setTimeout> | undefined;
  private phraseStartMs: number | null = null;
  private lastTextMs = 0;
  private lastTimeMs = 0;
  private seekCount = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly ahead: AheadSpeech | null;
  private aheadContext: AudioContext | null = null;
  private aheadTimer: ReturnType<typeof setInterval> | undefined;
  /** Коли звук поточного моменту востаннє вдалося розпізнати наперед. */
  private lastAheadMs = 0;
  private translatingCount = 0;

  constructor(
    private readonly options: {
      video: HTMLVideoElement;
      Recognition: SpeechRecognitionConstructor;
      sourceLang: string;
      targetLang: ResponseLang;
      detectGender: (text: string) => SpeakerGender | null;
      loadedSound?: LoadedSound;
    },
  ) {
    this.audio = new SpeechAudioTrack(options.video);
    this.segmenter = new SpeechSegmenter(options.sourceLang);
    this.descriptor = {
      source: "vot",
      format: "json",
      language: options.targetLang,
      translatedFromLanguage: options.sourceLang,
      url: "",
    };
    const { loadedSound, video, Recognition } = options;
    const lang = toRecognitionLang(options.sourceLang);
    this.ahead = loadedSound
      ? new AheadSpeech({
          sound: loadedSound,
          lang: options.sourceLang,
          getTimeSec: () => video.currentTime,
          getDurationSec: () => video.duration,
          recognize: async (sound, signal) => {
            const context = this.aheadContext;
            return context
              ? await recognizePhrase(
                  { context, Recognition, lang, signal },
                  sound,
                )
              : "";
          },
          onPhrase: (phrase) => void this.addHeardPhrase(phrase),
        })
      : null;
  }

  /** Перевіряє, чи дозволяє сайт читати звук відео (DRM і чужі домени — ні). */
  canCapture(): boolean {
    try {
      return captureVideoStream(this.options.video) !== null;
    } catch (err) {
      logger.warn(
        "[LiveSpeech] The video audio is protected:",
        toErrorMessage(err),
      );
      return false;
    }
  }

  retain(owner: LiveSpeechOwner): void {
    if (this.owners.size === 0) {
      const { video } = this.options;
      video.addEventListener("timeupdate", this.onTimeUpdate);
      video.addEventListener("playing", this.onTimeUpdate);
      video.addEventListener("pause", this.onPause);
      video.addEventListener("ended", this.onPause);
      video.addEventListener("seeking", this.onSeeking);
      video.addEventListener("emptied", this.onEmptied);
      this.failedSessions = 0;
      this.missingTrackAttempts = 0;
      this.lastTimeMs = this.nowMs();
      this.lastAheadMs = Date.now();
      this.ahead?.resume();
      this.aheadTimer = setInterval(() => this.listenAhead(), AHEAD_TICK_MS);
    }
    this.owners.add(owner);
    this.onTimeUpdate();
  }

  release(owner: LiveSpeechOwner): void {
    if (!this.owners.delete(owner) || this.owners.size > 0) return;
    const { video } = this.options;
    video.removeEventListener("timeupdate", this.onTimeUpdate);
    video.removeEventListener("playing", this.onTimeUpdate);
    video.removeEventListener("pause", this.onPause);
    video.removeEventListener("ended", this.onPause);
    video.removeEventListener("seeking", this.onSeeking);
    video.removeEventListener("emptied", this.onEmptied);
    this.abortSession();
    this.audio.release();
    clearInterval(this.aheadTimer);
    this.ahead?.stop();
    this.aheadContext?.close().catch(() => undefined);
    this.aheadContext = null;
  }

  /**
   * Чекає на переклад фрази, яка звучить зараз. Одразу повертається, якщо
   * розпізнавати наперед не можна: наживо запасу однаково не буде.
   */
  async waitUntilReady(signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (
      !signal?.aborted &&
      this.owners.size > 0 &&
      Date.now() < deadline &&
      this.listenAhead() &&
      !(
        this.ahead?.isReady(this.options.video.currentTime) &&
        this.translatingCount === 0
      )
    ) {
      await new Promise((resolve) => setTimeout(resolve, TRACK_RETRY_MS));
    }
  }

  /** `false`, якщо поточний момент треба слухати наживо. */
  private listenAhead(): boolean {
    if (isAdPlaying(this.options.video)) return true;
    if (!this.ahead?.isUsable) return false;
    this.aheadContext ??= new AudioContext({ sampleRate: SPEECH_SAMPLE_RATE });
    if (this.aheadContext.state !== "running") {
      this.aheadContext.resume().catch(() => undefined);
      return false;
    }
    this.ahead.update();
    if (this.ahead.covers(this.options.video.currentTime)) {
      this.lastAheadMs = Date.now();
    }
    return Date.now() - this.lastAheadMs < AHEAD_PATIENCE_MS;
  }

  private async addHeardPhrase({ text, ...time }: HeardPhrase): Promise<void> {
    // Наживо цю фразу вже почули й озвучили
    const isKnown = this.covered.includes(time.startMs + time.durationMs / 2);
    if (isKnown || !hasSpeakableText(text)) return;
    const { sourceLang, targetLang } = this.options;
    this.translatingCount += 1;
    try {
      const [translated] = await translateLines([text], sourceLang, targetLang);
      if (translated) {
        this.makeRoomFor(time.startMs);
        this.appendCue(translated, text, time, true);
      }
    } catch (err) {
      logger.warn("[LiveSpeech] Translation failed:", toErrorMessage(err));
    } finally {
      this.translatingCount -= 1;
    }
  }

  private nowMs(): number {
    return this.options.video.currentTime * 1000;
  }

  private readonly onTimeUpdate = () => {
    const { video } = this.options;
    if (video.paused || video.ended) return;
    const nowMs = this.nowMs();
    const isPlayback =
      nowMs >= this.lastTimeMs &&
      nowMs - this.lastTimeMs <= MAX_PLAYBACK_STEP_MS;

    if (this.listenAhead()) {
      this.session?.stop();
      this.lastTimeMs = nowMs;
      return;
    }
    if (this.session && isPlayback) this.covered.add(this.lastTimeMs, nowMs);
    if (this.covered.includes(nowMs + SESSION_LEAD_MS)) {
      // Далі йде вже розпізнаний проміжок: вдруге озвучувати його не треба
      this.session?.stop();
    } else if (!this.session) {
      this.startSession();
    }
    this.lastTimeMs = nowMs;
  };

  private readonly onPause = () => {
    // stop() ще надішле остаточний текст того, що встигло прозвучати
    this.session?.stop();
  };

  private readonly onSeeking = () => {
    this.abortSession();
    this.seekCount += 1;
    this.lastTimeMs = this.nowMs();
    this.lastAheadMs = Date.now();
    this.ahead?.skipTo(this.options.video.currentTime);
    this.alignCuesWithSource();
  };

  private readonly onEmptied = () => {
    this.abortSession();
    this.audio.release();
  };

  private getAudioTrack(): MediaStreamTrack | null {
    try {
      return this.audio.get();
    } catch (err) {
      logger.warn(
        "[LiveSpeech] The video audio is protected:",
        toErrorMessage(err),
      );
      return null;
    }
  }

  private startSession(): void {
    if (Date.now() < this.notBeforeMs) return;
    const track = this.getAudioTrack();
    if (!track) {
      this.notBeforeMs = Date.now() + TRACK_RETRY_MS;
      this.missingTrackAttempts += 1;
      if (this.missingTrackAttempts >= MAX_TRACK_ATTEMPTS) this.fail();
      return;
    }
    this.missingTrackAttempts = 0;

    const session = new this.options.Recognition();
    session.lang = toRecognitionLang(this.options.sourceLang);
    session.continuous = true;
    session.interimResults = true;
    session.onresult = (event) => {
      if (this.session === session) this.onResult(event);
    };
    session.onerror = ({ error }) => {
      if (this.session === session) this.onError(error);
    };
    session.onend = () => {
      if (this.session === session) this.onSessionEnd();
    };

    this.segmenter.reset();
    this.sessionHeardSpeech = false;
    this.session = session;
    try {
      session.start(track);
    } catch (err) {
      logger.warn("[LiveSpeech] Failed to start:", toErrorMessage(err));
      this.failedSessions += 1;
      this.onSessionEnd();
    }
  }

  private abortSession(): void {
    clearTimeout(this.pauseTimer);
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.abort();
    // Цей проміжок уже позначено прослуханим, тож не губимо його останніх слів
    this.commitPhrases(this.segmenter.flush());
  }

  private onSessionEnd(): void {
    this.session = null;
    this.commitPhrases(this.segmenter.flush());
    this.failedSessions = this.sessionHeardSpeech ? 0 : this.failedSessions;
    this.notBeforeMs =
      Date.now() + RESTART_DELAY_MS * (1 + this.failedSessions);
    if (this.failedSessions >= MAX_FAILED_SESSIONS) this.fail();
  }

  private onError(error: string): void {
    // Тиша та власне переривання — звичайні причини завершити сеанс
    if (error === "no-speech" || error === "aborted") return;
    logger.warn("[LiveSpeech] Recognition error:", error);
    this.failedSessions = FATAL_RECOGNITION_ERRORS.has(error)
      ? MAX_FAILED_SESSIONS
      : this.failedSessions + 1;
  }

  private fail(): void {
    for (const owner of this.owners) this.release(owner);
    this.onFailure?.();
  }

  private onResult(event: SpeechResultEvent): void {
    this.sessionHeardSpeech = true;
    const results = Array.from(
      event.results,
      (result): RecognizedResult => ({
        text: result[0]?.transcript ?? "",
        isFinal: result.isFinal,
      }),
    );
    const phrases = this.segmenter.update(results);
    this.phraseStartMs ??= this.nowMs();
    this.lastTextMs = this.nowMs();
    this.commitPhrases(phrases);

    clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(
      () => this.commitPhrases(this.segmenter.flush()),
      PAUSE_MS,
    );
  }

  private commitPhrases(phrases: string[]): void {
    const spoken = phrases.filter(hasSpeakableText);
    if (spoken.length > 0) {
      const startMs = Math.max(
        0,
        (this.phraseStartMs ?? this.lastTextMs) - RECOGNITION_LATENCY_MS,
      );
      const endMs = Math.max(
        this.lastTextMs,
        startMs + MIN_CUE_DURATION_MS * spoken.length,
      );
      const totalChars = spoken.join("").length;
      let phraseStartMs = startMs;
      for (const phrase of spoken) {
        const durationMs = ((endMs - startMs) * phrase.length) / totalChars;
        this.enqueue(phrase, { startMs: phraseStartMs, durationMs });
        phraseStartMs += durationMs;
      }
    }
    this.phraseStartMs =
      this.segmenter.pendingUnits > 0 ? this.lastTextMs : null;
  }

  /** The time when a phrase was said, not when its translation is shown. */
  getSpokenTime(line: SubtitleLine): SourceTiming | undefined {
    return this.sourceTimings.get(line);
  }

  private enqueue(text: string, source: SourceTiming): void {
    const { seekCount } = this;
    const { sourceLang, targetLang } = this.options;
    const translation = translateLines([text], sourceLang, targetLang).catch(
      (err) => {
        logger.warn("[LiveSpeech] Translation failed:", toErrorMessage(err));
        return [undefined];
      },
    );
    // Переклади йдуть паралельно, але репліки додаємо в порядку мовлення
    this.queue = this.queue.then(async () => {
      const [translated] = await translation;
      if (!translated) return;
      this.appendCue(translated, text, source, seekCount !== this.seekCount);
    });
  }

  /** Час фраз, розпізнаних наперед, точний: вони не зсувають одна одну. */
  private makeRoomFor(startMs: number): void {
    const previous = this.subtitles.subtitles.findLast(
      (line) => line.startMs < startMs,
    );
    if (previous) {
      previous.durationMs = Math.min(
        previous.durationMs,
        startMs - previous.startMs,
      );
    }
  }

  private appendCue(
    text: string,
    sourceText: string,
    source: SourceTiming,
    isPastSeek: boolean,
  ): void {
    const lines = this.subtitles.subtitles;
    const wantedStartMs = isPastSeek
      ? source.startMs
      : Math.max(source.startMs, this.nowMs());
    let index = lines.length;
    while (index > 0 && lines[index - 1].startMs > wantedStartMs) index -= 1;

    const previous = lines[index - 1];
    const startMs = previous
      ? Math.max(wantedStartMs, previous.startMs + previous.durationMs)
      : wantedStartMs;
    const next = lines[index];
    const durationMs = next
      ? Math.max(1, Math.min(source.durationMs, next.startMs - startMs))
      : source.durationMs;

    const [line] = SubtitlesProcessor.processTokens(
      {
        format: "json",
        subtitles: [
          {
            text,
            startMs,
            durationMs,
            speakerId: formatSpeakerDescriptor(
              this.options.detectGender(`${text} ${sourceText}`) ?? "male",
              0,
              0,
            ),
            tokens: [],
          },
        ],
      },
      this.descriptor,
    );
    lines.splice(index, 0, line);
    this.sourceTimings.set(line, source);
    this.onInsert?.();
    this.onUpdate?.();
  }

  /**
   * Під час першого перегляду репліка звучить із затримкою на розпізнавання.
   * Після перемотування її можна поставити саме туди, де говорили.
   */
  private alignCuesWithSource(): void {
    const lines = this.subtitles.subtitles;
    if (lines.length === 0) return;
    for (const line of lines) {
      Object.assign(line, this.sourceTimings.get(line));
    }
    lines.sort((a, b) => a.startMs - b.startMs);
    lines.forEach((line, i) => {
      const nextMs = lines[i + 1]?.startMs ?? Number.POSITIVE_INFINITY;
      line.durationMs = Math.max(
        1,
        Math.min(line.durationMs, nextMs - line.startMs),
      );
    });
    const rendered = SubtitlesProcessor.processTokens(
      {
        ...this.subtitles,
        subtitles: lines.map((line) => ({ ...line, tokens: [] })),
      },
      this.descriptor,
    );
    lines.forEach((line, i) => {
      line.tokens = rendered[i].tokens;
    });
    this.onUpdate?.();
  }
}

const liveSpeechBySubtitles = new WeakMap<
  ProcessedSubtitles,
  LiveSpeechSubtitles
>();

export function registerLiveSpeech(live: LiveSpeechSubtitles): void {
  liveSpeechBySubtitles.set(live.subtitles, live);
}

/** Розпізнавач, який наповнює ці субтитри, або `null` для готової доріжки. */
export function getLiveSpeech(
  subtitles?: ProcessedSubtitles | null,
): LiveSpeechSubtitles | null {
  return subtitles ? (liveSpeechBySubtitles.get(subtitles) ?? null) : null;
}
