import { isChromeWithoutEdgeVoices } from "#utils/edgeBrowser.ts";
import { GM_fetch } from "#utils/gm.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import {
  convertVoice,
  medianPitch,
  type VoiceConversionTarget,
} from "./voiceConversion";
import {
  getGoogleVoiceConversion,
  getMultiSpeakerPitch,
  getSpeakerTimbreProfile,
  getVoiceConfigForTargetLang,
  parseSpeakerDescriptor,
  pickEdgeNeuralVoice,
  type SpeakerGender,
  type VoiceEngine,
} from "./voices";

export interface LipSyncSettingsConfig {
  /** Етап 1: Автоматичне налаштування швидкості TTS без обрізання озвучки */
  ttsAdaptiveSpeed: boolean;
  /** Етап 1: Дозволити прискорення TTS під таймінг репліки */
  ttsSpeedUp: boolean;
  /** Етап 1: Максимальне прискорення TTS у відсотках (100..200, за замовчуванням 130) */
  ttsMaxSpeed: number;
  /** Етап 2 (Fallback 1): Сповільнювати відео під точне накладання TTS, якщо Етапу 1 не вистачило */
  ttsSlowDownVideo: boolean;
  /** Етап 2 (Fallback 1): Мінімальна швидкість відео при сповільненні у відсотках (50..100, за замовчуванням 85) */
  ttsMinVideoSpeed: number;
  /** Етап 3 (Fallback 2): Допустиме відхилення Lip-Sync у два боки (-50..+50, за замовчуванням 0) */
  ttsLipSyncTolerance: number;
}

export const DEFAULT_LIP_SYNC_SETTINGS: LipSyncSettingsConfig = {
  ttsAdaptiveSpeed: true,
  ttsSpeedUp: true,
  ttsMaxSpeed: 130,
  ttsSlowDownVideo: true,
  ttsMinVideoSpeed: 85,
  ttsLipSyncTolerance: 0,
};

export interface LipSyncPlaybackPlan {
  ttsRate: number;
  recommendedVideoRate: number;
  effectiveDurationSec: number;
  /** Який етап каскаду спрацював: 1 = лише швидкість TTS, 2 = + сповільнення відео, 3 = + відхилення Lip-Sync */
  fallbackStage: 1 | 2 | 3;
  /** Ранній старт репліки (мс) при від'ємному допуску Етапу 3 */
  leadInMs: number;
  /** Допустиме запізнення завершення репліки (мс) при додатному допуску Етапу 3 */
  allowedTailMs: number;
}

export interface SpeakCueOptions {
  text: string;
  targetLang: string;
  speakerId: string | number;
  preferEngine: VoiceEngine;
  durationMs: number;
  videoPlaybackRate: number;
  volume: number;
  lipSyncSettings?: Partial<LipSyncSettingsConfig>;
  audioContext?: AudioContext;
  signal?: AbortSignal;
  onStart?: (timingInfo: LipSyncPlaybackPlan) => void;
  onEnd?: () => void;
}

export type ActivePlaybackHandle = {
  stop: () => void;
  setVolume: (volume: number) => void;
};

export type SynthesizedCueAudio = {
  audioBytes: Uint8Array;
  engine: VoiceEngine;
};

const EDGE_TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_CHROMIUM_FULL_VERSION = "155.0.4283.45";
const EDGE_SEC_MS_GEC_VERSION = `1-${EDGE_CHROMIUM_FULL_VERSION}`;
const WIN_EPOCH_OFFSET_SEC = 11644473600;
const GOOGLE_TTS_MAX_CHARS = 175;
/** Longer than `EDGE_WS_TOTAL_TIMEOUT_MS` in the background worker. */
const EXTENSION_TTS_TIMEOUT_MS = 4500;
const MAX_SYNTH_AUDIO_CACHE_ITEMS = 80;

const synthesizedAudioCache = new Map<string, SynthesizedCueAudio>();
const synthesizedAudioInFlight = new Map<
  string,
  Promise<SynthesizedCueAudio | null>
>();
let directPageEdgeWsFailed = false;

function getSynthCacheKey(
  text: string,
  targetLang: string,
  speakerId: string | number,
  preferEngine: VoiceEngine,
): string {
  if (preferEngine === "chrome" || isChromeWithoutEdgeVoices()) {
    // The only Google voice is converted after loading
    return `chrome|${targetLang}|${text.trim()}`;
  }
  const desc = parseSpeakerDescriptor(speakerId);
  return `${preferEngine}|${targetLang}|${desc.gender}:${desc.genderIndex}|${text.trim()}`;
}

function setSynthCache(key: string, value: SynthesizedCueAudio): void {
  synthesizedAudioCache.set(key, value);
  while (synthesizedAudioCache.size > MAX_SYNTH_AUDIO_CACHE_ITEMS) {
    const oldest = synthesizedAudioCache.keys().next().value;
    if (typeof oldest !== "string") break;
    synthesizedAudioCache.delete(oldest);
  }
}

export function normalizeLipSyncSettings(
  raw?: Partial<LipSyncSettingsConfig>,
): LipSyncSettingsConfig {
  return {
    ttsAdaptiveSpeed:
      raw?.ttsAdaptiveSpeed ?? DEFAULT_LIP_SYNC_SETTINGS.ttsAdaptiveSpeed,
    ttsSpeedUp: raw?.ttsSpeedUp ?? DEFAULT_LIP_SYNC_SETTINGS.ttsSpeedUp,
    ttsMaxSpeed: Math.min(
      200,
      Math.max(
        100,
        Number.isFinite(raw?.ttsMaxSpeed)
          ? Number(raw?.ttsMaxSpeed)
          : DEFAULT_LIP_SYNC_SETTINGS.ttsMaxSpeed,
      ),
    ),
    ttsSlowDownVideo:
      raw?.ttsSlowDownVideo ?? DEFAULT_LIP_SYNC_SETTINGS.ttsSlowDownVideo,
    ttsMinVideoSpeed: Math.min(
      100,
      Math.max(
        50,
        Number.isFinite(raw?.ttsMinVideoSpeed)
          ? Number(raw?.ttsMinVideoSpeed)
          : DEFAULT_LIP_SYNC_SETTINGS.ttsMinVideoSpeed,
      ),
    ),
    ttsLipSyncTolerance: Math.min(
      50,
      Math.max(
        -50,
        Number.isFinite(raw?.ttsLipSyncTolerance)
          ? Number(raw?.ttsLipSyncTolerance)
          : DEFAULT_LIP_SYNC_SETTINGS.ttsLipSyncTolerance,
      ),
    ),
  };
}

