import type { VideoService } from "@vot.js/ext/types/service";
import type { RequestLang, ResponseLang } from "@vot.js/shared/types/data";
import type { SubtitleDescriptor } from "./subtitles";

export type VideoData = {
  url: string;
  videoId: string;
  host: VideoService;
  title?: string;
  localizedTitle?: string;
  description?: string;
  downloadTitle: string;
  duration: number;
  detectedLanguage: RequestLang;
  responseLanguage: ResponseLang;
  isStream: boolean;
  subtitles?: SubtitleDescriptor[];
};
