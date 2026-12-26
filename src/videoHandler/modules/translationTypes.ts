export type StopSmartVolumeDuckingOptions = {
  restoreVolume?: number;
};

export type ActionContext = {
  gen: number;
  videoId: string;
};

export type ApplyTranslationSourceResult =
  | { status: "success" }
  | { status: "stale" }
  | { status: "error"; error: unknown };