/**
 * 3-етапний каскадний алгоритм Lip-Sync (Fallback Chain):
 *
 * Етап 1 (Primary — Автоматичне налаштування швидкості TTS):
 *   Намагається вкласти озвучку в точне вікно субтитру (rawSlotSec / baseVideoRate)
 *   виключно за рахунок зміни швидкості TTS у заданих межах (до ttsMaxSpeed).
 *   Якщо цього вистачає -> відео НЕ сповільнюється (recommendedVideoRate = baseVideoRate),
 *   відхилення Lip-Sync = 0 мс (fallbackStage = 1).
 *
 * Етап 2 (Fallback 1 — Сповільнення відео під точне накладання TTS):
 *   Вмикається ТІЛЬКИ якщо Етап 1 досяг межі ttsMaxSpeed, але озвучка все ще довша за слот.
 *   Плавно сповільнює відео до потрібної швидкості в межах [ttsMinVideoSpeed .. 100%].
 *   Якщо сповільнення відео повністю компенсує різницю -> відхилення Lip-Sync = 0 мс (fallbackStage = 2).
 *
 * Етап 3 (Fallback 2 — Допустиме відхилення Lip-Sync - / +):
 *   Вмикається ТІЛЬКИ якщо і Етап 1 (ttsMaxSpeed), і Етап 2 (ttsMinVideoSpeed) вичерпали свої ліміти,
 *   а фраза все ще не поміщається. Застосовує допустиме відхилення (- ранній старт / + пізніше завершення)
 *   без обрізання аудіодоріжки (fallbackStage = 3).
 */
export function computeLipSyncPlaybackPlan(options: {
  naturalAudioDurationSec: number;
  slotDurationMs: number;
  baseVideoPlaybackRate: number;
  lipSyncSettings?: Partial<LipSyncSettingsConfig>;
}): LipSyncPlaybackPlan {
  const cfg = normalizeLipSyncSettings(options.lipSyncSettings);
  const safeBaseVideoRate = Math.min(
    4.0,
    Math.max(
      0.25,
      Number.isFinite(options.baseVideoPlaybackRate) &&
        options.baseVideoPlaybackRate > 0
        ? options.baseVideoPlaybackRate
        : 1.0,
    ),
  );
  const rawSlotSec = Math.max(0.35, options.slotDurationMs / 1000);
  const baseSlotRealTimeSec = rawSlotSec / safeBaseVideoRate;
  const naturalSec = Math.max(0.2, options.naturalAudioDurationSec);

  const maxAllowedMultiplier =
    cfg.ttsSpeedUp || cfg.ttsAdaptiveSpeed
      ? Math.max(1.0, cfg.ttsMaxSpeed / 100)
      : 1.0;

  const requiredMultiplierForExactSlot = naturalSec / baseSlotRealTimeSec;

  // === ЕТАП 1: Автоматичне налаштування швидкості TTS ===
  if (requiredMultiplierForExactSlot <= maxAllowedMultiplier) {
    let stage1Multiplier = 1.0;
    if (requiredMultiplierForExactSlot > 1.0) {
      stage1Multiplier =
        cfg.ttsAdaptiveSpeed || cfg.ttsSpeedUp
          ? requiredMultiplierForExactSlot
          : 1.0;
    } else if (cfg.ttsAdaptiveSpeed && requiredMultiplierForExactSlot < 0.85) {
      stage1Multiplier = Math.max(0.92, requiredMultiplierForExactSlot);
    }

    const ttsRate = Math.min(
      2.5,
      Math.max(0.5, safeBaseVideoRate * stage1Multiplier),
    );
    const effectiveDurationSec = naturalSec / ttsRate;

    // Якщо і ttsAdaptiveSpeed, і ttsSpeedUp вимкнені, але фраза довша за слот — переходимо до Етапу 2
    if (effectiveDurationSec <= baseSlotRealTimeSec + 0.02) {
      return {
        ttsRate: Number(ttsRate.toFixed(3)),
        recommendedVideoRate: Number(safeBaseVideoRate.toFixed(3)),
        effectiveDurationSec: Number(effectiveDurationSec.toFixed(3)),
        fallbackStage: 1,
        leadInMs: 0,
        allowedTailMs: 0,
      };
    }
  }

  // Етап 1 досяг своєї верхньої межі (maxAllowedMultiplier):
  let ttsMultiplier = maxAllowedMultiplier;
  let ttsRate = Math.min(2.5, Math.max(0.5, safeBaseVideoRate * ttsMultiplier));
  let effectiveDurationSec = naturalSec / ttsRate;

  // === ЕТАП 2 (Fallback 1): Сповільнення відео під точне накладання TTS ===
  const minVideoRateRatio = cfg.ttsSlowDownVideo
    ? Math.min(1.0, Math.max(0.5, cfg.ttsMinVideoSpeed / 100))
    : 1.0;
  const minAllowedVideoRate = safeBaseVideoRate * minVideoRateRatio;
  const idealVideoRateForExactMatch = rawSlotSec / effectiveDurationSec;

  if (
    cfg.ttsSlowDownVideo &&
    idealVideoRateForExactMatch >= minAllowedVideoRate
  ) {
    const recommendedVideoRate = Math.min(
      safeBaseVideoRate,
      idealVideoRateForExactMatch,
    );
    return {
      ttsRate: Number(ttsRate.toFixed(3)),
      recommendedVideoRate: Number(recommendedVideoRate.toFixed(3)),
      effectiveDurationSec: Number(effectiveDurationSec.toFixed(3)),
      fallbackStage: 2,
      leadInMs: 0,
      allowedTailMs: 0,
    };
  }

  // === ЕТАП 3 (Fallback 2): Допустиме відхилення Lip-Sync (- / +) ===
  // Обидва попередні етапи вичерпали свої ліміти: TTS = maxAllowedMultiplier, Video = minAllowedVideoRate.
  const recommendedVideoRate = cfg.ttsSlowDownVideo
    ? minAllowedVideoRate
    : safeBaseVideoRate;
  const stretchedVideoSlotSec = rawSlotSec / recommendedVideoRate;
  const residualOverflowSec = Math.max(
    0,
    effectiveDurationSec - stretchedVideoSlotSec,
  );

  const tol = cfg.ttsLipSyncTolerance;
  let leadInMs = 0;
  let allowedTailMs = 0;

  if (tol < 0) {
    // Від'ємне відхилення (-): ранній старт репліки + резервне дотискання швидкості TTS для залишку
    const absRatio = Math.abs(tol) / 100;
    leadInMs = Math.round(
      Math.min(800, residualOverflowSec * 1000 * 0.5, absRatio * 1200),
    );
    const extraSpeedFactor = 1 + absRatio * 0.35;
    const neededExtra =
      naturalSec /
      Math.max(0.25, stretchedVideoSlotSec + leadInMs / 1000) /
      safeBaseVideoRate;
    ttsMultiplier = Math.min(
      maxAllowedMultiplier * extraSpeedFactor,
      Math.max(maxAllowedMultiplier, neededExtra),
    );
    ttsRate = Math.min(2.5, Math.max(0.5, safeBaseVideoRate * ttsMultiplier));
    effectiveDurationSec = naturalSec / ttsRate;
  } else {
    // Додатне відхилення (+) або 0: дозволяємо озвучці плавно завершитися пізніше на величину допуску
    const posRatio = Math.max(0.1, tol / 100);
    allowedTailMs = Math.round(
      Math.min(
        1800,
        Math.max(residualOverflowSec * 1000, rawSlotSec * 1000 * posRatio),
      ),
    );
  }

  return {
    ttsRate: Number(ttsRate.toFixed(3)),
    recommendedVideoRate: Number(recommendedVideoRate.toFixed(3)),
    effectiveDurationSec: Number(effectiveDurationSec.toFixed(3)),
    fallbackStage: 3,
    leadInMs,
    allowedTailMs,
  };
}

