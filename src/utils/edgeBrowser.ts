/**
 * On YouTube and some other sites Edge calls itself Google Chrome, so the page
 * cannot tell them apart. The background worker always sees the real name, and
 * the bridge of the extension leaves it in this attribute of `<html>`.
 */
const BROWSER_ATTRIBUTE = "data-vot-browser";

export function isEdgeBrowser(): boolean {
  return (
    /\bEdg\//u.test(globalThis.navigator?.userAgent ?? "") ||
    globalThis.document?.documentElement?.getAttribute(BROWSER_ATTRIBUTE) ===
      "edge"
  );
}

/** Chrome and its relatives, which the Edge voice server refuses to serve. */
export function isChromeWithoutEdgeVoices(): boolean {
  return (
    /\bChrome\//u.test(globalThis.navigator?.userAgent ?? "") &&
    !isEdgeBrowser()
  );
}
