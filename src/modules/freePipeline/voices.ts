import { sanitizeTargetLang } from "#utils/localization.ts";
import type { VoiceConversionTarget } from "./voiceConversion.ts";

export type VoiceEngine = "chrome" | "edge";
export type SpeakerGender = "male" | "female";

export interface SpeakerDescriptor {
  gender: SpeakerGender;
  /** Індекс спікера всередині цієї статі (0 = перший чоловік/жінка, 1 = другий чоловік/жінка, 2 = третій тощо) */
  genderIndex: number;
  /** Глобальний індекс спікера у відео */
  globalId: number;
}

export interface LanguageVoiceConfig {
  bcp47: string;
  edgeVoices: string[];
  edgeMaleVoices: string[];
  edgeFemaleVoices: string[];
  chromeKeywords: string[];
  charsPerSecond: number;
}

export interface SpeakerTimbreProfile {
  gender: SpeakerGender;
  genderIndex: number;
  /** Зсув висоти тону в півтонах (semitones) без зміни швидкості мовлення завдяки WSOLA */
  pitchSemitones: number;
  /** Налаштування formant/тембрального еквалайзера WebAudio */
  eqFrequencyHz: number;
  eqGainDb: number;
  eqType: BiquadFilterType;
  /** Коефіцієнт pitch для нативного SpeechSynthesisUtterance */
  webSpeechPitch: number;
}

/**
 * Повна таблиця безкоштовних голосів для Google Chrome TTS та Microsoft Edge Neural TTS
 * з розділенням на чоловічі (edgeMaleVoices) та жіночі (edgeFemaleVoices) голоси.
 */