export function computeLipSyncSpeechRate(
  text: string,
  durationMs: number,
  videoPlaybackRate: number,
  targetLang: string,
  lipSyncSettings?: Partial<LipSyncSettingsConfig>,
): number {
  const cleanLength = text.replace(/\s+/gu, " ").trim().length;
  const config = getVoiceConfigForTargetLang(targetLang);
  const estimatedDurationSec = Math.max(
    0.35,
    cleanLength / config.charsPerSecond,
  );
  return computeLipSyncPlaybackPlan({
    naturalAudioDurationSec: estimatedDurationSec,
    slotDurationMs: durationMs,
    baseVideoPlaybackRate: videoPlaybackRate,
    lipSyncSettings,
  }).ttsRate;
}

/**
 * Алгоритм WSOLA (Waveform Similarity Overlap-Add) для зміни швидкості аудіо (tempoFactor)
 * БЕЗ спотворення висоти голосу та з можливістю незалежного зсуву висоти тону (pitchSemitones)
 * для чоловічих/жіночих голосів і 3+ спікерів.
 */
export function timeStretchAudioBufferWsola(
  ctx: AudioContext,
  inputBuffer: AudioBuffer,
  tempoFactor: number,
): AudioBuffer {
  const safeTempo = Math.min(2.4, Math.max(0.45, tempoFactor));
  if (Math.abs(safeTempo - 1.0) < 0.025) {
    return inputBuffer;
  }

  const sampleRate = inputBuffer.sampleRate;
  const numChannels = inputBuffer.numberOfChannels;
  const inLength = inputBuffer.length;
  const outLength = Math.max(128, Math.round(inLength / safeTempo));

  const windowSize = Math.max(256, Math.round(sampleRate * 0.024)); // 24 мс вікно Ханна
  const halfWindow = windowSize >> 1;
  const searchRadius = Math.max(32, Math.round(sampleRate * 0.008)); // 8 мс радіус кореляції

  const hann = new Float32Array(windowSize);
  for (let i = 0; i < windowSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (windowSize - 1)));
  }

  const outputBuffer = ctx.createBuffer(numChannels, outLength, sampleRate);

  for (let ch = 0; ch < numChannels; ch++) {
    const inData = inputBuffer.getChannelData(ch);
    const outData = outputBuffer.getChannelData(ch);
    const normData = new Float32Array(outLength);

    let outPos = 0;
    let inPos = 0;

    while (outPos + windowSize < outLength) {
      const expectedInPos = Math.round(outPos * safeTempo);
      let bestOffset = 0;

      if (outPos > 0 && expectedInPos + windowSize + searchRadius < inLength) {
        let bestCorr = -Infinity;
        const minShift = Math.max(-searchRadius, -expectedInPos);
        const maxShift = Math.min(
          searchRadius,
          inLength - windowSize - expectedInPos,
        );
        const step = 4;
        for (let shift = minShift; shift <= maxShift; shift += step) {
          const candStart = expectedInPos + shift;
          let corr = 0;
          for (let k = 0; k < halfWindow; k += 4) {
            corr += outData[outPos + k] * inData[candStart + k];
          }
          if (corr > bestCorr) {
            bestCorr = corr;
            bestOffset = shift;
          }
        }
      }

      inPos = Math.min(
        Math.max(0, expectedInPos + bestOffset),
        Math.max(0, inLength - windowSize),
      );

      for (let i = 0; i < windowSize; i++) {
        const w = hann[i];
        outData[outPos + i] += inData[inPos + i] * w;
        normData[outPos + i] += w;
      }

      outPos += halfWindow;
    }

    for (let i = 0; i < outLength; i++) {
      if (normData[i] > 1e-4) {
        outData[i] /= normData[i];
      } else if (i < inLength) {
        outData[i] = inData[Math.min(inLength - 1, Math.round(i * safeTempo))];
      }
    }
  }

  return outputBuffer;
}

export function base64ToUint8Array(base64: string): Uint8Array | null {
  try {
    const cleaned = base64.replace(/[\r\n\s]/g, "");
    const binary = atob(cleaned);
    if (binary.length <= 64) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function extractMp3BytesFromGoogleBatchExecute(
  rawResponseText: string,
): Uint8Array | null {
  if (!rawResponseText || !rawResponseText.includes("jQ1olc")) {
    return null;
  }

  for (const line of rawResponseText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("[[")) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (
          Array.isArray(entry) &&
          entry[0] === "wrb.fr" &&
          entry[1] === "jQ1olc" &&
          typeof entry[2] === "string"
        ) {
          const inner = JSON.parse(entry[2]);
          if (
            Array.isArray(inner) &&
            typeof inner[0] === "string" &&
            inner[0]
          ) {
            const decoded = base64ToUint8Array(inner[0]);
            if (decoded) return decoded;
          }
        }
      }
    } catch {
      // fallback to regex below
    }
  }

  const regexMatch = /"jQ1olc"\s*,\s*"\[\s*\\"([A-Za-z0-9+/=_\\-]+)\\"/u.exec(
    rawResponseText,
  );
  if (regexMatch?.[1]) {
    const unescaped = regexMatch[1].replaceAll("\\u003d", "=");
    return base64ToUint8Array(unescaped);
  }
  return null;
}

function isEdgeVoice(voice: SpeechSynthesisVoice): boolean {
  const name = (voice.name || "").toLowerCase();
  const uri = (voice.voiceURI || "").toLowerCase();
  return (
    name.includes("microsoft") ||
    name.includes("natural") ||
    uri.includes("microsoft") ||
    uri.includes("edge")
  );
}

function isChromeGoogleVoice(voice: SpeechSynthesisVoice): boolean {
  const name = (voice.name || "").toLowerCase();
  const uri = (voice.voiceURI || "").toLowerCase();
  return (
    name.includes("google") || uri.includes("google") || uri.includes("chrome")
  );
}

const KNOWN_MALE_VOICE_KEYWORDS = [
  "ostap",
  "guy",
  "christopher",
  "eric",
  "marek",
  "conrad",
  "killian",
  "henri",
  "alain",
  "alvaro",
  "diego",
  "antonio",
  "antonin",
  "lukas",
  "borislav",
  "emil",
  "tamas",
  "maarten",
  "mattias",
  "jeppe",
  "harri",
  "finn",
  "nestoras",
  "ahmet",
  "yunxi",
  "keita",
  "injoon",
  "hamed",
  "daulet",
  "madhur",
  "ardi",
  "namminh",
  "niwat",
  "avri",
  "male",
  "david",
  "mark",
  "george",
  "daniel",
  "james",
  "richard",
  "pavel",
  "stefan",
  "anatol",
];

