import {
  createSegmentParser,
  type SegmentParser,
  type SoundSegment,
} from "./mediaSegments.ts";

/**
 * Players download a video ahead of what is on the screen. This keeps a copy
 * of the downloaded sound, so that speech can be recognized before it sounds.
 */
interface TapRegistry {
  /** A page may revoke the address of a source as soon as it is opened. */
  sources: Map<string, WeakRef<MediaSource>>;
  sounds: WeakMap<MediaSource, LoadedTrack[]>;
}

interface LoadedTrack {
  /** In the order of time. */
  segments: SoundSegment[];
  size: number;
}

type TapScope = typeof globalThis & { __VOT_AUDIO_TAP__?: TapRegistry };

/** More than ten minutes of sound. */
const MAX_TRACK_BYTES = 16 * 1024 * 1024;
const SAME_START_SEC = 0.05;
const MAX_KNOWN_SOURCES = 40;

function store(track: LoadedTrack, segment: SoundSegment): void {
  const { segments } = track;
  let index = segments.length;
  while (index > 0 && segments[index - 1].startSec > segment.startSec) {
    index -= 1;
  }
  // The same moment in another quality or after a return to it
  for (const near of [index - 1, index]) {
    const known = segments[near];
    if (known && Math.abs(known.startSec - segment.startSec) < SAME_START_SEC) {
      track.size += segment.bytes.length - known.bytes.length;
      segments[near] = segment;
      return;
    }
  }
  segments.splice(index, 0, segment);
  track.size += segment.bytes.length;
  while (track.size > MAX_TRACK_BYTES && segments.length > 1) {
    // The farthest piece from the one that has just been loaded
    const isLateHalf = segments.indexOf(segment) >= segments.length / 2;
    const [removed] = segments.splice(isLateHalf ? 0 : -1, 1);
    track.size -= removed.bytes.length;
  }
}

/** Runs once per page and never disturbs its player. */
export function installAudioTap(scope: TapScope = globalThis): void {
  const { MediaSource, SourceBuffer, URL } = scope;
  if (scope.__VOT_AUDIO_TAP__ || !MediaSource || !SourceBuffer) return;
  const registry: TapRegistry = {
    sources: new Map(),
    sounds: new WeakMap(),
  };
  Object.defineProperty(scope, "__VOT_AUDIO_TAP__", { value: registry });
  const inputs = new WeakMap<
    SourceBuffer,
    { track: LoadedTrack; parser: SegmentParser | null }
  >();

  const { createObjectURL } = URL;
  URL.createObjectURL = function (object: Blob | MediaSource) {
    const url = createObjectURL.call(this, object);
    if (object instanceof MediaSource) {
      registry.sources.set(url, new WeakRef(object));
      if (registry.sources.size > MAX_KNOWN_SOURCES) {
        for (const [known, source] of registry.sources) {
          if (!source.deref()) registry.sources.delete(known);
        }
      }
    }
    return url;
  };

  const { addSourceBuffer } = MediaSource.prototype;
  MediaSource.prototype.addSourceBuffer = function (type: string) {
    const input = addSourceBuffer.call(this, type);
    const parser = createSegmentParser(type);
    if (parser) {
      const track: LoadedTrack = { segments: [], size: 0 };
      registry.sounds.set(this, [...(registry.sounds.get(this) ?? []), track]);
      inputs.set(input, { track, parser });
    }
    return input;
  };

  const { appendBuffer, abort, changeType } = SourceBuffer.prototype;
  SourceBuffer.prototype.appendBuffer = function (data: BufferSource) {
    const input = inputs.get(this);
    // Afterwards the page may reuse its memory
    const offsetSec = this.timestampOffset;
    appendBuffer.call(this, data);
    if (!input?.parser || this.mode === "sequence") return;
    try {
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      for (const segment of input.parser.push(bytes)) {
        segment.startSec += offsetSec;
        store(input.track, segment);
      }
    } catch {
      input.parser = null;
    }
  };
  SourceBuffer.prototype.abort = function () {
    abort.call(this);
    inputs.get(this)?.parser?.reset();
  };
  if (changeType) {
    SourceBuffer.prototype.changeType = function (type: string) {
      changeType.call(this, type);
      const input = inputs.get(this);
      if (input) input.parser = createSegmentParser(type);
    };
  }
}

/** The sound that has been loaded for the video so far, in order of time. */
export function getLoadedSegments(
  video: HTMLVideoElement,
  scope: TapScope = globalThis,
): readonly SoundSegment[] {
  const registry = scope.__VOT_AUDIO_TAP__;
  if (!registry) return [];
  const source =
    video.srcObject instanceof scope.MediaSource
      ? video.srcObject
      : registry.sources.get(video.src)?.deref();
  const tracks = (source && registry.sounds.get(source)) ?? [];
  return tracks.findLast((track) => track.segments.length > 0)?.segments ?? [];
}