export const LANGUAGE_VOICE_CONFIGS: Record<string, LanguageVoiceConfig> = {
  uk: {
    bcp47: "uk-UA",
    edgeVoices: ["uk-UA-OstapNeural", "uk-UA-PolinaNeural"],
    edgeMaleVoices: ["uk-UA-OstapNeural"],
    edgeFemaleVoices: ["uk-UA-PolinaNeural"],
    chromeKeywords: ["Google українська", "Ukrainian", "Українська", "uk-UA"],
    charsPerSecond: 14.5,
  },
  en: {
    bcp47: "en-US",
    edgeVoices: [
      "en-US-GuyNeural",
      "en-US-AriaNeural",
      "en-US-ChristopherNeural",
      "en-US-JennyNeural",
      "en-US-EricNeural",
      "en-US- MichelleNeural",
    ],
    edgeMaleVoices: [
      "en-US-GuyNeural",
      "en-US-ChristopherNeural",
      "en-US-EricNeural",
    ],
    edgeFemaleVoices: [
      "en-US-AriaNeural",
      "en-US-JennyNeural",
      "en-US-MichelleNeural",
    ],
    chromeKeywords: [
      "Google US English",
      "Google UK English Male",
      "Google UK English Female",
      "English",
    ],
    charsPerSecond: 15.0,
  },
  pl: {
    bcp47: "pl-PL",
    edgeVoices: ["pl-PL-MarekNeural", "pl-PL-ZofiaNeural"],
    edgeMaleVoices: ["pl-PL-MarekNeural"],
    edgeFemaleVoices: ["pl-PL-ZofiaNeural"],
    chromeKeywords: ["Google polski", "Polish", "pl-PL"],
    charsPerSecond: 14.5,
  },
  de: {
    bcp47: "de-DE",
    edgeVoices: [
      "de-DE-ConradNeural",
      "de-DE-KatjaNeural",
      "de-DE-KillianNeural",
      "de-DE-AmalaNeural",
    ],
    edgeMaleVoices: ["de-DE-ConradNeural", "de-DE-KillianNeural"],
    edgeFemaleVoices: ["de-DE-KatjaNeural", "de-DE-AmalaNeural"],
    chromeKeywords: ["Google Deutsch", "German", "de-DE"],
    charsPerSecond: 14.5,
  },
  fr: {
    bcp47: "fr-FR",
    edgeVoices: [
      "fr-FR-HenriNeural",
      "fr-FR-DeniseNeural",
      "fr-FR-AlainNeural",
      "fr-FR-EloiseNeural",
    ],
    edgeMaleVoices: ["fr-FR-HenriNeural", "fr-FR-AlainNeural"],
    edgeFemaleVoices: ["fr-FR-DeniseNeural", "fr-FR-EloiseNeural"],
    chromeKeywords: ["Google français", "French", "fr-FR"],
    charsPerSecond: 15.0,
  },
  es: {
    bcp47: "es-ES",
    edgeVoices: ["es-ES-AlvaroNeural", "es-ES-ElviraNeural"],
    edgeMaleVoices: ["es-ES-AlvaroNeural"],
    edgeFemaleVoices: ["es-ES-ElviraNeural"],
    chromeKeywords: ["Google español", "Spanish", "es-ES"],
    charsPerSecond: 15.5,
  },
  it: {
    bcp47: "it-IT",
    edgeVoices: [
      "it-IT-DiegoNeural",
      "it-IT-ElsaNeural",
      "it-IT-IsabellaNeural",
    ],
    edgeMaleVoices: ["it-IT-DiegoNeural"],
    edgeFemaleVoices: ["it-IT-ElsaNeural", "it-IT-IsabellaNeural"],
    chromeKeywords: ["Google italiano", "Italian", "it-IT"],
    charsPerSecond: 15.0,
  },
  pt: {
    bcp47: "pt-BR",
    edgeVoices: ["pt-BR-AntonioNeural", "pt-BR-FranciscaNeural"],
    edgeMaleVoices: ["pt-BR-AntonioNeural"],
    edgeFemaleVoices: ["pt-BR-FranciscaNeural"],
    chromeKeywords: ["Google português", "Portuguese", "pt-BR"],
    charsPerSecond: 15.0,
  },
  cs: {
    bcp47: "cs-CZ",
    edgeVoices: ["cs-CZ-AntoninNeural", "cs-CZ-VlastaNeural"],
    edgeMaleVoices: ["cs-CZ-AntoninNeural"],
    edgeFemaleVoices: ["cs-CZ-VlastaNeural"],
    chromeKeywords: ["Google čeština", "Czech", "cs-CZ"],
    charsPerSecond: 14.2,
  },
  sk: {
    bcp47: "sk-SK",
    edgeVoices: ["sk-SK-LukasNeural", "sk-SK-ViktoriaNeural"],
    edgeMaleVoices: ["sk-SK-LukasNeural"],
    edgeFemaleVoices: ["sk-SK-ViktoriaNeural"],
    chromeKeywords: ["Slovak", "sk-SK"],
    charsPerSecond: 14.2,
  },
  bg: {
    bcp47: "bg-BG",
    edgeVoices: ["bg-BG-BorislavNeural", "bg-BG-KalinaNeural"],
    edgeMaleVoices: ["bg-BG-BorislavNeural"],
    edgeFemaleVoices: ["bg-BG-KalinaNeural"],
    chromeKeywords: ["Bulgarian", "bg-BG"],
    charsPerSecond: 14.2,
  },
  ro: {
    bcp47: "ro-RO",
    edgeVoices: ["ro-RO-EmilNeural", "ro-RO-AlinaNeural"],
    edgeMaleVoices: ["ro-RO-EmilNeural"],
    edgeFemaleVoices: ["ro-RO-AlinaNeural"],
    chromeKeywords: ["Romanian", "ro-RO"],
    charsPerSecond: 14.8,
  },
  hu: {
    bcp47: "hu-HU",
    edgeVoices: ["hu-HU-TamasNeural", "hu-HU-NoemiNeural"],
    edgeMaleVoices: ["hu-HU-TamasNeural"],
    edgeFemaleVoices: ["hu-HU-NoemiNeural"],
    chromeKeywords: ["Hungarian", "hu-HU"],
    charsPerSecond: 14.0,
  },
  nl: {
    bcp47: "nl-NL",
    edgeVoices: ["nl-NL-MaartenNeural", "nl-NL-ColetteNeural"],
    edgeMaleVoices: ["nl-NL-MaartenNeural"],
    edgeFemaleVoices: ["nl-NL-ColetteNeural"],
    chromeKeywords: ["Google Nederlands", "Dutch", "nl-NL"],
    charsPerSecond: 14.8,
  },
  sv: {
    bcp47: "sv-SE",
    edgeVoices: ["sv-SE-MattiasNeural", "sv-SE-SofieNeural"],
    edgeMaleVoices: ["sv-SE-MattiasNeural"],
    edgeFemaleVoices: ["sv-SE-SofieNeural"],
    chromeKeywords: ["Swedish", "sv-SE"],
    charsPerSecond: 14.5,
  },
  da: {
    bcp47: "da-DK",
    edgeVoices: ["da-DK-JeppeNeural", "da-DK-ChristelNeural"],
    edgeMaleVoices: ["da-DK-JeppeNeural"],
    edgeFemaleVoices: ["da-DK-ChristelNeural"],
    chromeKeywords: ["Danish", "da-DK"],
    charsPerSecond: 14.5,
  },
  fi: {
    bcp47: "fi-FI",
    edgeVoices: ["fi-FI-HarriNeural", "fi-FI-NooraNeural"],
    edgeMaleVoices: ["fi-FI-HarriNeural"],
    edgeFemaleVoices: ["fi-FI-NooraNeural"],
    chromeKeywords: ["Finnish", "fi-FI"],
    charsPerSecond: 13.8,
  },
  no: {
    bcp47: "nb-NO",
    edgeVoices: ["nb-NO-FinnNeural", "nb-NO-PernilleNeural"],
    edgeMaleVoices: ["nb-NO-FinnNeural"],
    edgeFemaleVoices: ["nb-NO-PernilleNeural"],
    chromeKeywords: ["Norwegian", "nb-NO"],
    charsPerSecond: 14.5,
  },
  el: {
    bcp47: "el-GR",
    edgeVoices: ["el-GR-NestorasNeural", "el-GR-AthinaNeural"],
    edgeMaleVoices: ["el-GR-NestorasNeural"],
    edgeFemaleVoices: ["el-GR-AthinaNeural"],
    chromeKeywords: ["Greek", "el-GR"],
    charsPerSecond: 14.5,
  },
  tr: {
    bcp47: "tr-TR",
    edgeVoices: ["tr-TR-AhmetNeural", "tr-TR-EmelNeural"],
    edgeMaleVoices: ["tr-TR-AhmetNeural"],
    edgeFemaleVoices: ["tr-TR-EmelNeural"],
    chromeKeywords: ["Turkish", "tr-TR"],
    charsPerSecond: 14.5,
  },
  zh: {
    bcp47: "zh-CN",
    edgeVoices: ["zh-CN-YunxiNeural", "zh-CN-XiaoxiaoNeural"],
    edgeMaleVoices: ["zh-CN-YunxiNeural"],
    edgeFemaleVoices: ["zh-CN-XiaoxiaoNeural"],
    chromeKeywords: ["Google 普通话", "Chinese", "zh-CN"],
    charsPerSecond: 6.2,
  },
  ja: {
    bcp47: "ja-JP",
    edgeVoices: ["ja-JP-KeitaNeural", "ja-JP-NanamiNeural"],
    edgeMaleVoices: ["ja-JP-KeitaNeural"],
    edgeFemaleVoices: ["ja-JP-NanamiNeural"],
    chromeKeywords: ["Google 日本語", "Japanese", "ja-JP"],
    charsPerSecond: 7.5,
  },
  ko: {
    bcp47: "ko-KR",
    edgeVoices: ["ko-KR-InJoonNeural", "ko-KR-SunHiNeural"],
    edgeMaleVoices: ["ko-KR-InJoonNeural"],
    edgeFemaleVoices: ["ko-KR-SunHiNeural"],
    chromeKeywords: ["Google 한국의", "Korean", "ko-KR"],
    charsPerSecond: 7.2,
  },
  ar: {
    bcp47: "ar-SA",
    edgeVoices: ["ar-SA-HamedNeural", "ar-SA-ZariyahNeural"],
    edgeMaleVoices: ["ar-SA-HamedNeural"],
    edgeFemaleVoices: ["ar-SA-ZariyahNeural"],
    chromeKeywords: ["Arabic", "ar-SA"],
    charsPerSecond: 13.5,
  },
  kk: {
    bcp47: "kk-KZ",
    edgeVoices: ["kk-KZ-DauletNeural", "kk-KZ-AigulNeural"],
    edgeMaleVoices: ["kk-KZ-DauletNeural"],
    edgeFemaleVoices: ["kk-KZ-AigulNeural"],
    chromeKeywords: ["Kazakh", "kk-KZ"],
    charsPerSecond: 14.0,
  },
  hi: {
    bcp47: "hi-IN",
    edgeVoices: ["hi-IN-MadhurNeural", "hi-IN-SwaraNeural"],
    edgeMaleVoices: ["hi-IN-MadhurNeural"],
    edgeFemaleVoices: ["hi-IN-SwaraNeural"],
    chromeKeywords: ["Google हिन्दी", "Hindi", "hi-IN"],
    charsPerSecond: 14.0,
  },
  id: {
    bcp47: "id-ID",
    edgeVoices: ["id-ID-ArdiNeural", "id-ID-GadisNeural"],
    edgeMaleVoices: ["id-ID-ArdiNeural"],
    edgeFemaleVoices: ["id-ID-GadisNeural"],
    chromeKeywords: ["Google Bahasa Indonesia", "Indonesian", "id-ID"],
    charsPerSecond: 15.0,
  },
  vi: {
    bcp47: "vi-VN",
    edgeVoices: ["vi-VN-NamMinhNeural", "vi-VN-HoaiMyNeural"],
    edgeMaleVoices: ["vi-VN-NamMinhNeural"],
    edgeFemaleVoices: ["vi-VN-HoaiMyNeural"],
    chromeKeywords: ["Vietnamese", "vi-VN"],
    charsPerSecond: 14.5,
  },
  th: {
    bcp47: "th-TH",
    edgeVoices: ["th-TH-NiwatNeural", "th-TH-PremwadeeNeural"],
    edgeMaleVoices: ["th-TH-NiwatNeural"],
    edgeFemaleVoices: ["th-TH-PremwadeeNeural"],
    chromeKeywords: ["Thai", "th-TH"],
    charsPerSecond: 13.0,
  },
  he: {
    bcp47: "he-IL",
    edgeVoices: ["he-IL-AvriNeural", "he-IL-HilaNeural"],
    edgeMaleVoices: ["he-IL-AvriNeural"],
    edgeFemaleVoices: ["he-IL-HilaNeural"],
    chromeKeywords: ["Hebrew", "he-IL"],
    charsPerSecond: 14.0,
  },
};