const KNOWN_FEMALE_VOICE_KEYWORDS = [
  "polina",
  "aria",
  "jenny",
  "michelle",
  "zofia",
  "katja",
  "amala",
  "denise",
  "eloise",
  "elvira",
  "elsa",
  "isabella",
  "francisca",
  "vlasta",
  "viktoria",
  "kalina",
  "alina",
  "noemi",
  "colette",
  "sofie",
  "christel",
  "noora",
  "pernille",
  "athina",
  "emel",
  "xiaoxiao",
  "nanami",
  "sunhi",
  "zariyah",
  "aigul",
  "swara",
  "gadis",
  "hoaimy",
  "premwadee",
  "hila",
  "female",
  "zira",
  "hazel",
  "susan",
  "helena",
  "irina",
  "natalia",
  "lesya",
];

export function detectWebSpeechVoiceGender(
  voice: SpeechSynthesisVoice,
): SpeakerGender | null {
  const label = `${voice.name || ""} ${voice.voiceURI || ""}`.toLowerCase();
  if (KNOWN_FEMALE_VOICE_KEYWORDS.some((kw) => label.includes(kw))) {
    return "female";
  }
  if (KNOWN_MALE_VOICE_KEYWORDS.some((kw) => label.includes(kw))) {
    return "male";
  }
  return null;
}

export function pickGenderMatchedWebSpeechVoice(
  pool: SpeechSynthesisVoice[],
  speakerId: string | number,
): SpeechSynthesisVoice {
  const desc = parseSpeakerDescriptor(speakerId);
  const genderMatched = pool.filter(
    (v) => detectWebSpeechVoiceGender(v) === desc.gender,
  );
  if (genderMatched.length > 0) {
    return genderMatched[desc.genderIndex % genderMatched.length];
  }
  return pool[desc.globalId % pool.length];
}

function voiceMatchesLang(
  voice: SpeechSynthesisVoice,
  targetLang: string,
): boolean {
  const safeLang = sanitizeTargetLang(targetLang, "uk").toLowerCase();
  const voiceLang = (voice.lang || "").toLowerCase().replace("_", "-");
  if (!voiceLang || voiceLang.startsWith("ru")) {
    return false;
  }
  return voiceLang === safeLang || voiceLang.startsWith(`${safeLang}-`);
}

let cachedWebSpeechVoices: SpeechSynthesisVoice[] = [];
let voicesLoadedPromise: Promise<SpeechSynthesisVoice[]> | null = null;

export async function ensureWebSpeechVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof globalThis.speechSynthesis === "undefined") {
    return [];
  }

  const immediate = globalThis.speechSynthesis.getVoices();
  if (immediate.length > 0) {
    cachedWebSpeechVoices = immediate.filter(
      (v) => !(v.lang || "").toLowerCase().startsWith("ru"),
    );
    return cachedWebSpeechVoices;
  }

  if (voicesLoadedPromise) {
    return voicesLoadedPromise;
  }

  voicesLoadedPromise = new Promise<SpeechSynthesisVoice[]>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      const list = globalThis.speechSynthesis?.getVoices?.() ?? [];
      cachedWebSpeechVoices = list.filter(
        (v) => !(v.lang || "").toLowerCase().startsWith("ru"),
      );
      resolve(cachedWebSpeechVoices);
    };

    try {
      globalThis.speechSynthesis.addEventListener("voiceschanged", finish, {
        once: true,
      });
    } catch {
      // ignore
    }

    setTimeout(finish, 450);
  });

  return voicesLoadedPromise;
}

export async function hasNativeWebSpeechVoiceForLang(
  targetLang: string,
): Promise<boolean> {
  const voices = await ensureWebSpeechVoices();
  const safeLang = sanitizeTargetLang(targetLang, "uk");
  return voices.some((v) => voiceMatchesLang(v, safeLang));
}

export function selectWebSpeechVoicePool(
  voices: SpeechSynthesisVoice[],
  targetLang: string,
  preferEngine: VoiceEngine,
): {
  primaryPool: SpeechSynthesisVoice[];
  fallbackPool: SpeechSynthesisVoice[];
} {
  const matching = voices.filter((v) => voiceMatchesLang(v, targetLang));
  const edgeVoices = matching.filter(isEdgeVoice).sort((a, b) => {
    const aNat = a.name.toLowerCase().includes("natural") ? 0 : 1;
    const bNat = b.name.toLowerCase().includes("natural") ? 0 : 1;
    return aNat - bNat;
  });
  const chromeVoices = matching.filter(isChromeGoogleVoice);
  const otherVoices = matching.filter(
    (v) => !isEdgeVoice(v) && !isChromeGoogleVoice(v),
  );

  if (preferEngine === "edge") {
    const primaryPool =
      edgeVoices.length > 0
        ? edgeVoices
        : chromeVoices.length > 0
          ? chromeVoices
          : otherVoices;
    const fallbackPool =
      edgeVoices.length > 0 && chromeVoices.length > 0
        ? chromeVoices
        : otherVoices.length > 0
          ? otherVoices
          : primaryPool;
    return { primaryPool, fallbackPool };
  }

  const primaryPool =
    chromeVoices.length > 0
      ? chromeVoices
      : edgeVoices.length > 0
        ? edgeVoices
        : otherVoices;
  const fallbackPool =
    chromeVoices.length > 0 && edgeVoices.length > 0
      ? edgeVoices
      : otherVoices.length > 0
        ? otherVoices
        : primaryPool;
  return { primaryPool, fallbackPool };
}

