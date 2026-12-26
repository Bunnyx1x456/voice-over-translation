import { isAbortError } from "../../utils/errors";
import type { GmFetchFailure } from "../../utils/gm";
import {
  buildContexts,
  buildEnvironmentTags,
  compactTags,
  type EnvironmentInfo,
} from "./context";
import {
  buildEvent,
  collectCauses,
  type DebugIdRegistry,
  type EventLevel,
  INGEST_HOST,
  type SentryEvent,
  type Tags,
  toError,
} from "./event";

const MAX_EVENTS_PER_SESSION = 20;

// Pages of any site can trigger requests, so only these hosts are named.
const PUBLIC_HOSTS = [
  "youtube.com",
  "googlevideo.com",
  "googleapis.com",
  "google.com",
  "microsoft.com",
  "microsofttranslator.com",
  "bing.com",
  "msedgeservices.com",
  "mymemory.translated.net",
];

export function toPublicHost(host: string | undefined): string | undefined {
  if (!host) return undefined;
  const lower = host.toLowerCase();
  return (
    PUBLIC_HOSTS.find(
      (known) => lower === known || lower.endsWith(`.${known}`),
    ) ?? "other"
  );
}

export type CaptureOptions = {
  /** Subsystem that caught the error. */
  source:
    | "translation"
    | "playback"
    | "bootstrap"
    | "network"
    | "subtitles"
    | "init"
    | "videoData"
    | "audio";
  operation?: string;
  /**
   * Replaces the message and drops the cause chain, keeping the error name and
   * stack. For errors whose text may echo tokens or response bodies.
   */
  redactedMessage?: string;
  /** Overrides the level that the classifier would pick. */
  level?: EventLevel;
  /** Set to false to bypass the name:message session dedupe. */
  dedupe?: boolean;
  /** Narrows the dedupe key (e.g. a video id). Used locally only, never sent. */
  dedupeKey?: string;
  tags?: Tags;
  extra?: Record<string, unknown>;
};

export type RuntimeInfo = {
  version: string;
  environment: string;
  env: EnvironmentInfo;
  debugIds?: DebugIdRegistry;
};

type ReporterDeps = {
  isEnabled(): Promise<boolean>;
  getRuntimeInfo(): RuntimeInfo;
  send(event: SentryEvent): Promise<void>;
};

export function isExpectedError(error: unknown): boolean {
  const { name, message } = (error ?? {}) as {
    name?: unknown;
    message?: unknown;
  };
  return (
    isAbortError(error) ||
    // VOTLocalizedError is a user-facing condition (e.g. video is too long), not a bug.
    name === "VOTLocalizedError" ||
    // play() rejected by the autoplay policy; the user has to interact first.
    name === "NotAllowedError" ||
    // @vot.js/ext throws this when the page simply has no supported video.
    (name === "VideoDataError" &&
      typeof message === "string" &&
      message.startsWith("Entered unsupported link"))
  );
}

/**
 * OrangeMonkey's GM sandbox hands out native functions that throw
 * "Illegal invocation" when called with the wrong receiver. Nothing the
 * script can fix.
 */
export function isIgnoredForHandler(
  error: unknown,
  scriptHandler: string | undefined,
): boolean {
  if (!scriptHandler || !/orange\s*monkey/i.test(scriptHandler)) return false;
  const { name, message } = (error ?? {}) as {
    name?: unknown;
    message?: unknown;
  };
  return (
    name === "TypeError" &&
    typeof message === "string" &&
    message.trim() === "Illegal invocation"
  );
}

function redactError(error: Error, message: string): Error {
  const redacted = new Error(message);
  redacted.name = error.name;
  // V8 prefixes the stack with the original message.
  const header = `${error.name}: ${error.message}`;
  redacted.stack = error.stack?.startsWith(header)
    ? error.stack.slice(header.length)
    : error.stack;
  return redacted;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function createReporter({
  isEnabled,
  getRuntimeInfo,
  send,
}: ReporterDeps) {
  const reportedKeys = new Set<string>();
  const capturedErrors = new WeakSet<object>();
  let eventCount = 0;

  return async function report(
    error: unknown,
    options: CaptureOptions,
  ): Promise<void> {
    if (isExpectedError(error)) return;
    // Checked first so that errors while disabled do not consume the budget.
    if (!(await isEnabled())) return;

    const { version, environment, env, debugIds } = getRuntimeInfo();
    if (isIgnoredForHandler(error, env.scriptHandler)) return;

    const normalized = toError(error);
    // The same error object may be caught again further up the call stack.
    const involved = [error, ...collectCauses(normalized)].filter(isObject);
    if (involved.some((item) => capturedErrors.has(item))) return;
    for (const item of involved) capturedErrors.add(item);

    const reported =
      options.redactedMessage === undefined
        ? normalized
        : redactError(normalized, options.redactedMessage);
    const key = `${reported.name}:${reported.message}:${options.dedupeKey ?? ""}`;
    if (options.dedupe !== false && reportedKeys.has(key)) return;
    if (eventCount >= MAX_EVENTS_PER_SESSION) return;
    reportedKeys.add(key);
    eventCount++;

    await send(
      buildEvent(reported, {
        version,
        environment,
        debugIds,
        level: options.level ?? "error",
        tags: compactTags({
          ...buildEnvironmentTags(env),
          ...options.tags,
          source: options.source,
          operation: options.operation,
        }),
        contexts: buildContexts(env),
        extra: options.extra,
      }),
    );
  };
}

export function createGmFetchFailureHandler(
  capture: (error: unknown, options: CaptureOptions) => void,
) {
  return ({ error, host, method, attempts }: GmFetchFailure): void => {
    // The reporter sends through GM_fetch itself; reporting its failures would loop.
    if (host === INGEST_HOST) return;

    capture(error, {
      source: "network",
      operation: "GM_fetch",
      dedupe: false,
      tags: compactTags({
        request_host: toPublicHost(host),
        request_method: method,
      }),
      extra: {
        attempts: attempts.map(
          ({ approach, category }) => `${approach}: ${category}`,
        ),
      },
    });
  };
}
