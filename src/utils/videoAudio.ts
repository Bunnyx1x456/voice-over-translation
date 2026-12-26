import { isEdgeBrowser } from "./edgeBrowser";

type CapturableVideo = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
};

const capturedStreams = new WeakMap<HTMLVideoElement, MediaStream>();

/**
 * When a page shows the next video in the same element, Chromium adds a new
 * track to the stream, while the old one stays "live" and silent.
 */
function findLiveAudioTrack(
  stream?: MediaStream | null,
): MediaStreamTrack | null {
  const tracks = stream?.getAudioTracks() ?? [];
  return tracks.findLast((track) => track.readyState === "live") ?? null;
}

/**
 * Chromium sends the sound of a video only to its latest `captureStream()`:
 * every new call silences the streams captured before. That is why everything
 * that listens to a video has to share the stream returned from here.
 *
 * Throws for videos whose sound is protected (DRM, other origins).
 */
export function captureVideoStream(
  video: HTMLVideoElement,
): MediaStream | null {
  const captured = capturedStreams.get(video);
  if (captured && findLiveAudioTrack(captured)) return captured;

  const candidate = video as CapturableVideo;
  const stream =
    candidate.captureStream?.() ?? candidate.mozCaptureStream?.() ?? null;
  if (stream) capturedStreams.set(video, stream);
  return stream;
}

/** `null` while the video has no sound. */
export function captureAudioTrack(
  video: HTMLVideoElement,
): MediaStreamTrack | null {
  return findLiveAudioTrack(captureVideoStream(video));
}

/**
 * Edge recognizes nothing in the usual 48 kHz stereo sound of a video, so it
 * gets a converted track. Chrome does better with the original one.
 */
const EDGE_SPEECH_SAMPLE_RATE = 16_000;

/** The sound of a video in the format the speech recognizer of the browser needs. */
export class SpeechAudioTrack {
  private context: AudioContext | null = null;
  private source: MediaStreamTrack | null = null;
  private output: MediaStreamTrack | null = null;

  constructor(private readonly video: HTMLVideoElement) {}

  /** `null` while the video has no sound yet or the page may not play any. */
  get(): MediaStreamTrack | null {
    const source = captureAudioTrack(this.video);
    if (!source || !isEdgeBrowser()) return source;
    if (source !== this.source) {
      this.release();
      this.connect(source);
    }
    if (this.context?.state === "running") return this.output;
    this.context?.resume().catch(() => undefined);
    return null;
  }

  release(): void {
    this.context?.close().catch(() => undefined);
    this.context = null;
    this.source = null;
    this.output = null;
  }

  private connect(source: MediaStreamTrack): void {
    const context = new AudioContext({ sampleRate: EDGE_SPEECH_SAMPLE_RATE });
    const mono = new MediaStreamAudioDestinationNode(context, {
      channelCount: 1,
      channelCountMode: "explicit",
    });
    context.createMediaStreamSource(new MediaStream([source])).connect(mono);
    this.context = context;
    this.source = source;
    this.output = mono.stream.getAudioTracks()[0] ?? null;
  }
}