async function generateEdgeSecMsGec(): Promise<string> {
  let ticks = Math.floor(Date.now() / 1000) + WIN_EPOCH_OFFSET_SEC;
  ticks -= ticks % 300;
  const ticksIn100Ns = (ticks * 1e7).toFixed(0);
  const strToHash = `${ticksIn100Ns}${EDGE_TRUSTED_CLIENT_TOKEN}`;
  const encoder = new TextEncoder();
  const data = encoder.encode(strToHash);
  const hashBuffer = await globalThis.crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function escapeSsml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function splitTextIntoTtsChunks(
  text: string,
  maxChars = GOOGLE_TTS_MAX_CHARS,
): string[] {
  const cleaned = String(text || "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const chunks: string[] = [];
  let remaining = cleaned;

  while (remaining.length > maxChars) {
    let splitIdx = -1;
    const slice = remaining.slice(0, maxChars + 1);

    for (let i = slice.length - 1; i >= Math.floor(maxChars * 0.45); i--) {
      if (
        /[.!?…]/u.test(slice[i]) &&
        (i + 1 === slice.length || slice[i + 1] === " ")
      ) {
        splitIdx = i + 1;
        break;
      }
    }

    if (splitIdx === -1) {
      for (let i = slice.length - 1; i >= Math.floor(maxChars * 0.45); i--) {
        if (
          /[,;:—–-]/u.test(slice[i]) &&
          (i + 1 === slice.length || slice[i + 1] === " ")
        ) {
          splitIdx = i + 1;
          break;
        }
      }
    }

    if (splitIdx === -1) {
      splitIdx = slice.lastIndexOf(" ");
    }

    if (splitIdx <= 0) {
      splitIdx = maxChars;
    }

    const part = remaining.slice(0, splitIdx).trim();
    if (part) chunks.push(part);
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

async function requestExtensionBackgroundTts(
  payload: {
    engine: "edge" | "chrome";
    text: string;
    targetLang: string;
    speakerId: string | number;
    speechRate: number;
  },
  signal?: AbortSignal,
): Promise<SynthesizedCueAudio | null> {
  if (
    typeof globalThis.window === "undefined" ||
    typeof globalThis.CustomEvent === "undefined"
  ) {
    return null;
  }

  const hasBridge =
    (globalThis as Record<string, unknown>).__VOT_EXT_BG_BRIDGE__ === true;
  if (!hasBridge) {
    return null;
  }

  const reqId = `vot_tts_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  return await new Promise<SynthesizedCueAudio | null>((resolve) => {
    let settled = false;
    const finish = (audio: SynthesizedCueAudio | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      globalThis.window.removeEventListener(
        "vot-ext-tts-response",
        onResponse as EventListener,
      );
      resolve(audio);
    };

    const onResponse = (event: Event) => {
      const detail = (event as CustomEvent)?.detail;
      if (!detail || detail.reqId !== reqId) return;
      if (detail.ok && typeof detail.base64 === "string" && detail.base64) {
        const audioBytes = base64ToUint8Array(detail.base64);
        // The worker may have replaced a missing Edge voice with the Google one
        const engine: VoiceEngine =
          detail.engine === "chrome" ? "chrome" : payload.engine;
        finish(audioBytes && { audioBytes, engine });
        return;
      }
      finish(null);
    };

    const timer = setTimeout(() => finish(null), EXTENSION_TTS_TIMEOUT_MS);
    signal?.addEventListener("abort", () => finish(null), { once: true });

    globalThis.window.addEventListener(
      "vot-ext-tts-response",
      onResponse as EventListener,
    );
    globalThis.window.dispatchEvent(
      new CustomEvent("vot-ext-tts-request", {
        detail: { reqId, ...payload },
      }),
    );
  });
}

export async function synthesizeEdgeNeuralAudio(
  text: string,
  targetLang: string,
  speakerId: string | number = 0,
  speechRate = 1.0,
  signal?: AbortSignal,
): Promise<SynthesizedCueAudio | null> {
  if (!text.trim()) {
    return null;
  }

  const safeLang = sanitizeTargetLang(targetLang, "uk");

  const extensionAudio = await requestExtensionBackgroundTts(
    {
      engine: "edge",
      text,
      targetLang: safeLang,
      speakerId,
      speechRate,
    },
    signal,
  );
  if (extensionAudio) {
    return extensionAudio;
  }

  if (
    directPageEdgeWsFailed ||
    isChromeWithoutEdgeVoices() ||
    typeof WebSocket === "undefined"
  ) {
    return null;
  }

  const audioBytes = await synthesizeEdgeNeuralAudioInPage(
    text,
    safeLang,
    speakerId,
    speechRate,
    signal,
  );
  return audioBytes && { audioBytes, engine: "edge" };
}

async function synthesizeEdgeNeuralAudioInPage(
  text: string,
  safeLang: string,
  speakerId: string | number,
  speechRate: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const config = getVoiceConfigForTargetLang(safeLang);
  const voiceName = pickEdgeNeuralVoice(safeLang, speakerId);
  const desc = parseSpeakerDescriptor(speakerId);
  const pitchOffsetsHz = ["+0Hz", "+14Hz", "-14Hz", "+7Hz"];
  const pitchStr = pitchOffsetsHz[desc.genderIndex % pitchOffsetsHz.length];
  const ratePercent = Math.round(
    (Math.min(1.5, Math.max(0.75, speechRate)) - 1) * 100,
  );
  const rateStr = ratePercent >= 0 ? `+${ratePercent}%` : `${ratePercent}%`;
  const requestId = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID().replaceAll("-", "")
    : `${Date.now()}abcdef123456`;

  try {
    const secMsGec = await generateEdgeSecMsGec();
    const wsUrl =
      `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1` +
      `?Ocp-Apim-Subscription-Key=${EDGE_TRUSTED_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${secMsGec}` +
      `&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}` +
      `&ConnectionId=${requestId}`;

    return await new Promise<Uint8Array | null>((resolve) => {
      const audioChunks: Uint8Array[] = [];
      let settled = false;

      const ws = new WebSocket(wsUrl);
      ws.binaryType = "arraybuffer";

      const finish = (result: Uint8Array | null, markBlocked = false) => {
        if (settled) return;
        settled = true;
        if (markBlocked && !result) {
          directPageEdgeWsFailed = true;
        }
        clearTimeout(timeoutId);
        try {
          ws.close();
        } catch {
          // ignore
        }
        resolve(result);
      };

      const timeoutId = setTimeout(() => finish(null, true), 1500);
      signal?.addEventListener("abort", () => finish(null, false), {
        once: true,
      });

      ws.onopen = () => {
        const configHeader =
          `X-Timestamp:${new Date().toUTCString()}\r\n` +
          `Content-Type:application/json; charset=utf-8\r\n` +
          `Path:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {
                    sentenceBoundaryEnabled: "false",
                    wordBoundaryEnabled: "false",
                  },
                  outputFormat: "audio-24khz-48kbitrate-mono-mp3",
                },
              },
            },
          });
        ws.send(configHeader);

        const ssml =
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${config.bcp47}'>` +
          `<voice name='${voiceName}'>` +
          `<prosody pitch='${pitchStr}' rate='${rateStr}' volume='+0%'>` +
          `${escapeSsml(text)}` +
          `</prosody></voice></speak>`;

        const ssmlMessage =
          `X-RequestId:${requestId}\r\n` +
          `Content-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${new Date().toUTCString()}Z\r\n` +
          `Path:ssml\r\n\r\n` +
          ssml;
        ws.send(ssmlMessage);
      };

      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          if (event.data.includes("Path:turn.end")) {
            if (audioChunks.length === 0) {
              finish(null, true);
              return;
            }
            const totalLen = audioChunks.reduce(
              (acc, c) => acc + c.byteLength,
              0,
            );
            const merged = new Uint8Array(totalLen);
            let offset = 0;
            for (const chunk of audioChunks) {
              merged.set(chunk, offset);
              offset += chunk.byteLength;
            }
            finish(merged, false);
          }
        } else if (event.data instanceof ArrayBuffer) {
          const view = new DataView(event.data);
          if (event.data.byteLength < 2) return;
          const headerLen = view.getUint16(0, false);
          const audioOffset = 2 + headerLen;
          if (event.data.byteLength > audioOffset) {
            const headerText = new TextDecoder().decode(
              new Uint8Array(event.data, 2, headerLen),
            );
            if (headerText.includes("Path:audio")) {
              audioChunks.push(new Uint8Array(event.data.slice(audioOffset)));
            }
          }
        }
      };

      ws.onerror = () => finish(null, true);
      ws.onclose = () => {
        if (!settled) {
          finish(
            audioChunks.length > 0 ? audioChunks[0] : null,
            audioChunks.length === 0,
          );
        }
      };
    });
  } catch (err) {
    directPageEdgeWsFailed = true;
    logger.warn("[FreeTTS] Edge neural WebSocket fallback error:", err);
    return null;
  }
}

