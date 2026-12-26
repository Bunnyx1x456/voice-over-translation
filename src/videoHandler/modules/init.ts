import {
  createDefaultUpdaterInfo,
  setUpdaterInfo,
} from "#modules/updater/store.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { ACTUAL_COMPAT_VERSION } from "../../config/config";
import { getDefaultSendErrorReports } from "../../modules/telemetry/consent";
import { setLocale } from "../../stores/locale";
import {
  createDefaultSettings,
  pickSettings,
  setSettings,
} from "../../stores/settings";
import type { LanguageSelectKey } from "../../types/components/select";
import { normalizeButtonPosition } from "../../ui/buttonPlacement";
import { updateConfig, votStorage } from "../../utils/storage";
import { calculatedResLang } from "../../utils/utils";
import type { VideoHandler } from "../../VideoHandler";

export async function init(this: VideoHandler) {
  if (this.initialized) return;

  this.data = await votStorage.getValues({
    ...createDefaultSettings(await getDefaultSendErrorReports()),
    compatVersion: "",
    localeHash: "",
    localeUpdatedAt: 0,
    updaterInfo: createDefaultUpdaterInfo(),
  });

  if (this.data.compatVersion !== ACTUAL_COMPAT_VERSION) {
    this.data = await updateConfig(this.data);
    await votStorage.set("compatVersion", ACTUAL_COMPAT_VERSION);
  }

  // Санітизуємо мову перекладу/озвучування (ніколи не дозволяємо 'ru' як мову перекладу)
  const sanitizedResponseLang = sanitizeTargetLang(
    this.data.responseLanguage,
    calculatedResLang,
  );
  if (this.data.responseLanguage !== sanitizedResponseLang) {
    this.data.responseLanguage = sanitizedResponseLang;
    await votStorage.set("responseLanguage", sanitizedResponseLang);
  }

  if (this.data.responseLanguageSubtitles === ("ru" as any)) {
    this.data.responseLanguageSubtitles = "auto";
    await votStorage.set("responseLanguageSubtitles", "auto");
  }

  if (this.data.subtitlesTranslationLanguage === ("ru" as any)) {
    this.data.subtitlesTranslationLanguage = "auto";
    await votStorage.set("subtitlesTranslationLanguage", "auto");
  }

  setLocale({
    updatedAt: this.data.localeUpdatedAt,
    hash: this.data.localeHash,
  });
  setSettings({
    ...pickSettings(this.data),
    responseLanguage: sanitizedResponseLang,
    buttonPos: normalizeButtonPosition(this.data.buttonPos),
  });
  setUpdaterInfo(this.data.updaterInfo);

  try {
    if (
      calculatedResLang === "en" &&
      Array.isArray(this.data?.dontTranslateLanguages) &&
      this.data.dontTranslateLanguages.length === 1 &&
      this.data.dontTranslateLanguages[0] === "en" &&
      typeof this.data.responseLanguage === "string" &&
      this.data.responseLanguage !== "en"
    ) {
      const responseLang = this.data.responseLanguage as LanguageSelectKey;
      this.data.dontTranslateLanguages = [responseLang];
      await votStorage.set(
        "dontTranslateLanguages",
        this.data.dontTranslateLanguages,
      );
    }
  } catch {
    // Ignore migration errors
  }

  this.uiManager.data = this.data;
  logger.log("data from db:", this.data);

  this.uiManager.initUI();
  this.uiManager.initUIEvents();
  this.uiManager.votOverlayView.overlayViewControls?.setButtonHidden(true);

  this.translateToLang = sanitizedResponseLang;
  this.initExtraEvents();

  this.initialized = true;
}