export function getVoiceConfigForTargetLang(
  langCode: string,
): LanguageVoiceConfig {
  const safeLang = sanitizeTargetLang(langCode, "uk");
  return LANGUAGE_VOICE_CONFIGS[safeLang] ?? LANGUAGE_VOICE_CONFIGS.uk;
}

export function formatSpeakerDescriptor(
  gender: SpeakerGender,
  genderIndex: number,
  globalId = 0,
): string {
  const safeGender: SpeakerGender = gender === "female" ? "female" : "male";
  const safeIdx = Math.max(0, Math.floor(genderIndex) || 0);
  const safeGlobal = Math.max(0, Math.floor(globalId) || 0);
  return `${safeGender}:${safeIdx}:${safeGlobal}`;
}

export function parseSpeakerDescriptor(
  rawSpeakerId?: string | number | null,
): SpeakerDescriptor {
  if (typeof rawSpeakerId === "string" && rawSpeakerId.includes(":")) {
    const parts = rawSpeakerId.split(":");
    const gender: SpeakerGender =
      parts[0] === "female" || parts[0] === "f" ? "female" : "male";
    const genderIndex = Math.max(0, Number.parseInt(parts[1] || "0", 10) || 0);
    const globalId = Math.max(
      0,
      Number.parseInt(parts[2] || String(genderIndex), 10) || 0,
    );
    return { gender, genderIndex, globalId };
  }
  const num = Math.max(
    0,
    typeof rawSpeakerId === "number"
      ? Math.floor(rawSpeakerId)
      : Number.parseInt(String(rawSpeakerId || "0"), 10) || 0,
  );
  const gender: SpeakerGender = num % 2 === 1 ? "female" : "male";
  const genderIndex = Math.floor(num / 2);
  return { gender, genderIndex, globalId: num };
}

