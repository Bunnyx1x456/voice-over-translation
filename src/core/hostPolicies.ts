const EXTERNAL_VOLUME_HOSTS = new Set(["youtube", "googledrive"]);
const YOUTUBE_LIKE_HOSTS = EXTERNAL_VOLUME_HOSTS;

const MUTE_SYNC_DISABLED_HOSTS = new Set(["rutube", "ok"]);

export function isExternalVolumeHost(host: string): boolean {
  return EXTERNAL_VOLUME_HOSTS.has(host);
}

export function isYouTubeLikeHost(host: string): boolean {
  return YOUTUBE_LIKE_HOSTS.has(host);
}

export function isMuteSyncDisabledHost(host: string): boolean {
  return MUTE_SYNC_DISABLED_HOSTS.has(host);
}

export function isDesktopYouTubeLikeSite(site: {
  host: string;
  additionalData?: string | null;
}): boolean {
  return isYouTubeLikeHost(site.host) && site.additionalData !== "mobile";
}

export function isYouTubeShorts(
  host: string,
  pathname: string = globalThis.location?.pathname ?? "",
): boolean {
  return host === "youtube" && pathname.startsWith("/shorts/");
}
