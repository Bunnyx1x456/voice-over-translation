import {
  createDefaultUpdaterInfo,
  setUpdaterInfo,
} from "#modules/updater/store.ts";
import { sanitizeTargetLang } from "#utils/localization.ts";
import logger from "#utils/logger.ts";
import { ACTUAL_COMPAT_VERSION, m3u8ProxyHost } from "../../config/config";
import { getDefaultSendErrorReports } from "../../modules/telemetry/consent";
import { updateAccount } from "../../stores/account";
import { setLocale } from "../../stores/locale";
import {
  createDefaultSettings,
  pickSettings,
  setSettings,
} from "../../stores/settings";
import type { LanguageSelectKey } from "../../types/components/select";
import { normalizeButtonPosition } from "../../ui/buttonPlacement";
import { IS_PROXY_ONLY_EXTENSION } from "../../utils/gm";
import { updateConfig, votStorage } from "../../utils/storage";
import { calculatedResLang } from "../../utils/utils";
import type { VideoHandler } from "../../VideoHandler";

export async function init(this: VideoHandler) {
  if (this.initialized) return;

  const audioContextSupported = this.isAudioContextSupported;

  this.data = await votStorage.getValues({
    ...createDefaultSettings(
      audioContextSupported,
      await getDefaultSendErrorReports(),
    ),
    m3u8ProxyHost,
    translateProxyEnabledDefault: true,
    compatVersion: "",
    account: {},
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

  updateAccount(this.data.account);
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
      Array.isArray(this.data?.dontTranslateLanguages) &&
      this.data.dontTranslateLanguages.length === 1 &&
      (this.data.dontTranslateLanguages[0] === "en" ||
        this.data.dontTranslateLanguages[0] === "ru") &&
      typeof this.data.responseLanguage === "string" &&
      this.data.responseLanguage !== this.data.dontTranslateLanguages[0]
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

  if (!this.data.translateProxyEnabled && IS_PROXY_ONLY_EXTENSION) {
    this.data.translateProxyEnabled = 1;
  }

  this.uiManager.initUI();
  this.uiManager.initUIEvents();
  this.uiManager.votOverlayView.overlayViewControls?.setButtonHidden(true);

  void this.ensureProxySettingsResolved().catch((err) => {
    logger.error("Failed to initialize translation client:", err);
  });

  this.createPlayer();

  this.translateToLang = sanitizedResponseLang;
  this.initExtraEvents();

  this.initialized = true;
}