/**
 * Обирає нейронний голос Edge відповідно до визначеної статі спікера (чоловічий / жіночий)
 * та номера спікера цієї статі (для 3+ людей).
 */
export function pickEdgeNeuralVoice(
  langCode: string,
  speakerIdOrIndex: string | number = 0,
): string {
  const config = getVoiceConfigForTargetLang(langCode);
  const desc = parseSpeakerDescriptor(speakerIdOrIndex);
  const pool =
    desc.gender === "female" ? config.edgeFemaleVoices : config.edgeMaleVoices;
  if (pool && pool.length > 0) {
    return pool[desc.genderIndex % pool.length];
  }
  return config.edgeVoices[desc.globalId % config.edgeVoices.length];
}

/** Нижчі за цю висоту голоси Google (наприклад, польський) уже чоловічі. */
const MALE_VOICE_MAX_HZ = 155;

const MALE_CONVERSIONS: VoiceConversionTarget[] = [
  { medianHz: 112, formantRatio: 0.84, melody: 0.9 },
  { medianHz: 128, formantRatio: 0.87, melody: 0.9 },
  { medianHz: 98, formantRatio: 0.82, melody: 0.85 },
  { medianHz: 120, formantRatio: 0.85, melody: 0.8 },
];

const FEMALE_CONVERSIONS: VoiceConversionTarget[] = [
  { medianHz: 205, formantRatio: 1.15, melody: 1 },
  { medianHz: 225, formantRatio: 1.18, melody: 1 },
  { medianHz: 185, formantRatio: 1.12, melody: 1 },
  { medianHz: 215, formantRatio: 1.15, melody: 0.9 },
];