async function fetchGoogleBatchExecuteTtsChunk(
  chunkText: string,
  safeLang: string,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  try {
    const rpcUrl =
      "https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=jQ1olc&bl=boq_translate-webserver_20240115.08_p0&hl=uk&soc-app=1&soc-platform=1&soc-device=1&_reqid=106543&rt=c";
    const rpcPayload = [
      [
        [
          "jQ1olc",
          JSON.stringify([chunkText, safeLang, null, "null"]),
          null,
          "generic",
        ],
      ],
    ];
    const body = `f.req=${encodeURIComponent(JSON.stringify(rpcPayload))}&`;
    const res = await GM_fetch(rpcUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body,
      timeout: 4500,
      signal,
      forceGmXhr: true,
    });
    if (!res.ok) return null;
    const text = await res.text();
    return extractMp3BytesFromGoogleBatchExecute(text);
  } catch {
    return null;
  }
}

async function fetchSingleChromeGoogleTtsChunk(
  chunkText: string,
  safeLang: string,
  speakerId: string | number = 0,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const extensionAudio = await requestExtensionBackgroundTts(
    {
      engine: "chrome",
      text: chunkText,
      targetLang: safeLang,
      speakerId,
      speechRate: 1.0,
    },
    signal,
  );
  if (extensionAudio) {
    return extensionAudio.audioBytes;
  }

  const batchBytes = await fetchGoogleBatchExecuteTtsChunk(
    chunkText,
    safeLang,
    signal,
  );
  if (batchBytes) {
    return batchBytes;
  }

  const urls = [
    `https://translate.google.com/translate_tts?${new URLSearchParams({
      ie: "UTF-8",
      q: chunkText,
      tl: safeLang,
      total: "1",
      idx: "0",
      textlen: String(chunkText.length),
      client: "tw-ob",
      prev: "input",
      ttsspeed: "1",
    }).toString()}`,
    `https://translate.google.com/translate_tts?${new URLSearchParams({
      ie: "UTF-8",
      tl: safeLang,
      client: "gtx",
      q: chunkText,
    }).toString()}`,
    `https://clients5.google.com/translate_tts?${new URLSearchParams({
      ie: "UTF-8",
      client: "dict-chrome-ex",
      tl: safeLang,
      q: chunkText,
    }).toString()}`,
  ];

  for (const url of urls) {
    try {
      const res = await GM_fetch(url, {
        timeout: 4500,
        signal,
        forceGmXhr: true,
      });
      if (!res.ok) continue;
      const buf = await res.arrayBuffer();
      if (buf.byteLength > 64) {
        return new Uint8Array(buf);
      }
    } catch {
      // спробуємо наступний URL
    }
  }
  return null;
}

export async function synthesizeChromeGoogleAudio(
  text: string,
  targetLang: string,
  speakerId: string | number = 0,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (!text.trim()) return null;
  const safeLang = sanitizeTargetLang(targetLang, "uk");
  const chunks = splitTextIntoTtsChunks(text, GOOGLE_TTS_MAX_CHARS);
  if (!chunks.length) return null;

  try {
    const buffers = await Promise.all(
      chunks.map((chunk) =>
        fetchSingleChromeGoogleTtsChunk(chunk, safeLang, speakerId, signal),
      ),
    );
    const validBuffers = buffers.filter((b): b is Uint8Array => b !== null);
    if (validBuffers.length === 0) return null;

    if (validBuffers.length === 1) {
      return validBuffers[0];
    }

    const totalLength = validBuffers.reduce((sum, b) => sum + b.byteLength, 0);
    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const buf of validBuffers) {
      merged.set(buf, offset);
      offset += buf.byteLength;
    }
    return merged;
  } catch {
    return null;
  }
}

export async function synthesizeCueAudioWithBidirectionalFallback(
  text: string,
  targetLang: string,
  speakerId: string | number,
  preferEngine: VoiceEngine,
  speechRate = 1.0,
  signal?: AbortSignal,
): Promise<SynthesizedCueAudio | null> {
  const safeLang = sanitizeTargetLang(targetLang, "uk");
  const cacheKey = getSynthCacheKey(text, safeLang, speakerId, preferEngine);
  const cached = synthesizedAudioCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const inflight = synthesizedAudioInFlight.get(cacheKey);
  if (inflight && !signal) {
    return await inflight;
  }

  const synthesizeEdge = () =>
    synthesizeEdgeNeuralAudio(text, safeLang, speakerId, 1.0, signal);
  const synthesizeGoogle = async (): Promise<SynthesizedCueAudio | null> => {
    const audioBytes = await synthesizeChromeGoogleAudio(
      text,
      safeLang,
      speakerId,
      signal,
    );
    return audioBytes && { audioBytes, engine: "chrome" };
  };
  const task = (async () => {
    const prefersEdge = preferEngine === "edge" && !isChromeWithoutEdgeVoices();
    const audio =
      (prefersEdge ? await synthesizeEdge() : null) ??
      (await synthesizeGoogle()) ??
      (await synthesizeEdge());
    if (audio) setSynthCache(cacheKey, audio);
    return audio;
  })();

  if (!signal) {
    synthesizedAudioInFlight.set(cacheKey, task);
  }
  try {
    return await task;
  } finally {
    if (synthesizedAudioInFlight.get(cacheKey) === task) {
      synthesizedAudioInFlight.delete(cacheKey);
    }
  }
}

export function prefetchCueAudio(
  text: string,
  targetLang: string,
  speakerId: string | number,
  preferEngine: VoiceEngine,
): void {
  if (!text.trim()) return;
  const safeLang = sanitizeTargetLang(targetLang, "uk");
  const cacheKey = getSynthCacheKey(text, safeLang, speakerId, preferEngine);
  if (
    synthesizedAudioCache.has(cacheKey) ||
    synthesizedAudioInFlight.has(cacheKey)
  ) {
    return;
  }
  void synthesizeCueAudioWithBidirectionalFallback(
    text,
    safeLang,
    speakerId,
    preferEngine,
    1.0,
  ).catch(() => undefined);
}

