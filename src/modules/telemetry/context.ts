import { categorizeFailure } from "../../utils/errors";
import type { Contexts, Tags } from "./event";

type Details = { name?: string; version?: string };

export type EnvironmentInfo = {
  build: string;
  host: string;
  inIframe: boolean;
  browser: Details;
  os: Details;
  scriptHandler?: string;
  scriptHandlerVersion?: string;
};

export type TranslationContextSource = {
  site?: { host?: string };
  videoData?: { isStream?: boolean };
};

export function compactTags(tags: Record<string, string | undefined>): Tags {
  return Object.fromEntries(
    Object.entries(tags).filter(([, value]) => Boolean(value)),
  ) as Tags;
}

function formatDetails({ name, version }: Details): string | undefined {
  return name && (version ? `${name} ${version}` : name);
}

export function buildEnvironmentTags(env: EnvironmentInfo): Tags {
  return compactTags({
    build: env.build,
    host: env.host,
    in_iframe: String(env.inIframe),
    browser: formatDetails(env.browser),
    script_handler: env.scriptHandler,
    script_handler_version: env.scriptHandlerVersion,
  });
}

export function buildContexts({
  browser,
  os,
}: Pick<EnvironmentInfo, "browser" | "os">): Contexts {
  const contexts: Contexts = {};
  for (const [key, { name, version }] of [
    ["browser", browser],
    ["os", os],
  ] as const) {
    if (name) contexts[key] = compactTags({ name, version });
  }
  return contexts;
}

/** Whitelisted translation state: never ids, urls or titles. */
export function getTranslationTags(
  { site, videoData }: TranslationContextSource,
  langs: { from?: string; to?: string } = {},
): Tags {
  return compactTags({
    service: site?.host,
    from_lang: langs.from,
    to_lang: langs.to,
    is_stream: videoData ? String(Boolean(videoData.isStream)) : undefined,
  });
}

/** MediaError.code (1-4) from a MediaError or an error event carrying one. */
export function getMediaErrorCode(value: unknown): number | undefined {
  const candidates = [value, (value as { error?: unknown } | null)?.error];
  for (const candidate of candidates) {
    const { code } = (candidate ?? {}) as { code?: unknown };
    if (
      typeof code === "number" &&
      code >= 1 &&
      code <= 4 &&
      (candidate as object).constructor?.name === "MediaError"
    ) {
      return code;
    }
  }
  return undefined;
}

/** Content-free description of an audio failure; never the error message. */
export function getAudioFailureTags(error: unknown, stage: string): Tags {
  const mediaErrorCode = getMediaErrorCode(error);
  return compactTags({
    audio_stage: stage,
    audio_failure: categorizeFailure(error),
    media_error_code:
      mediaErrorCode === undefined ? undefined : String(mediaErrorCode),
  });
}