/**
 * Google має лише один голос на мову. Повертає, на який голос його
 * перетворити, або `null`, якщо стать уже та, що треба.
 */
export function getGoogleVoiceConversion(
  speakerIdOrIndex: string | number,
  voiceHz: number | null,
): VoiceConversionTarget | null {
  if (voiceHz === null) return null;
  const { gender, genderIndex } = parseSpeakerDescriptor(speakerIdOrIndex);
  const voiceGender: SpeakerGender =
    voiceHz < MALE_VOICE_MAX_HZ ? "male" : "female";
  if (gender === voiceGender) return null;
  const targets = gender === "male" ? MALE_CONVERSIONS : FEMALE_CONVERSIONS;
  return targets[genderIndex % targets.length];
}

/**
 * Повертає індивідуальний тембральний і тональний профіль спікера (для 1, 2, 3, 4+ людей)
 * відповідно до статі спікера (male / female) та двишія TTS (edge / chrome).
 */
export function getSpeakerTimbreProfile(
  speakerIdOrIndex: string | number,
  engine: VoiceEngine,
): SpeakerTimbreProfile {
  const desc = parseSpeakerDescriptor(speakerIdOrIndex);
  const variant = desc.genderIndex % 4;

  if (engine === "edge") {
    // В Edge базовий голос вже є нативно чоловічим (Ostap) або жіночим (Polina),
    // тому для різних людей тієї самої статі (3+ спікерів) розрізняємо тембр та висоту тону:
    const edgeOffsetsSemitones = [0, 1.35, -1.35, 0.75];
    const edgeWebSpeechPitches = [1.0, 1.09, 0.91, 1.05];
    const eqFreqs =
      desc.gender === "male" ? [220, 1650, 180, 2400] : [2600, 3400, 420, 2900];
    const eqGains = [0, 2.5, 3.0, 2.0];
    const eqTypes: BiquadFilterType[] = [
      "peaking",
      "peaking",
      "lowshelf",
      "highshelf",
    ];
    return {
      gender: desc.gender,
      genderIndex: desc.genderIndex,
      pitchSemitones: edgeOffsetsSemitones[variant],
      eqFrequencyHz: eqFreqs[variant],
      eqGainDb: eqGains[variant],
      eqType: eqTypes[variant],
      webSpeechPitch: edgeWebSpeechPitches[variant],
    };
  }

  if (desc.gender === "male") {
    // Чоловічий голос із голосу Google робить getGoogleVoiceConversion
    return getSpeakerTimbreProfile(speakerIdOrIndex, "edge");
  }

  // Формантно-тональні профілі для різних жінок (Природне мецо №1, Високе сопрано №2, Тепле контральто №3, Яскравий голос №4)
  const femaleSemitones = [0, 1.45, -1.25, 0.8];
  const femaleEqFreqs = [2600, 3500, 380, 2950];
  const femaleEqGains = [1.2, 3.0, 2.8, 2.2];
  const femaleEqTypes: BiquadFilterType[] = [
    "peaking",
    "highshelf",
    "lowshelf",
    "peaking",
  ];
  const femaleWebPitches = [1.0, 1.1, 0.92, 1.05];
  return {
    gender: "female",
    genderIndex: desc.genderIndex,
    pitchSemitones: femaleSemitones[variant],
    eqFrequencyHz: femaleEqFreqs[variant],
    eqGainDb: femaleEqGains[variant],
    eqType: femaleEqTypes[variant],
    webSpeechPitch: femaleWebPitches[variant],
  };
}

export function getMultiSpeakerPitch(
  speakerIdOrIndex: string | number,
  distinctVoicesCount: number,
): number {
  const profile = getSpeakerTimbreProfile(speakerIdOrIndex, "edge");
  if (distinctVoicesCount > 1 && profile.genderIndex === 0) {
    return 1.0;
  }
  return profile.webSpeechPitch;
}