let sharedTtsAudioContext: AudioContext | null = null;
let unlockListenersInstalled = false;

function installAudioContextUnlockListeners(): void {
  if (unlockListenersInstalled || typeof document === "undefined") return;
  unlockListenersInstalled = true;
  const unlock = () => {
    if (sharedTtsAudioContext && sharedTtsAudioContext.state === "suspended") {
      sharedTtsAudioContext.resume().catch(() => undefined);
    }
  };
  document.addEventListener("pointerdown", unlock, {
    capture: true,
    passive: true,
  });
  document.addEventListener("click", unlock, { capture: true, passive: true });
  document.addEventListener("keydown", unlock, {
    capture: true,
    passive: true,
  });
}

export function unlockFreeTtsAudioContext(provided?: AudioContext): void {
  installAudioContextUnlockListeners();
  const ctx = getOrCreateTtsAudioContext(provided);
  if (ctx && ctx.state === "suspended") {
    ctx.resume().catch(() => undefined);
  }
}

function getOrCreateTtsAudioContext(
  provided?: AudioContext,
): AudioContext | null {
  installAudioContextUnlockListeners();
  if (provided && provided.state !== "closed") {
    if (provided.state === "running" || !sharedTtsAudioContext) {
      sharedTtsAudioContext = provided;
    }
  }
  if (sharedTtsAudioContext && sharedTtsAudioContext.state !== "closed") {
    return sharedTtsAudioContext;
  }
  const AudioCtx =
    globalThis.AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    sharedTtsAudioContext = new AudioCtx();
    return sharedTtsAudioContext;
  } catch {
    return null;
  }
}

/** Speech needs no more, and fewer samples are faster to work with. */
const MAX_CONVERSION_SAMPLE_RATE = 48_000;
/** The pitch of the only voice that Google has for a language. */
const googleVoiceHz = new Map<string, number>();

function getGoogleVoiceHz(lang: string, audio: AudioBuffer): number | null {
  const known = googleVoiceHz.get(lang);
  if (known) return known;
  const hz = medianPitch(audio.getChannelData(0), audio.sampleRate);
  if (hz) googleVoiceHz.set(lang, hz);
  return hz;
}

/**
 * Keeps the sample rate of the output: Chrome joins samples of a lower rate
 * with straight lines, and "s" and "sh" get a metallic ring.
 */
async function decodeForConversion(
  ctx: AudioContext,
  bytes: ArrayBuffer,
): Promise<AudioBuffer> {
  if (ctx.sampleRate <= MAX_CONVERSION_SAMPLE_RATE) {
    return await ctx.decodeAudioData(bytes);
  }
  return await new OfflineAudioContext(
    1,
    1,
    MAX_CONVERSION_SAMPLE_RATE,
  ).decodeAudioData(bytes);
}

function convertAudioBuffer(
  ctx: AudioContext,
  audio: AudioBuffer,
  target: VoiceConversionTarget,
  tempo: number,
): AudioBuffer {
  const samples = convertVoice(
    audio.getChannelData(0),
    audio.sampleRate,
    target,
    tempo,
  );
  const result = ctx.createBuffer(1, samples.length, audio.sampleRate);
  result.getChannelData(0).set(samples);
  return result;
}

async function playAudioBytesWithWebAudioOrElement(
  audioBytes: Uint8Array,
  engine: VoiceEngine,
  targetLang: string,
  durationMs: number,
  videoPlaybackRate: number,
  lipSyncSettings: Partial<LipSyncSettingsConfig> | undefined,
  estimatedDurationSec: number,
  speakerId: string | number,
  volume: number,
  audioContext: AudioContext | undefined,
  signal: AbortSignal | undefined,
  activePlaybackRef: { current: ActivePlaybackHandle | null } | undefined,
  onStart?: (timingInfo: LipSyncPlaybackPlan) => void,
  onEnd?: () => void,
): Promise<boolean> {
  const timbre = getSpeakerTimbreProfile(speakerId, engine);
  const ctx = getOrCreateTtsAudioContext(audioContext);
  if (ctx) {
    try {
      if (ctx.state === "suspended") {
        await Promise.race([
          ctx.resume().catch(() => undefined),
          new Promise((r) => setTimeout(r, 180)),
        ]);
      }
      if (ctx.state === "running") {
        const copyBuffer = new ArrayBuffer(audioBytes.byteLength);
        new Uint8Array(copyBuffer).set(audioBytes);
        const decodedBuffer = await (engine === "chrome"
          ? decodeForConversion(ctx, copyBuffer)
          : ctx.decodeAudioData(copyBuffer));
        if (signal?.aborted) return false;

        const exactPlan = computeLipSyncPlaybackPlan({
          naturalAudioDurationSec:
            decodedBuffer.duration || estimatedDurationSec,
          slotDurationMs: durationMs,
          baseVideoPlaybackRate: videoPlaybackRate,
          lipSyncSettings,
        });

        const conversion =
          engine === "chrome"
            ? getGoogleVoiceConversion(
                speakerId,
                getGoogleVoiceHz(targetLang, decodedBuffer),
              )
            : null;
        // Без зміни статі досить зсунути висоту тону (pitchRatio), а WSOLA
        // повертає тривалість до exactPlan.ttsRate
        const pitchRatio = conversion ? 1 : 2 ** (timbre.pitchSemitones / 12);
        const processedBuffer = conversion
          ? convertAudioBuffer(
              ctx,
              decodedBuffer,
              conversion,
              exactPlan.ttsRate,
            )
          : timeStretchAudioBufferWsola(
              ctx,
              decodedBuffer,
              exactPlan.ttsRate / pitchRatio,
            );

        return await new Promise<boolean>((resolve) => {
          const source = ctx.createBufferSource();
          const eqFilter = ctx.createBiquadFilter();
          const gainNode = ctx.createGain();

          source.buffer = processedBuffer;
          source.playbackRate.value = pitchRatio;

          eqFilter.type = timbre.eqType;
          eqFilter.frequency.value = timbre.eqFrequencyHz;
          eqFilter.gain.value = conversion ? 0 : timbre.eqGainDb;

          gainNode.gain.value = Math.min(9, Math.max(0, volume));
          source.connect(eqFilter);
          eqFilter.connect(gainNode);
          gainNode.connect(ctx.destination);

          let settled = false;
          const cleanup = (ok: boolean) => {
            if (settled) return;
            settled = true;
            try {
              source.disconnect();
              eqFilter.disconnect();
              gainNode.disconnect();
            } catch {
              // ignore
            }
            if (activePlaybackRef?.current?.stop === stopFn) {
              activePlaybackRef.current = null;
            }
            onEnd?.();
            resolve(ok);
          };

          const stopFn = () => {
            try {
              source.stop();
            } catch {
              // ignore
            }
            cleanup(false);
          };

          if (activePlaybackRef) {
            activePlaybackRef.current = {
              stop: stopFn,
              setVolume: (nextVol: number) => {
                gainNode.gain.value = Math.min(9, Math.max(0, nextVol));
              },
            };
          }

          signal?.addEventListener("abort", stopFn, { once: true });
          source.onended = () => cleanup(true);

          onStart?.(exactPlan);
          source.start(0);
        });
      }
    } catch (err) {
      logger.warn(
        "[FreeTTS] WebAudio decode failed, falling back to Audio element:",
        err,
      );
    }
  }

  const fallbackPlan = computeLipSyncPlaybackPlan({
    naturalAudioDurationSec: estimatedDurationSec,
    slotDurationMs: durationMs,
    baseVideoPlaybackRate: videoPlaybackRate,
    lipSyncSettings,
  });

  return await new Promise<boolean>((resolve) => {
    const dataUrl = `data:audio/mpeg;base64,${uint8ArrayToBase64(audioBytes)}`;
    const audio = new Audio(dataUrl);
    audio.volume = Math.min(1, Math.max(0, volume));
    audio.preservesPitch = true;
    audio.playbackRate = fallbackPlan.ttsRate;

    let settled = false;
    const cleanup = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (activePlaybackRef?.current?.stop === stopFn) {
        activePlaybackRef.current = null;
      }
      onEnd?.();
      resolve(ok);
    };

    const stopFn = () => {
      try {
        audio.pause();
        audio.src = "";
      } catch {
        // ignore
      }
      cleanup(false);
    };

    if (activePlaybackRef) {
      activePlaybackRef.current = {
        stop: stopFn,
        setVolume: (nextVol: number) => {
          audio.volume = Math.min(1, Math.max(0, nextVol));
        },
      };
    }

    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0.1) {
        const metaPlan = computeLipSyncPlaybackPlan({
          naturalAudioDurationSec: audio.duration,
          slotDurationMs: durationMs,
          baseVideoPlaybackRate: videoPlaybackRate,
          lipSyncSettings,
        });
        audio.playbackRate = metaPlan.ttsRate;
      }
    };

    signal?.addEventListener("abort", stopFn, { once: true });
    audio.onplay = () => {
      const actualDur =
        Number.isFinite(audio.duration) && audio.duration > 0.1
          ? audio.duration
          : estimatedDurationSec;
      const playPlan = computeLipSyncPlaybackPlan({
        naturalAudioDurationSec: actualDur,
        slotDurationMs: durationMs,
        baseVideoPlaybackRate: videoPlaybackRate,
        lipSyncSettings,
      });
      audio.playbackRate = playPlan.ttsRate;
      onStart?.(playPlan);
    };
    audio.onended = () => cleanup(true);
    audio.onerror = () => cleanup(false);
    audio.play().catch(() => cleanup(false));
  });
}

