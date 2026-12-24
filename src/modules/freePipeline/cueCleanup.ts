import type { SubtitleLine } from "../../types/subtitles";

const MUSIC_WORD =
  "music|музик|музиц|музык|музыц|musik|musique|música|musica|muzyk|muzik|müzik|muziek|muzic|hudb|zene|musiikki|glazb|glasb|μουσικ|음악|音楽|音乐|音樂|موسيق|संगीत|nhạc|ดนตรี|מוזיק|מוסיק";
const NOTE = "♪♫♬♩";

const MUSIC_TAG_RE = new RegExp(
  `\\[[^\\[\\]]{0,80}?(?:${MUSIC_WORD})[^\\[\\]]{0,80}\\]` +
    `|\\([^()]{0,40}?(?:${MUSIC_WORD})[^()]{0,40}\\)` +
    `|[${NOTE}]+`,
  "giu",
);
const BARE_MUSIC_LINE_RE =
  /^[^\p{L}\p{N}]*(?:music (?:playing|plays)|грає музика)[^\p{L}\p{N}]*$/iu;
const NOTES_ONLY_RE = new RegExp(`^[\\s${NOTE}]+$`, "u");
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;

/** Музичні репліки з меншою паузою між ними вважаються одним фрагментом. */
const MUSIC_SECTION_GAP_MS = 60_000;
/** Коротший тег усередині фрази не варто озвучувати: він з'їсть час мовлення. */
const MIN_STANDALONE_MUSIC_MS = 1500;
/** Довші рядки дають лише автосубтитри без пунктуації (уся лекція одним «реченням»). */
const MAX_UNSPLIT_CHARS = 400;
const SPLIT_CHUNK_CHARS = 170;

export function hasSpeakableText(text: string): boolean {
  return SPEAKABLE_RE.test(text);
}

export function isMusicOnlyText(text: string): boolean {
  if (BARE_MUSIC_LINE_RE.test(text)) return true;
  const rest = text.replace(MUSIC_TAG_RE, "");
  return rest !== text && !hasSpeakableText(rest);
}

function createLineSlicer(
  line: SubtitleLine,
): (from: number, to: number) => SubtitleLine {
  const { text } = line;
  let offset = 0;
  const placed = (line.tokens ?? []).map((token) => {
    const start = offset;
    offset += token.text.length;
    return { token, start, end: offset };
  });
  const tokensMatchText =
    placed.length > 0 && placed.map(({ token }) => token.text).join("") === text;

  return (from, to) => {
    const inside = tokensMatchText
      ? placed.filter(({ start, end }) => end > from && start < to)
      : [];
    const words = inside.filter(({ token }) => token.isWordLike);
    const timed = words.length > 0 ? words : inside;
    const msPerChar = line.durationMs / Math.max(1, text.length);
    const startMs = timed.length
      ? Math.max(line.startMs, timed[0].token.startMs)
      : line.startMs + Math.round(from * msPerChar);
    const endMs = timed.length
      ? Math.max(...timed.map(({ token }) => token.startMs + token.durationMs))
      : line.startMs + Math.round(to * msPerChar);

    return {
      ...line,
      text: text.slice(from, to).trim(),
      startMs,
      durationMs: Math.max(0, endMs - startMs),
      tokens: inside.map(({ token }) => token),
      metadata: undefined,
    };
  };
}

function separateMusicTags(line: SubtitleLine): SubtitleLine[] {
  const tags = [...line.text.matchAll(MUSIC_TAG_RE)];
  if (tags.length === 0 || isMusicOnlyText(line.text)) return [line];

  const slice = createLineSlicer(line);
  const pieces: SubtitleLine[] = [];
  let cursor = 0;
  for (const tag of tags) {
    const tagEnd = tag.index + tag[0].length;
    pieces.push(slice(cursor, tag.index), slice(tag.index, tagEnd));
    cursor = tagEnd;
  }
  pieces.push(slice(cursor, line.text.length));

  const kept = pieces.filter(({ text, durationMs }) =>
    isMusicOnlyText(text)
      ? hasSpeakableText(text) && durationMs >= MIN_STANDALONE_MUSIC_MS
      : hasSpeakableText(text),
  );
  if (kept.length === 1) {
    return [
      { ...kept[0], startMs: line.startMs, durationMs: line.durationMs },
    ];
  }
  return kept;
}

function splitOverlongLine(line: SubtitleLine): SubtitleLine[] {
  if (line.text.length <= MAX_UNSPLIT_CHARS) return [line];

  const slice = createLineSlicer(line);
  const pieces: SubtitleLine[] = [];
  let pieceStart = 0;
  let pieceEnd = 0;
  for (const word of line.text.matchAll(/\S+/gu)) {
    const wordEnd = word.index + word[0].length;
    if (wordEnd - pieceStart > SPLIT_CHUNK_CHARS && pieceEnd > pieceStart) {
      pieces.push(slice(pieceStart, pieceEnd));
      pieceStart = word.index;
    }
    pieceEnd = wordEnd;
  }
  pieces.push(slice(pieceStart, pieceEnd));
  return pieces;
}

/**
 * Лишає одну репліку на музичний фрагмент: решта тегів [Music] зникає, і до
 * початку мовлення озвучка мовчить.
 */
function collapseMusic(lines: SubtitleLine[]): SubtitleLine[] {
  const result: SubtitleLine[] = [];
  let musicEndMs = Number.NEGATIVE_INFINITY;

  for (const line of lines) {
    if (NOTES_ONLY_RE.test(line.text)) continue;
    if (!isMusicOnlyText(line.text)) {
      result.push(line);
      continue;
    }

    const endMs = line.startMs + line.durationMs;
    const continuesSection = line.startMs - musicEndMs <= MUSIC_SECTION_GAP_MS;
    musicEndMs = Math.max(musicEndMs, endMs);
    if (!continuesSection) {
      result.push({ ...line });
      continue;
    }

    const previous = result[result.length - 1];
    if (previous && isMusicOnlyText(previous.text)) {
      previous.durationMs = Math.max(
        previous.durationMs,
        endMs - previous.startMs,
      );
    }
  }
  return result;
}

export function cleanupCuesForVoiceOver(lines: SubtitleLine[]): SubtitleLine[] {
  return collapseMusic(
    lines.flatMap(separateMusicTags).flatMap(splitOverlongLine),
  );
}
