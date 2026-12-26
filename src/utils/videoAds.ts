/**
 * YouTube shows its ads in the same video element, with their own time and
 * sound, which have nothing to do with the video being translated.
 */
export function isAdPlaying(video: HTMLVideoElement): boolean {
  return video.closest(".ad-showing") !== null;
}