export async function speakCueWithBidirectionalFallback(
  options: SpeakCueOptions,
  activePlaybackRef?: { current: ActivePlaybackHandle | null },
): Promise<boolean> {
  const {
    text,
    targetLang,
    speakerId,
    preferEngine,
    durationMs,
    videoPlaybackRate,
    volume,
    lipSyncSettings,
    audioContext,
    signal,
    onStart,
    onEnd,
  } = options;

  if (!text.trim() || signal?.aborted) {
    return false;
  }

  const safeLang = sanitizeTargetLang(targetLang, "uk");
  const config = getVoiceConfigForTargetLang(safeLang);
  const cleanLength = text.replace(/\s+/gu, " ").trim().length;
  const estimatedDurationSec = Math.max(
    0.35,
    cleanLength / config.charsPerSecond,
  );
  const initialPlan = computeLipSyncPlaybackPlan({
    naturalAudioDurationSec: estimatedDurationSec,
    slotDurationMs: durationMs,
    baseVideoPlaybackRate: videoPlaybackRate,
    lipSyncSettings,
  });
  const clampedVolume = Math.min(1, Math.max(0, volume));

  const voices = await ensureWebSpeechVoices();
  const { primaryPool, fallbackPool } = selectWebSpeechVoicePool(
    voices,
    safeLang,
    preferEngine,
  );

  const tryWebSpeechPool = (pool: SpeechSynthesisVoice[]): Promise<boolean> => {
    if (
      typeof globalThis.speechSynthesis === "undefined" ||
      typeof globalThis.SpeechSynthesisUtterance === "undefined" ||
      pool.length === 0
    ) {
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let started = false;
      // Обираємо голос відповідно до статі спікера (чоловічий Ostap / жіночий Polina)
      const selectedVoice = pickGenderMatchedWebSpeechVoice(pool, speakerId);
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = selectedVoice;
      utterance.lang = selectedVoice.lang || config.bcp47;
      utterance.rate = initialPlan.ttsRate;
      utterance.pitch = getMultiSpeakerPitch(speakerId, pool.length);
      utterance.volume = clampedVolume;

      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(startTimeoutId);
        clearTimeout(maxDurationTimeoutId);
        if (started) {
          onEnd?.();
        }
        resolve(ok);
      };

      const onAbort = () => {
        try {
          globalThis.speechSynthesis.cancel();
        } catch {
          // ignore
        }
        finish(false);
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      const startTimeoutId = setTimeout(() => {
        if (!started) {
          try {
            globalThis.speechSynthesis.cancel();
          } catch {
            // ignore
          }
          finish(false);
        }
      }, 1400);

      const maxDurationTimeoutId = setTimeout(
        () => finish(true),
        Math.max(15000, durationMs + 25000),
      );

      utterance.onstart = () => {
        started = true;
        clearTimeout(startTimeoutId);
        onStart?.(initialPlan);
      };
      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);

      try {
        globalThis.speechSynthesis.cancel();
        globalThis.speechSynthesis.speak(utterance);
      } catch {
        finish(false);
      }
    });
  };

  if (primaryPool.length > 0) {
    const okPrimary = await tryWebSpeechPool(primaryPool);
    if (okPrimary || signal?.aborted) {
      return okPrimary;
    }
  }

  if (fallbackPool.length > 0 && fallbackPool !== primaryPool) {
    const okFallback = await tryWebSpeechPool(fallbackPool);
    if (okFallback || signal?.aborted) {
      return okFallback;
    }
  }

  const netAudio = await synthesizeCueAudioWithBidirectionalFallback(
    text,
    safeLang,
    speakerId,
    preferEngine,
    initialPlan.ttsRate,
  );

  if (!netAudio || signal?.aborted) {
    return false;
  }

  return await playAudioBytesWithWebAudioOrElement(
    netAudio.audioBytes,
    netAudio.engine,
    safeLang,
    durationMs,
    videoPlaybackRate,
    lipSyncSettings,
    estimatedDurationSec,
    speakerId,
    volume,
    audioContext,
    signal,
    activePlaybackRef,
    onStart,
    onEnd,
  );
}
