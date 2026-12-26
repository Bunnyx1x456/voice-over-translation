/** A piece of sound that can be decoded without the rest of the video. */
export interface SoundSegment {
  /** When it starts in the video. */
  startSec: number;
  /** The header with the settings of the decoder. */
  init: Uint8Array;
  bytes: Uint8Array;
}

/** Finds complete pieces in the stream that a page gives to its player. */
export interface SegmentParser {
  push(bytes: Uint8Array): SoundSegment[];
  /** Forgets an unfinished piece, but not the header. */
  reset(): void;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(
    parts.reduce((length, part) => length + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TIMECODE_SCALE = 0x2ad7b1;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;
const TIMECODE = 0xe7;
/** Everything that may stand inside a cluster. */
const CLUSTER_CHILDREN = new Set([
  TIMECODE,
  0xa3,
  0xa0,
  0xab,
  0xa7,
  0x5854,
  0xec,
  0xbf,
]);
/** "Segment" of an unknown length: pieces of the file follow one by one. */
const OPEN_SEGMENT = Uint8Array.of(
  0x18,
  0x53,
  0x80,
  0x67,
  0x01,
  0xff,
  0xff,
  0xff,
  0xff,
  0xff,
  0xff,
  0xff,
);
const DEFAULT_TIMECODE_SCALE = 1_000_000;

interface Element {
  id: number;
  dataStart: number;
  /** `null` for an element of an unknown length. */
  end: number | null;
}

/** `null` if there are not enough bytes yet, `NaN` as an id for garbage. */
function readElement(bytes: Uint8Array, start: number): Element | null {
  if (start >= bytes.length) return null;
  const idLength = Math.clz32(bytes[start]) - 23;
  if (idLength > 4) return { id: Number.NaN, dataStart: start, end: null };
  const sizeStart = start + idLength;
  if (sizeStart >= bytes.length) return null;
  const sizeLength = Math.clz32(bytes[sizeStart]) - 23;
  if (sizeLength > 8) return { id: Number.NaN, dataStart: start, end: null };
  const dataStart = sizeStart + sizeLength;
  if (dataStart > bytes.length) return null;

  let id = 0;
  for (let i = start; i < sizeStart; i++) id = id * 256 + bytes[i];
  let size = bytes[sizeStart] & (0xff >> sizeLength);
  let isUnknown = size === 0xff >> sizeLength;
  for (let i = sizeStart + 1; i < dataStart; i++) {
    size = size * 256 + bytes[i];
    isUnknown &&= bytes[i] === 0xff;
  }
  return { id, dataStart, end: isUnknown ? null : dataStart + size };
}

function readNumber(bytes: Uint8Array, start: number, end: number): number {
  let value = 0;
  for (let i = start; i < end; i++) value = value * 256 + bytes[i];
  return value;
}

function findChild(
  bytes: Uint8Array,
  start: number,
  end: number,
  id: number,
): number | null {
  for (let at = start; at < end; ) {
    const child = readElement(bytes, at);
    if (!child?.end || Number.isNaN(child.id)) return null;
    if (child.id === id) return readNumber(bytes, child.dataStart, child.end);
    at = child.end;
  }
  return null;
}

/** The end of a cluster of an unknown length: where something else begins. */
function findClusterEnd(bytes: Uint8Array, start: number): number | null {
  for (let at = start; ; ) {
    const child = readElement(bytes, at);
    if (!child) return null;
    if (!CLUSTER_CHILDREN.has(child.id)) return at;
    if (child.end === null) return null;
    at = child.end;
  }
}

class WebmParser implements SegmentParser {
  private pending: Uint8Array = new Uint8Array();
  private header: Uint8Array | null = null;
  private info: Uint8Array | null = null;
  private init: Uint8Array | null = null;
  private timecodeScale = DEFAULT_TIMECODE_SCALE;

  reset(): void {
    this.pending = new Uint8Array();
  }

  push(bytes: Uint8Array): SoundSegment[] {
    this.pending = concat([this.pending, bytes]);
    const data = this.pending;
    const segments: SoundSegment[] = [];
    let at = 0;
    while (true) {
      const element = readElement(data, at);
      if (!element) break;
      if (Number.isNaN(element.id)) {
        at = data.length;
        break;
      }
      if (element.id === SEGMENT) {
        at = element.dataStart;
        continue;
      }
      const end =
        element.end ??
        (element.id === CLUSTER
          ? findClusterEnd(data, element.dataStart)
          : null);
      if (end === null || end > data.length) break;
      this.read(data, at, { ...element, end }, segments);
      at = end;
    }
    this.pending = data.slice(at);
    return segments;
  }

  private read(
    data: Uint8Array,
    start: number,
    { id, dataStart, end }: Element & { end: number },
    segments: SoundSegment[],
  ): void {
    if (id === EBML) {
      this.header = data.slice(start, end);
      this.info = null;
      this.init = null;
    } else if (id === INFO) {
      this.info = data.slice(start, end);
      this.timecodeScale =
        findChild(data, dataStart, end, TIMECODE_SCALE) ??
        DEFAULT_TIMECODE_SCALE;
    } else if (id === TRACKS && this.header && this.info) {
      this.init = concat([
        this.header,
        OPEN_SEGMENT,
        this.info,
        data.slice(start, end),
      ]);
    } else if (id === CLUSTER && this.init) {
      const timecode = findChild(data, dataStart, end, TIMECODE);
      if (timecode === null) return;
      segments.push({
        startSec: (timecode * this.timecodeScale) / 1e9,
        init: this.init,
        bytes: data.slice(start, end),
      });
    }
  }
}

interface Box {
  type: string;
  dataStart: number;
  end: number;
}

function readBox(bytes: Uint8Array, start: number): Box | null {
  if (start + 8 > bytes.length) return null;
  const view = viewOf(bytes);
  let size = view.getUint32(start);
  let dataStart = start + 8;
  if (size === 1) {
    if (start + 16 > bytes.length) return null;
    size = Number(view.getBigUint64(start + 8));
    dataStart = start + 16;
  }
  const type = String.fromCharCode(...bytes.subarray(start + 4, start + 8));
  return { type, dataStart, end: start + size };
}

function* childBoxes(bytes: Uint8Array, start: number, end: number) {
  for (let at = start; at < end; ) {
    const box = readBox(bytes, at);
    if (!box || box.end <= at || box.end > end) return;
    yield box;
    at = box.end;
  }
}

function findBox(
  bytes: Uint8Array,
  parent: Pick<Box, "dataStart" | "end">,
  path: readonly string[],
): Box | null {
  let current: Pick<Box, "dataStart" | "end"> = parent;
  let found: Box | null = null;
  for (const type of path) {
    found = null;
    for (const box of childBoxes(bytes, current.dataStart, current.end)) {
      if (box.type === type) {
        found = box;
        break;
      }
    }
    if (!found) return null;
    current = found;
  }
  return found;
}

/** A 32-bit or, in version 1 of a box, a 64-bit number. */
function readVersioned(
  bytes: Uint8Array,
  { dataStart }: Box,
  offset: { short: number; long: number },
  isLong: boolean,
): number {
  const view = viewOf(bytes);
  const version = view.getUint8(dataStart);
  const at = dataStart + (version === 1 ? offset.long : offset.short);
  return version === 1 && isLong
    ? Number(view.getBigUint64(at))
    : view.getUint32(at);
}

class Mp4Parser implements SegmentParser {
  private pending: Uint8Array = new Uint8Array();
  private fileType: Uint8Array = new Uint8Array();
  private init: Uint8Array | null = null;
  private timescale = 0;
  private fragment: { startSec: number; bytes: Uint8Array } | null = null;

  reset(): void {
    this.pending = new Uint8Array();
    this.fragment = null;
  }

  push(bytes: Uint8Array): SoundSegment[] {
    this.pending = concat([this.pending, bytes]);
    const data = this.pending;
    const segments: SoundSegment[] = [];
    let at = 0;
    while (true) {
      const box = readBox(data, at);
      if (!box) break;
      if (box.end <= at) {
        at = data.length;
        break;
      }
      if (box.end > data.length) break;
      this.read(data, at, box, segments);
      at = box.end;
    }
    this.pending = data.slice(at);
    return segments;
  }

  private read(
    data: Uint8Array,
    start: number,
    box: Box,
    segments: SoundSegment[],
  ): void {
    const bytes = data.slice(start, box.end);
    if (box.type === "ftyp") {
      this.fileType = bytes;
    } else if (box.type === "moov") {
      const media = findBox(data, box, ["trak", "mdia", "mdhd"]);
      this.timescale = media
        ? readVersioned(data, media, { short: 12, long: 20 }, false)
        : 0;
      this.init = concat([this.fileType, bytes]);
    } else if (box.type === "moof") {
      const time = findBox(data, box, ["traf", "tfdt"]);
      this.fragment =
        time && this.timescale > 0
          ? {
              startSec:
                readVersioned(data, time, { short: 4, long: 4 }, true) /
                this.timescale,
              bytes,
            }
          : null;
    } else if (box.type === "mdat" && this.fragment && this.init) {
      segments.push({
        startSec: this.fragment.startSec,
        init: this.init,
        bytes: concat([this.fragment.bytes, bytes]),
      });
      this.fragment = null;
    }
  }
}

/** `null` for anything but sound alone in WebM or MP4. */
export function createSegmentParser(mimeType: string): SegmentParser | null {
  if (/^audio\/webm\b/iu.test(mimeType)) return new WebmParser();
  if (/^audio\/mp4\b/iu.test(mimeType)) return new Mp4Parser();
  return null;
}
